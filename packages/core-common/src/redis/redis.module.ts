import { Inject, Injectable, Module, OnModuleDestroy, Optional } from '@nestjs/common';
import Redis from 'ioredis';
import { RUNTIME_SETTINGS, VAULT_CLIENT } from '../config/config.module';
import { RuntimeSettings } from '../config/config.service';
import { VaultClient } from '../config/vault.client';
import { DatabaseService } from '../database/database.module';
import { OutboxRow } from '../outbox/idempotency';
import { jcsBytes } from '../time/jcs';
import { sha256Hex, uuidV7 } from '../time/uuid';

export const REDIS_CONNECTION = Symbol('REDIS_CONNECTION');

export async function createRedisConnection(settings: RuntimeSettings, vault: VaultClient): Promise<Redis> {
  let password = settings.redis.password;
  if (password === undefined && settings.redis.passwordVaultPath) {
    const secret = await vault.readKvV2(settings.redis.passwordVaultPath);
    const candidate = secret.password ?? (secret.redis as { password?: string } | undefined)?.password;
    if (typeof candidate !== 'string') throw new Error('Credential Redis Vault invalide.');
    password = candidate;
  }
  return new Redis({
    host: settings.redis.host,
    port: settings.redis.port,
    username: settings.redis.username,
    password,
    connectTimeout: settings.redis.connectTimeoutMs,
    commandTimeout: settings.redis.commandTimeoutMs,
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false
  });
}

export interface StreamMessage {
  id: string;
  fields: Record<string, string>;
}

@Injectable()
export class RedisStreams implements OnModuleDestroy {
  private client?: Redis;
  constructor(
    @Inject(RUNTIME_SETTINGS) private readonly settings: RuntimeSettings,
    @Inject(VAULT_CLIENT) private readonly vault: VaultClient,
    @Optional() @Inject(REDIS_CONNECTION) private readonly injected?: Redis
  ) {}

  async getConnection(): Promise<Redis> {
    if (!this.client) {
      this.client = this.injected ?? await createRedisConnection(this.settings, this.vault);
      if (this.client.status === 'wait') await this.client.connect();
    }
    return this.client;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client && this.client.status !== 'end') await this.client.quit();
  }

  async ping(): Promise<boolean> {
    try {
      return (await (await this.getConnection()).ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async xadd(stream: string, fields: Record<string, string>): Promise<string> {
    const id = await (await this.getConnection()).xadd(stream, '*', ...Object.entries(fields).flat());
    if (!id) throw new Error('XADD Redis sans identifiant.');
    return id;
  }

  async ensureGroup(stream: string, group: string): Promise<void> {
    try {
      await (await this.getConnection()).xgroup('CREATE', stream, group, '0', 'MKSTREAM');
    } catch (error) {
      if (!String(error).includes('BUSYGROUP')) throw error;
    }
  }

  async xreadgroup(stream: string, group: string, consumer: string, count: number, blockMs: number): Promise<StreamMessage[]> {
    const result = await (await this.getConnection()).xreadgroup('GROUP', group, consumer, 'COUNT', count, 'BLOCK', blockMs, 'STREAMS', stream, '>');
    if (!result) return [];
    const messages: StreamMessage[] = [];
    for (const [, entries] of result as Array<[string, Array<[string, string[]]>]>) {
      for (const [id, raw] of entries) {
        const fields: Record<string, string> = {};
        for (let i = 0; i < raw.length; i += 2) fields[raw[i]!] = raw[i + 1]!;
        messages.push({ id, fields });
      }
    }
    return messages;
  }

  async xack(stream: string, group: string, id: string): Promise<void> {
    await (await this.getConnection()).xack(stream, group, id);
  }

  async xlen(stream: string): Promise<number> {
    return (await this.getConnection()).xlen(stream);
  }
}

@Injectable()
export class OutboxRelay {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    private readonly streams: RedisStreams,
    @Inject(RUNTIME_SETTINGS) private readonly settings: RuntimeSettings
  ) {}

  async publishBatch(limit = 100): Promise<{ published: number; stream: string }> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error('Taille de relais invalide.');
    const stream = this.settings.redis.stream;
    return this.database.transaction(async (client) => {
      const rows = await this.database.transactionQuery<OutboxRow>(client,
        `SELECT id,event_type,event_version,aggregate_type,aggregate_id,payload,payload_reference,correlation_id,
                causation_id,idempotency_key,publication_status,attempt_count,occurred_at,available_at,published_at,
                created_at,schema_version,partition_key,data_classification,producer_instance,traceparent
         FROM ${this.database.schema}.technical_outbox_event
         WHERE publication_status IN ('PENDING','RETRY_SCHEDULED') AND available_at <= now()
         ORDER BY occurred_at, id
         FOR UPDATE SKIP LOCKED
         LIMIT $1`, [limit]);
      for (const row of rows.rows) {
        await this.streams.xadd(stream, {
          eventId: row.id,
          eventType: row.event_type,
          eventVersion: String(row.event_version),
          aggregateType: row.aggregate_type,
          aggregateId: row.aggregate_id,
          correlationId: row.correlation_id,
          causationId: row.causation_id ?? '',
          idempotencyKey: row.idempotency_key,
          schemaVersion: row.schema_version ?? '1.0.0',
          partitionKey: row.partition_key ?? row.aggregate_id,
          dataClassification: row.data_classification ?? 'INTERNE',
          producerInstance: row.producer_instance ?? '',
          traceparent: row.traceparent ?? '',
          payloadReference: row.payload_reference ?? '',
          payload: row.payload === null ? '' : JSON.stringify(row.payload)
        });
        await this.database.transactionQuery(client,
          `UPDATE ${this.database.schema}.technical_outbox_event
           SET publication_status='PUBLISHED',published_at=now(),attempt_count=attempt_count+1
           WHERE id=$1`, [row.id]);
      }
      return { published: rows.rows.length, stream };
    });
  }
}

