import { PoolClient } from 'pg';
import { TransactionalOutbox, currentCorrelation } from '@agrikonnect/core-common';
import { IdentifierMappingRow, IdentifierMappingValidationRow, toMappingResponse } from '../domain/mapping.types';

/**
 * Événements CORE-MDM-02 — catalogue Phase 4 (`CORE-EVENT-CONTRACTS-001`).
 *
 * Les 8 événements `identifier.mapping.*.v1` sont produits ici. Chaque charge
 * utile est strictement conforme au `$defs` correspondant de
 * `payloads.schema.json` (IdentifierMapping / IdentifierMappingValidation /
 * IdentifierMappingResolution) et l'enveloppe porte `schemaVersion`,
 * `partitionKey`, `dataClassification=confidentiel`, `producerInstance` et
 * `traceparent` (colonnes V002 de l'Outbox).
 *
 * Aucune émission hors transaction : la ligne d'Outbox est écrite dans la même
 * transaction que la mutation métier (MDM-02-D12), garantissant l'atomicité.
 */
export class MappingEventPublisher {
  constructor(private readonly outbox: TransactionalOutbox, private readonly serviceInstance: string) {}

  private traceparent(): string {
    return currentCorrelation()?.traceparent ?? `00-${'0'.repeat(32)}-${'0'.repeat(16)}-01`;
  }

  private mappingPayload(row: IdentifierMappingRow): Record<string, unknown> {
    const response = toMappingResponse(row);
    return {
      mappingId: response.id,
      sourceNamespaceId: response.sourceNamespaceId,
      targetNamespaceId: response.targetNamespaceId,
      sourceIdentifier: response.sourceIdentifier,
      targetIdentifier: response.targetIdentifier,
      mappingStatus: response.mappingStatus,
      mappingMethod: response.mappingMethod,
      confidenceScore: response.confidenceScore,
      createdBy: response.createdBy,
      createdAt: response.createdAt,
      updatedAt: response.updatedAt
    };
  }

  private async emit(client: PoolClient, input: {
    eventType: string;
    aggregateId: string;
    payload: Record<string, unknown>;
    correlationId: string;
    causationId: string | null;
    idempotencyKey: string;
    occurredAt: string;
  }): Promise<void> {
    await this.outbox.append(client, {
      eventType: input.eventType,
      eventVersion: 1,
      aggregateType: 'IDENTIFIER_MAPPING',
      aggregateId: input.aggregateId,
      payload: input.payload,
      correlationId: input.correlationId,
      causationId: input.causationId,
      idempotencyKey: input.idempotencyKey,
      occurredAt: input.occurredAt,
      schemaVersion: '1.0.0',
      partitionKey: input.aggregateId,
      dataClassification: 'CONFIDENTIEL',
      producerInstance: this.serviceInstance,
      traceparent: this.traceparent()
    });
  }

  mappingCreated(client: PoolClient, input: MappingEventInput): Promise<void> {
    return this.emit(client, {
      eventType: 'identifier.mapping.created.v1',
      aggregateId: input.row.id.toLowerCase(),
      payload: this.mappingPayload(input.row),
      correlationId: input.correlationId,
      causationId: input.causationId,
      // Catalogue : idempotencyKey = mappingId + CREATED.
      idempotencyKey: `${input.row.id.toLowerCase()}:CREATED`,
      occurredAt: input.occurredAt
    });
  }

  mappingUpdated(client: PoolClient, input: MappingEventInput): Promise<void> {
    return this.emit(client, {
      eventType: 'identifier.mapping.updated.v1',
      aggregateId: input.row.id.toLowerCase(),
      payload: this.mappingPayload(input.row),
      correlationId: input.correlationId,
      causationId: input.causationId,
      // Catalogue : mappingId + updatedAt.
      idempotencyKey: `${input.row.id.toLowerCase()}:${input.row.updated_at}`,
      occurredAt: input.occurredAt
    });
  }

  async validationResolved(client: PoolClient, input: {
    row: IdentifierMappingRow;
    validation: IdentifierMappingValidationRow;
    status: 'validated' | 'rejected';
    correlationId: string;
    causationId: string | null;
    occurredAt: string;
  }): Promise<void> {
    await this.emit(client, {
      eventType: `identifier.mapping.${input.status}.v1`,
      aggregateId: input.row.id.toLowerCase(),
      payload: {
        validationId: input.validation.id.toLowerCase(),
        mappingId: input.row.id.toLowerCase(),
        validationType: input.validation.validation_type,
        validationStatus: input.validation.validation_status,
        validatedBy: input.validation.validated_by,
        validatedAt: input.validation.validated_at
      },
      correlationId: input.correlationId,
      causationId: input.causationId,
      // Catalogue : validationId + VALIDATED|REJECTED.
      idempotencyKey: `${input.validation.id.toLowerCase()}:${input.status.toUpperCase()}`,
      occurredAt: input.occurredAt
    });
  }

  mappingLifecycle(client: PoolClient, input: MappingEventInput & {
    action: 'deactivated' | 'reactivated';
  }): Promise<void> {
    return this.emit(client, {
      eventType: `identifier.mapping.${input.action}.v1`,
      aggregateId: input.row.id.toLowerCase(),
      payload: this.mappingPayload(input.row),
      correlationId: input.correlationId,
      causationId: input.causationId,
      idempotencyKey: `${input.row.id.toLowerCase()}:${input.action === 'deactivated' ? 'DEACTIVATED' : 'REACTIVATED'}`,
      occurredAt: input.occurredAt
    });
  }

  conflictDetected(client: PoolClient, input: MappingEventInput): Promise<void> {
    return this.emit(client, {
      eventType: 'identifier.mapping.conflict_detected.v1',
      aggregateId: input.row.id.toLowerCase(),
      payload: this.mappingPayload(input.row),
      correlationId: input.correlationId,
      causationId: input.causationId,
      idempotencyKey: `${input.row.id.toLowerCase()}:CONFLICT`,
      occurredAt: input.occurredAt
    });
  }

  conflictResolved(client: PoolClient, input: MappingEventInput & {
    resolution: 'CONFIRMED' | 'REJECTED' | 'CONFLICT_RESOLVED';
    targetIdentifier: string | null;
    justification: string;
    evidenceReference: string | null;
    resolvedBy: string;
  }): Promise<void> {
    const resolvedAt = input.occurredAt;
    return this.emit(client, {
      eventType: 'identifier.mapping.resolved.v1',
      aggregateId: input.row.id.toLowerCase(),
      payload: {
        mappingId: input.row.id.toLowerCase(),
        resolution: input.resolution,
        targetIdentifier: input.targetIdentifier,
        justification: input.justification,
        evidenceReference: input.evidenceReference,
        resolvedBy: input.resolvedBy,
        resolvedAt
      },
      correlationId: input.correlationId,
      causationId: input.causationId,
      // Catalogue : mappingId + resolvedAt.
      idempotencyKey: `${input.row.id.toLowerCase()}:${resolvedAt}`,
      occurredAt: resolvedAt
    });
  }
}

export interface MappingEventInput {
  row: IdentifierMappingRow;
  correlationId: string;
  causationId: string | null;
  occurredAt: string;
}
