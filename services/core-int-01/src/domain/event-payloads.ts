/**
 * Événements Phase 4 de CORE-INT-01 et clés d'idempotence Outbox.
 *
 * SOURCE NORMATIVE : `contracts/CORE-EVENT-CONTRACTS-001/event-catalog.json`
 *   - 8 événements, producteur `CORE-INT-01`, tous en classification
 *     `confidentiel` (le catalogue écrit en minuscules ; la colonne
 *     `data_classification` exige l'énumération majuscule — cf. CHECK V002).
 *   - Stream : `core-mesh.integration.execution.v1`
 *   - partitionKey catalogue : `payload.executionId` (sauf
 *     `integration.error.recorded.v1` : `payload.integrationExecutionId`)
 *   - idempotencyKey catalogue : `<executionId> + <ÉTAT>` (sauf erreur :
 *     `integrationErrorId`)
 *
 * Toute émission hors de ce catalogue est refusée avant la base.
 */

export const INT_01_EVENT_TYPES = [
  'integration.execution.queued.v1',
  'integration.execution.started.v1',
  'integration.execution.succeeded.v1',
  'integration.execution.partially_succeeded.v1',
  'integration.execution.failed.v1',
  'integration.execution.retry_scheduled.v1',
  'integration.execution.cancelled.v1',
  'integration.error.recorded.v1'
] as const;

export type Int01EventType = (typeof INT_01_EVENT_TYPES)[number];

export const INT_01_EVENT_STREAM = 'core-mesh.integration.execution.v1';

export interface EventDefinition {
  readonly eventType: Int01EventType;
  readonly eventVersion: number;
  readonly schemaVersion: string;
  readonly aggregateType: string;
  readonly dataClassification: 'CONFIDENTIEL';
  readonly payloadDefinition: 'IntegrationExecution' | 'IntegrationError';
}

export const EVENT_DEFINITIONS: Readonly<Record<Int01EventType, EventDefinition>> = Object.freeze({
  'integration.execution.queued.v1': {
    eventType: 'integration.execution.queued.v1', eventVersion: 1, schemaVersion: '1.0.0',
    aggregateType: 'IntegrationExecution', dataClassification: 'CONFIDENTIEL', payloadDefinition: 'IntegrationExecution'
  },
  'integration.execution.started.v1': {
    eventType: 'integration.execution.started.v1', eventVersion: 1, schemaVersion: '1.0.0',
    aggregateType: 'IntegrationExecution', dataClassification: 'CONFIDENTIEL', payloadDefinition: 'IntegrationExecution'
  },
  'integration.execution.succeeded.v1': {
    eventType: 'integration.execution.succeeded.v1', eventVersion: 1, schemaVersion: '1.0.0',
    aggregateType: 'IntegrationExecution', dataClassification: 'CONFIDENTIEL', payloadDefinition: 'IntegrationExecution'
  },
  'integration.execution.partially_succeeded.v1': {
    eventType: 'integration.execution.partially_succeeded.v1', eventVersion: 1, schemaVersion: '1.0.0',
    aggregateType: 'IntegrationExecution', dataClassification: 'CONFIDENTIEL', payloadDefinition: 'IntegrationExecution'
  },
  'integration.execution.failed.v1': {
    eventType: 'integration.execution.failed.v1', eventVersion: 1, schemaVersion: '1.0.0',
    aggregateType: 'IntegrationExecution', dataClassification: 'CONFIDENTIEL', payloadDefinition: 'IntegrationExecution'
  },
  'integration.execution.retry_scheduled.v1': {
    eventType: 'integration.execution.retry_scheduled.v1', eventVersion: 1, schemaVersion: '1.0.0',
    aggregateType: 'IntegrationExecution', dataClassification: 'CONFIDENTIEL', payloadDefinition: 'IntegrationExecution'
  },
  'integration.execution.cancelled.v1': {
    eventType: 'integration.execution.cancelled.v1', eventVersion: 1, schemaVersion: '1.0.0',
    aggregateType: 'IntegrationExecution', dataClassification: 'CONFIDENTIEL', payloadDefinition: 'IntegrationExecution'
  },
  'integration.error.recorded.v1': {
    eventType: 'integration.error.recorded.v1', eventVersion: 1, schemaVersion: '1.0.0',
    aggregateType: 'IntegrationError', dataClassification: 'CONFIDENTIEL', payloadDefinition: 'IntegrationError'
  }
});

