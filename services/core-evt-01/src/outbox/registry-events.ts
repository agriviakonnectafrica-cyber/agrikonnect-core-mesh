import { PoolClient } from 'pg';
import { TransactionalOutbox, currentCorrelation } from '@agrikonnect/core-common';
import {
  EventConsumerRegistrationRow, EventDefinitionRow, EventProducerRegistrationRow, EventSchemaVersionRow
} from '../domain/event.types';

/**
 * Événements CORE-EVT-01 — catalogue Phase 4 (`CORE-EVENT-CONTRACTS-001`).
 *
 * Les **10 types** `event.*.v1` produits par le registre sont émis ici, chacun
 * dans la MÊME transaction que la mutation métier (D08/D12). Charges utiles
 * strictement conformes aux `$defs` correspondants :
 *   EventDefinition / EventSchemaVersion / EventProducerRegistration / EventConsumerRegistration.
 *
 * Classification `interne` (catalogue), clé de partition = `eventDefinitionId`,
 * clés d'idempotence dérivées du catalogue (`…Id + ACTION`).
 */
export class RegistryEventPublisher {
  constructor(private readonly outbox: TransactionalOutbox, private readonly serviceInstance: string) {}

  private traceparent(): string {
    return currentCorrelation()?.traceparent ?? `00-${'0'.repeat(32)}-${'0'.repeat(16)}-01`;
  }

  private async emit(client: PoolClient, input: {
    eventType: string;
    aggregateId: string;
    partitionKey: string;
    payload: Record<string, unknown>;
    correlationId: string;
    causationId: string | null;
    idempotencyKey: string;
    occurredAt: string;
  }): Promise<string> {
    return this.outbox.append(client, {
      eventType: input.eventType,
      eventVersion: 1,
      aggregateType: 'EVENT_REGISTRY',
      aggregateId: input.aggregateId,
      payload: input.payload,
      correlationId: input.correlationId,
      causationId: input.causationId,
      idempotencyKey: input.idempotencyKey,
      occurredAt: input.occurredAt,
      schemaVersion: '1.0.0',
      partitionKey: input.partitionKey,
      dataClassification: 'INTERNE',
      producerInstance: this.serviceInstance,
      traceparent: this.traceparent()
    });
  }

  private definitionPayload(row: EventDefinitionRow): Record<string, unknown> {
    return {
      eventDefinitionId: row.id.toLowerCase(),
      eventCode: row.event_code,
      eventName: row.event_name,
      owningService: row.owning_service,
      status: row.status
    };
  }

  private schemaVersionPayload(row: EventSchemaVersionRow): Record<string, unknown> {
    return {
      eventSchemaVersionId: row.id.toLowerCase(),
      eventDefinitionId: row.event_definition_id.toLowerCase(),
      version: row.version,
      schemaFormat: row.schema_format,
      versionStatus: row.version_status,
      publishedAt: row.published_at
    };
  }

  private producerPayload(row: EventProducerRegistrationRow): Record<string, unknown> {
    return {
      registrationId: row.id.toLowerCase(),
      eventDefinitionId: row.event_definition_id.toLowerCase(),
      producerService: row.producer_service,
      status: row.status,
      registeredAt: row.registered_at,
      revokedAt: row.revoked_at
    };
  }

  private consumerPayload(row: EventConsumerRegistrationRow): Record<string, unknown> {
    return {
      registrationId: row.id.toLowerCase(),
      eventDefinitionId: row.event_definition_id.toLowerCase(),
      consumerService: row.consumer_service,
      subscriptionMode: row.subscription_mode,
      status: row.status,
      registeredAt: row.registered_at,
      revokedAt: row.revoked_at
    };
  }

  // --------------------------------------------------------------- définition

  definitionCreated(client: PoolClient, ctx: EventContext<EventDefinitionRow>): Promise<string> {
    return this.emit(client, {
      eventType: 'event.definition.created.v1',
      aggregateId: ctx.row.id.toLowerCase(),
      partitionKey: ctx.row.id.toLowerCase(),
      payload: this.definitionPayload(ctx.row),
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
      idempotencyKey: `${ctx.row.id.toLowerCase()}:CREATED`,
      occurredAt: ctx.occurredAt
    });
  }

