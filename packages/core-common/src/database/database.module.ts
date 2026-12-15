import { Global, Inject, Injectable, Module, OnModuleDestroy } from '@nestjs/common';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { RUNTIME_SETTINGS, VAULT_CLIENT } from '../config/config.module';
import { DatabaseSettings, RuntimeSettings } from '../config/config.service';
import { VaultClient } from '../config/vault.client';

export const DATABASE_SETTINGS = Symbol('DATABASE_SETTINGS');

export type TransactionWork<T> = (client: PoolClient) => Promise<T>;

export class DatabaseService implements OnModuleDestroy {
  private readonly pool: Pool;
  private destroyed = false;
  readonly schema: string;

  constructor(private readonly settings: DatabaseSettings) {
    this.schema = settings.schema;
    this.pool = new Pool({
      host: settings.host,
      port: settings.port,
      database: settings.database,
      user: settings.user,
      password: settings.password,
      min: settings.poolMin,
      max: settings.poolMax,
      connectionTimeoutMillis: settings.connectionTimeoutMs,
      statement_timeout: settings.statementTimeoutMs,
      application_name: settings.applicationName,
      options: `-c search_path=${settings.schema},pg_catalog -c timezone=UTC`,
      ssl: false
    });
    this.pool.on('error', () => {
      // Les erreurs sont journalisées par le filtre et les health checks, sans détail de connexion.
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    await this.pool.end();
  }

  async query<T extends QueryResultRow = QueryResultRow>(text: string, values: readonly unknown[] = []): Promise<QueryResult<T>> {
    this.assertOwnSchema(text);
    return this.pool.query<T>(text, [...values]);
  }

  async transaction<T>(work: TransactionWork<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL search_path TO ${this.schema}, pg_catalog`);
      await client.query(`SET LOCAL TIME ZONE 'UTC'`);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async transactionQuery<T extends QueryResultRow = QueryResultRow>(client: PoolClient, text: string, values: readonly unknown[] = []): Promise<QueryResult<T>> {
    this.assertOwnSchema(text);
    return client.query<T>(text, [...values]);
  }

  assertOwnSchema(sql: string): void {
    const withoutStrings = sql.replace(/'(?:''|[^'])*'/g, "''");
    const forbidden = /(?:from|join|update|into|table|schema)\s+(?:if\s+exists\s+|if\s+not\s+exists\s+)?([a-zA-Z_][a-zA-Z0-9_]*)\s*\./gi;
    for (const match of withoutStrings.matchAll(forbidden)) {
      const referenced = match[1]!;
      if (referenced !== this.schema && referenced !== 'pg_catalog' && referenced !== 'information_schema') {
        throw new Error(`Accès SQL hors schéma propriétaire interdit : ${referenced}`);
      }
    }
    if (/\bpublic\s*\./i.test(withoutStrings)) throw new Error('Accès SQL au schéma public interdit.');
  }

  async health(): Promise<{ database: string; schema: string; searchPath: string }> {
    const result = await this.query<{ database: string; search_path: string }>('SELECT current_database() AS database, current_setting(\'search_path\') AS search_path');
    return { database: result.rows[0]?.database ?? '', schema: this.schema, searchPath: result.rows[0]?.search_path ?? '' };
  }
}

export async function resolveDatabaseSettings(settings: RuntimeSettings, vault: VaultClient): Promise<DatabaseSettings> {
  if (settings.database.password !== undefined) return settings.database;
  if (!settings.database.passwordVaultPath) throw new Error('Mot de passe PostgreSQL : valeur externe ou passwordVaultPath obligatoire.');
  const secret = await vault.readKvV2(settings.database.passwordVaultPath);
  const password = secret.password ?? (secret.runtime as { password?: string } | undefined)?.password;
  if (typeof password !== 'string' || password.length < 8) throw new Error('Credential PostgreSQL Vault invalide.');
  return { ...settings.database, password };
}

@Global()
@Module({})
export class CoreDatabaseModule {
  static forRoot(): import('@nestjs/common').DynamicModule {
    return {
      module: CoreDatabaseModule,
      providers: [
        {
          provide: DATABASE_SETTINGS,
          inject: [RUNTIME_SETTINGS, VAULT_CLIENT],
          useFactory: async (settings: RuntimeSettings, vault: VaultClient) => resolveDatabaseSettings(settings, vault)
        },
        {
          provide: DatabaseService,
          inject: [DATABASE_SETTINGS],
          useFactory: async (settings: DatabaseSettings) => new DatabaseService(settings)
        }
      ],
      exports: [DatabaseService, DATABASE_SETTINGS]
    };
  }
}

export const TRANSACTION_MANAGER = Symbol('TRANSACTION_MANAGER');

@Injectable()
export class TransactionManager {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}
  run<T>(work: TransactionWork<T>): Promise<T> {
    return this.database.transaction(work);
  }
}