/**
 * Clé d'idempotence Outbox, alignée sur le catalogue.
 *
 * `executionId + ETAT` — l'état garantit qu'une même exécution peut émettre
 * un événement par transition sans collision, et qu'un rejeu de la MÊME
 * transition est absorbé par `uq_technical_outbox_event_idempotency`.
 *
 * `integration.error.recorded.v1` fait exception : sa clé est
 * `integrationErrorId` (catalogue), car une erreur est un fait unique.
 */
export function outboxIdempotencyKey(eventType: Int01EventType, subjectId: string): string {
  switch (eventType) {
    case 'integration.execution.queued.v1': return `${subjectId}:QUEUED`;
    case 'integration.execution.started.v1': return `${subjectId}:STARTED`;
    case 'integration.execution.succeeded.v1': return `${subjectId}:SUCCEEDED`;
    case 'integration.execution.partially_succeeded.v1': return `${subjectId}:PARTIALLY_SUCCEEDED`;
    case 'integration.execution.failed.v1': return `${subjectId}:FAILED`;
    case 'integration.execution.retry_scheduled.v1': return `${subjectId}:RETRY_SCHEDULED`;
    case 'integration.execution.cancelled.v1': return `${subjectId}:CANCELLED`;
    case 'integration.error.recorded.v1': return subjectId;
    default: throw new Error('Type d’événement hors catalogue Phase 4 (CORE-INT-01).');
  }
}

/** Clé de partition, alignée sur `payload.executionId` du catalogue. */
export function partitionKeyFor(eventType: Int01EventType, executionId: string): string {
  // Le catalogue indexe l'erreur sur `payload.integrationExecutionId` : la
  // partition reste donc l'exécution, ce qui garantit l'ordre par exécution.
  if (eventType === 'integration.error.recorded.v1') return executionId;
  return executionId;
}

export function isInt01EventType(value: string): value is Int01EventType {
  return (INT_01_EVENT_TYPES as readonly string[]).includes(value);
}

/** Charge `IntegrationExecution` — conforme à `payloads.schema.json`. */
export interface IntegrationExecutionPayload extends Record<string, unknown> {
  executionId: string;
  integrationDefinitionId: string;
  connectorConfigurationId: string;
  transformationDefinitionId: string | null;
  executionReference: string;
  executionStatus: string;
  requestingService: string;
  correlationId: string;
  queuedAt: string;
  startedAt: string | null;
  completedAt: string | null;
}

/** Charge `IntegrationError` — conforme à `payloads.schema.json`. */
export interface IntegrationErrorPayload extends Record<string, unknown> {
  integrationErrorId: string;
  integrationExecutionId: string;
  errorCode: string;
  errorCategory: string;
  retryable: boolean;
  occurredAt: string;
}

/** Champs du schéma `IntegrationExecution` — aucun champ hors contrat. */
export const INTEGRATION_EXECUTION_PAYLOAD_FIELDS = [
  'executionId', 'integrationDefinitionId', 'connectorConfigurationId', 'transformationDefinitionId',
  'executionReference', 'executionStatus', 'requestingService', 'correlationId',
  'queuedAt', 'startedAt', 'completedAt'
] as const;

/** Champs du schéma `IntegrationError` — aucun champ hors contrat. */
export const INTEGRATION_ERROR_PAYLOAD_FIELDS = [
  'integrationErrorId', 'integrationExecutionId', 'errorCode', 'errorCategory', 'retryable', 'occurredAt'
] as const;