  // ------------------------------------------------------------ schéma version

  schemaVersionCreated(client: PoolClient, ctx: EventContext<EventSchemaVersionRow>): Promise<string> {
    return this.emit(client, {
      eventType: 'event.schema_version.created.v1',
      aggregateId: ctx.row.id.toLowerCase(),
      partitionKey: ctx.row.event_definition_id.toLowerCase(),
      payload: this.schemaVersionPayload(ctx.row),
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
      idempotencyKey: `${ctx.row.id.toLowerCase()}:CREATED`,
      occurredAt: ctx.occurredAt
    });
  }

  /**
   * Transitions du cycle de vie : `validated`, `published`, `deprecated`, `retired`.
   * L'action est dérivée du statut CIBLE (le catalogue nomme l'événement par l'état atteint).
   */
  schemaVersionTransition(client: PoolClient, ctx: EventContext<EventSchemaVersionRow> & {
    action: 'validated' | 'published' | 'deprecated' | 'retired';
  }): Promise<string> {
    return this.emit(client, {
      eventType: `event.schema_version.${ctx.action}.v1`,
      aggregateId: ctx.row.id.toLowerCase(),
      partitionKey: ctx.row.event_definition_id.toLowerCase(),
      payload: this.schemaVersionPayload(ctx.row),
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
      idempotencyKey: `${ctx.row.id.toLowerCase()}:${ctx.action.toUpperCase()}`,
      occurredAt: ctx.occurredAt
    });
  }

  // ------------------------------------------------------------ inscriptions

  producerRegistered(client: PoolClient, ctx: EventContext<EventProducerRegistrationRow>): Promise<string> {
    return this.emit(client, {
      eventType: 'event.producer_registration.registered.v1',
      aggregateId: ctx.row.id.toLowerCase(),
      partitionKey: ctx.row.event_definition_id.toLowerCase(),
      payload: this.producerPayload(ctx.row),
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
      idempotencyKey: ctx.row.id.toLowerCase(),
      occurredAt: ctx.occurredAt
    });
  }

  producerRevoked(client: PoolClient, ctx: EventContext<EventProducerRegistrationRow>): Promise<string> {
    return this.emit(client, {
      eventType: 'event.producer_registration.revoked.v1',
      aggregateId: ctx.row.id.toLowerCase(),
      partitionKey: ctx.row.event_definition_id.toLowerCase(),
      payload: this.producerPayload(ctx.row),
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
      idempotencyKey: `${ctx.row.id.toLowerCase()}:${ctx.row.revoked_at}`,
      occurredAt: ctx.occurredAt
    });
  }

  consumerRegistered(client: PoolClient, ctx: EventContext<EventConsumerRegistrationRow>): Promise<string> {
    return this.emit(client, {
      eventType: 'event.consumer_registration.registered.v1',
      aggregateId: ctx.row.id.toLowerCase(),
      partitionKey: ctx.row.event_definition_id.toLowerCase(),
      payload: this.consumerPayload(ctx.row),
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
      idempotencyKey: ctx.row.id.toLowerCase(),
      occurredAt: ctx.occurredAt
    });
  }

  consumerRevoked(client: PoolClient, ctx: EventContext<EventConsumerRegistrationRow>): Promise<string> {
    return this.emit(client, {
      eventType: 'event.consumer_registration.revoked.v1',
      aggregateId: ctx.row.id.toLowerCase(),
      partitionKey: ctx.row.event_definition_id.toLowerCase(),
      payload: this.consumerPayload(ctx.row),
      correlationId: ctx.correlationId,
      causationId: ctx.causationId,
      idempotencyKey: `${ctx.row.id.toLowerCase()}:${ctx.row.revoked_at}`,
      occurredAt: ctx.occurredAt
    });
  }
}

export interface EventContext<T> {
  row: T;
  correlationId: string;
  causationId: string | null;
  occurredAt: string;
}
