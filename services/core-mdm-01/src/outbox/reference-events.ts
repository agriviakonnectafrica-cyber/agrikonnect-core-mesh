import { PoolClient } from 'pg';
import { TransactionalOutbox, currentCorrelation } from '@agrikonnect/core-common';

/**
 * Evénements MDM produits par CORE-MDM-01 — catalogue Phase 4.
 *
 * Chaque charge utile est strictement conforme au `$defs` correspondant de
 * `payloads.schema.json` (ReferenceDomain, ReferenceVersion, ReferenceItemChange)
 * et l'enveloppe porte les champs requis par `envelope.schema.json`.
 *
 * Aucune émission n'est faite hors transaction : la ligne d'outbox est écrite
 * dans la même transaction que la mutation métier, ce qui garantit
 * l'atomicité exigée (MDM-01-D12).
 */
export class ReferenceEventPublisher {
  constructor(private readonly outbox: TransactionalOutbox, private readonly serviceInstance: string) {}

  private traceparent(): string {
    return currentCorrelation()?.traceparent ?? `00-${'0'.repeat(32)}-${'0'.repeat(16)}-01`;
  }

  private async emit(client: PoolClient, input: {
    eventType: string;
    aggregateType: string;
    aggregateId: string;
    payload: Record<string, unknown>;
    correlationId: string;
    causationId: string | null;
    idempotencyKey: string;
    occurredAt: string;
    partitionKey: string;
  }): Promise<void> {
    await this.outbox.append(client, {
      eventType: input.eventType,
      eventVersion: 1,
      aggregateType: input.aggregateType,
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

  domainCreated(client: PoolClient, input: {
    domainId: string; domainCode: string; domainName: string; status: string;
    correlationId: string; causationId: string | null; occurredAt: string;
  }): Promise<void> {
    return this.emit(client, {
      eventType: 'reference.domain.created.v1',
      aggregateType: 'REFERENCE_DOMAIN',
      aggregateId: input.domainId,
      partitionKey: input.domainId,
      payload: {
        domainId: input.domainId,
        domainCode: input.domainCode,
        domainName: input.domainName,
        status: input.status
      },
      correlationId: input.correlationId,
      causationId: input.causationId,
      idempotencyKey: input.domainId,
      occurredAt: input.occurredAt
    });
  }

  versionEvent(client: PoolClient, status: 'created' | 'validated' | 'published' | 'deprecated' | 'retired', input: {
    versionId: string; domainId: string; versionNumber: number; versionStatus: string;
    effectiveFrom: string | null; effectiveUntil: string | null; publishedAt: string | null;
    correlationId: string; causationId: string | null; occurredAt: string;
  }): Promise<void> {
    return this.emit(client, {
      eventType: `reference.version.${status}.v1`,
      aggregateType: 'REFERENCE_VERSION',
      aggregateId: input.versionId,
      partitionKey: input.versionId,
      payload: {
        referenceVersionId: input.versionId,
        domainId: input.domainId,
        versionNumber: input.versionNumber,
        versionStatus: input.versionStatus,
        effectiveFrom: input.effectiveFrom,
        effectiveUntil: input.effectiveUntil,
        publishedAt: input.publishedAt
      },
      correlationId: input.correlationId,
      causationId: input.causationId,
      // Idempotence du catalogue : versionId pour la création, versionId + STATUT pour les franchissements.
      idempotencyKey: status === 'created' ? input.versionId : `${input.versionId}:${input.versionStatus}`,
      occurredAt: input.occurredAt
    });
  }

  itemChanged(client: PoolClient, input: {
    changeHistoryId: string; domainId: string; referenceVersionId: string; referenceItemId: string;
    itemCode: string; itemLabel: string; attributes: Record<string, unknown>; itemStatus: string;
    changeType: string; changedAt: string; changedBy: string; correlationId: string; causationId: string | null;
  }): Promise<void> {
    return this.emit(client, {
      eventType: 'reference.item.changed.v1',
      aggregateType: 'REFERENCE_ITEM',
      aggregateId: input.referenceItemId,
      partitionKey: input.referenceVersionId,
      // Charge utile strictement alignée sur payloads.schema.json#/$defs/ReferenceItemChange.
      payload: {
        changeHistoryId: input.changeHistoryId,
        domainId: input.domainId,
        referenceVersionId: input.referenceVersionId,
        referenceItemId: input.referenceItemId,
        itemCode: input.itemCode,
        itemLabel: input.itemLabel,
        attributes: input.attributes,
        status: input.itemStatus,
        changeType: input.changeType,
        changedBy: input.changedBy,
        changedAt: input.changedAt
      },
      correlationId: input.correlationId,
      causationId: input.causationId,
      idempotencyKey: input.changeHistoryId,
      occurredAt: input.changedAt
    });
  }
}