@Injectable()
export class InboxDeduplicator {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  async apply<T>(consumerService: string, idempotencyKey: string, messageId: string, payload: unknown, work: () => Promise<T>): Promise<{ duplicate: boolean; value?: T }> {
    const payloadHash = sha256Hex(jcsBytes(payload));
    return this.database.transaction(async (client) => {
      const id = uuidV7();
      const now = new Date().toISOString();
      const inserted = await this.database.transactionQuery(client,
        `INSERT INTO ${this.database.schema}.technical_inbox_receipt
         (id,consumer_service,idempotency_key,message_id,payload_hash,receipt_status,received_at,applied_at,failure_code)
         VALUES ($1,$2,$3,$4,$5,'PROCESSING',$6,NULL,NULL)
         ON CONFLICT (consumer_service,idempotency_key) DO NOTHING
         RETURNING id`,
        [id, consumerService, idempotencyKey, messageId, payloadHash, now]);
      if (inserted.rowCount === 0) {
        const existing = await this.database.transactionQuery<{ payload_hash: string }>(client,
          `SELECT payload_hash FROM ${this.database.schema}.technical_inbox_receipt
           WHERE consumer_service=$1 AND idempotency_key=$2`, [consumerService, idempotencyKey]);
        if (existing.rows[0]?.payload_hash !== payloadHash) throw new Error('Collision d’idempotence Inbox : charge utile différente.');
        return { duplicate: true };
      }
      const value = await work();
      await this.database.transactionQuery(client,
        `UPDATE ${this.database.schema}.technical_inbox_receipt SET receipt_status='APPLIED',applied_at=$2 WHERE id=$1`,
        [id, now]);
      return { duplicate: false, value };
    });
  }
}

@Module({
  providers: [
    {
      provide: RedisStreams,
      inject: [RUNTIME_SETTINGS, VAULT_CLIENT],
      useFactory: (settings: RuntimeSettings, vault: VaultClient) => new RedisStreams(settings, vault)
    },
    {
      provide: OutboxRelay,
      inject: [DatabaseService, RedisStreams, RUNTIME_SETTINGS],
      useFactory: (database: DatabaseService, streams: RedisStreams, settings: RuntimeSettings) => new OutboxRelay(database, streams, settings)
    },
    {
      provide: InboxDeduplicator,
      inject: [DatabaseService],
      useFactory: (database: DatabaseService) => new InboxDeduplicator(database)
    }
  ],
  exports: [RedisStreams, OutboxRelay, InboxDeduplicator]
})
export class CoreRedisModule {}