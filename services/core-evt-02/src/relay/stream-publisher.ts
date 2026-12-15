import { Inject, Injectable } from '@nestjs/common';
import { ExternalConfigService, RedisStreams } from '@agrikonnect/core-common';
import { RelayJobRow } from '../domain/relay.types';

/**
 * Publication vers Redis Streams (RES-01) avec mode hybride de charge utile
 * (RES-16).
 *
 * MODE HYBRIDE
 * ------------
 * - `event_payload` inline si sa taille sérialisée (JCS) est **inférieure ou
 *   égale** à `core.event.inline_payload_max_bytes` (262 144 o par défaut Vault) ;
 * - `payload_reference` (référence de stockage objet) au-delà, plafonnée par
 *   `core.event.object_payload_max_bytes` (5 242 880 o).
 *
 * Le seuil n'est JAMAIS codé : il est lu à chaque publication depuis la
 * configuration externe, donc modifiable sans redéploiement. Un job dont la
 * charge dépasse le plafond objet est une erreur **définitive** (aucun rejeu
 * utile) : elle part en DLQ.
 *
 * ORDRE PAR PARTITION KEY
 * -----------------------
 * Le flux Redis est choisi par partition : `core-mesh.<partitionKey>.v1`.
 * Redis Streams garantit l'ordre d'append par flux ; deux événements de même
 * partition arrivent donc dans l'ordre d'émission. Aucun ordre global n'est
 * promis (contrat de transport §2.5).
 */

export class PayloadTooLargeError extends Error {
  constructor(readonly bytes: number, readonly limit: number) {
    super(`Charge utile ${bytes} o > plafond objet ${limit} o.`);
    this.name = 'PayloadTooLargeError';
  }
}

export class PayloadModeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PayloadModeError';
  }
}

export interface PublishResult {
  stream: string;
  messageId: string;
  mode: 'INLINE' | 'REFERENCE';
  bytes: number;
  /**
   * Instant d'émission EXACT porté par l'enveloppe (`emittedAt`). Le worker le
   * persiste tel quel dans `event_relay_job.delivered_at` : l'enveloppe publiée
   * et la base portent ainsi le même instant (réserve emittedAt Lots 2-4 levée
   * sans colonne dupliquée — 2026-12-15).
   */
  emittedAt: Date;
}

@Injectable()
export class StreamPublisher {
  constructor(
    @Inject(RedisStreams) private readonly streams: RedisStreams,
    @Inject(ExternalConfigService) private readonly config: ExternalConfigService
  ) {}

  inlineLimitBytes(): number {
    return this.config.getInt('core.event.inline_payload_max_bytes');
  }

  objectLimitBytes(): number {
    return this.config.getInt('core.event.object_payload_max_bytes');
  }

  streamFor(partitionKey: string): string {
    const safe = partitionKey.toLowerCase().replace(/[^a-z0-9_.-]/g, '-').slice(0, 120);
    if (safe.length === 0) throw new PayloadModeError('Partition key vide : flux indéterminable.');
    return `core-mesh.${safe}.v1`;
  }

  /** Sérialisation canonique déterministe, pour mesurer la charge réelle. */
  private canonical(payload: Record<string, unknown>): string {
    return JSON.stringify(payload, Object.keys(payload).sort());
  }

  async publish(job: RelayJobRow): Promise<PublishResult> {
    const hasInline = job.event_payload !== null;
    const hasReference = job.payload_reference !== null;
    if (hasInline === hasReference) {
      // Le CHECK `ck_event_relay_job_payload_choice` l'interdit déjà en base :
      // cette garde protège d'une lecture corrompue.
      throw new PayloadModeError(`Job ${job.id} : exactement un mode de charge utile est exigé.`);
    }

    let mode: 'INLINE' | 'REFERENCE';
    let body: string;
    let bytes: number;

    if (hasInline) {
      body = this.canonical(job.event_payload as Record<string, unknown>);
      bytes = Buffer.byteLength(body, 'utf8');
      const inlineLimit = this.inlineLimitBytes();
      if (bytes <= inlineLimit) {
        mode = 'INLINE';
      } else {
        // Au-delà du seuil inline : seule une référence de stockage est admissible.
        if (!job.payload_reference) {
          throw new PayloadModeError(
            `Job ${job.id} : charge utile ${bytes} o > seuil inline ${inlineLimit} o sans référence de stockage.`
          );
        }
        mode = 'REFERENCE';
        body = job.payload_reference;
        bytes = Buffer.byteLength(body, 'utf8');
      }
    } else {
      mode = 'REFERENCE';
      body = job.payload_reference as string;
      bytes = Buffer.byteLength(body, 'utf8');
    }

    const objectLimit = this.objectLimitBytes();
    if (bytes > objectLimit) throw new PayloadTooLargeError(bytes, objectLimit);

    const stream = this.streamFor(job.partition_key ?? job.event_id);
    // Instant d'émission calculé UNE fois : publié dans l'enveloppe et renvoyé
    // à l'appelant pour persistance (aucune seconde horloge).
    const emittedAt = new Date();
    const fields: Record<string, string> = {
      eventId: job.event_id,
      eventType: job.event_type ?? job.event_code,
      eventVersion: '1',
      schemaVersion: job.schema_version,
      occurredAt: job.occurred_at.toISOString(),
      emittedAt: emittedAt.toISOString(),
      producerService: job.producer_service,
      correlationId: job.correlation_id,
      causationId: job.causation_id ?? '',
      idempotencyKey: job.idempotency_key,
      partitionKey: job.partition_key ?? job.event_id,
      dataClassification: job.data_classification ?? 'INTERNE',
      producerInstance: job.producer_instance ?? '',
      relayJobId: job.id,
      destinationService: job.destination_service
    };
    if (mode === 'INLINE') fields.payload = body;
    else fields.payloadReference = body;

    const messageId = await this.streams.xadd(stream, fields);
    return { stream, messageId, mode, bytes, emittedAt };
  }

  /**
   * Vérifie qu'un flux est lisible par un groupe de consommateurs — utilisé par
   * les tests d'intégration pour constater la livraison réelle (XREADGROUP).
   */
  async ensureGroup(stream: string, group: string): Promise<void> {
    await this.streams.ensureGroup(stream, group);
  }

  async readGroup(stream: string, group: string, consumer: string, count: number, blockMs: number) {
    return this.streams.xreadgroup(stream, group, consumer, count, blockMs);
  }

  async ack(stream: string, group: string, id: string): Promise<void> {
    await this.streams.xack(stream, group, id);
  }

  async length(stream: string): Promise<number> {
    return this.streams.xlen(stream);
  }
}
