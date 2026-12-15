import { PoolClient } from 'pg';
import { TransactionalOutbox, currentCorrelation } from '@agrikonnect/core-common';

/**
 * Émission des 7 événements `CORE-EVT-02` (`CORE-EVENT-CONTRACTS-001`).
 *
 * | Événement                              | Déclencheur                       |
 * |----------------------------------------|-----------------------------------|
 * | event.delivery.queued.v1               | job collecté (PENDING)            |
 * | event.delivery.started.v1              | job réclamé (PROCESSING)          |
 * | event.delivery.delivered.v1            | publication réussie               |
 * | event.delivery.retry_scheduled.v1      | échec réessayable                 |
 * | event.delivery.dead_lettered.v1        | bascule DLQ                       |
 * | event.delivery.cancelled.v1            | annulation opérateur             |
 * | event.checkpoint.updated.v1            | avancée de checkpoint             |
 *
 * Chaque charge utile respecte `$defs.RelayDeliveryOutcome` (requis :
 * relayJobId, deliveryAttemptId, deliveryKey, eventId, eventCode,
 * schemaVersion, producerService, destinationService, attemptNumber,
 * deliveryStatus) et est écrite **dans la même transaction** que la mutation
 * d'état correspondante — l'atomicité état + événement est celle de l'Outbox.
 *
 * Le mode hybride RES-16 s'applique aussi ici : au-delà de
 * `inline_payload_max_bytes`, seule une référence est écrite.
 */
export interface RelayOutcomePayload {
  relayJobId: string;
  deliveryAttemptId: string;
  deliveryKey: string;
  eventId: string;
  eventCode: string;
  schemaVersion: string;
  producerService: string;
  destinationService: string;
  attemptNumber: number;
  deliveryStatus: string;
  completedAt?: string;
  nextRetryAt?: string;
}

export interface CheckpointPayload {
  relayCheckpointId: string;
  sourceService: string;
  sourceName: string;
  partitionKey: string;
  checkpointValue: string;
  checkpointAt: string;
  updatedAt: string;
}

export class RelayEventPublisher {
  constructor(
    private readonly outbox: TransactionalOutbox,
    private readonly serviceInstance: string,
    private readonly inlineMaxBytes: () => number
  ) {}

  private traceparent(): string {
    return currentCorrelation()?.traceparent ?? `00-${'0'.repeat(32)}-${'0'.repeat(16)}-01`;
  }

  private async emit(
    client: PoolClient,
    input: {
      eventType: string;
      aggregateId: string;
      payload: Record<string, unknown>;
      correlationId: string;
      causationId: string | null;
      idempotencyKey: string;
      occurredAt: string;
      partitionKey: string;
    }
  ): Promise<void> {
    const serialized = Buffer.byteLength(JSON.stringify(input.payload), 'utf8');
    const inline = serialized <= this.inlineMaxBytes();
    await this.outbox.append(client, {
      eventType: input.eventType,
      eventVersion: 1,
      aggregateType: 'EVENT_RELAY_JOB',
      aggregateId: input.aggregateId,
      payload: inline ? input.payload : null,
      payloadReference: inline ? null : `relay-outcome://${input.aggregateId}/${input.eventType}`,
      correlationId: input.correlationId,
      causationId: input.causationId,
      idempotencyKey: input.idempotencyKey,
      occurredAt: input.occurredAt,
      schemaVersion: '1.0.0',
      partitionKey: input.partitionKey,
      dataClassification: 'CONFIDENTIEL',
      producerInstance: this.serviceInstance,
      traceparent: this.traceparent()
    });
  }

  deliveryOutcome(
    client: PoolClient,
    input: {
      outcome: 'queued' | 'started' | 'delivered' | 'retry_scheduled' | 'dead_lettered' | 'cancelled';
      payload: RelayOutcomePayload;
      correlationId: string;
      causationId: string | null;
      occurredAt: string;
    }
  ): Promise<void> {
    return this.emit(client, {
      eventType: `event.delivery.${input.outcome}.v1`,
      aggregateId: input.payload.relayJobId,
      payload: input.payload as unknown as Record<string, unknown>,
      correlationId: input.correlationId,
      causationId: input.causationId,
      // Catalogue : un événement par (job, issue, tentative).
      idempotencyKey: `${input.payload.relayJobId}:${input.outcome.toUpperCase()}:${input.payload.attemptNumber}`,
      occurredAt: input.occurredAt,
      partitionKey: input.payload.relayJobId
    });
  }

  checkpointUpdated(
    client: PoolClient,
    input: {
      payload: CheckpointPayload;
      correlationId: string;
      occurredAt: string;
    }
  ): Promise<void> {
    return this.emit(client, {
      eventType: 'event.checkpoint.updated.v1',
      aggregateId: input.payload.relayCheckpointId,
      payload: input.payload as unknown as Record<string, unknown>,
      correlationId: input.correlationId,
      causationId: null,
      idempotencyKey: `${input.payload.relayCheckpointId}:${input.payload.checkpointValue}`,
      occurredAt: input.occurredAt,
      partitionKey: input.payload.relayCheckpointId
    });
  }
}
