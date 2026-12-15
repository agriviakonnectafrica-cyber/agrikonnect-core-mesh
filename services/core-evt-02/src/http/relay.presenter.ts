import { DeliveryAttemptRow, RelayCheckpointRow, RelayJobRow } from '../domain/relay.types';

/**
 * Projection des lignes SQL vers les schémas REST `core-evt-02` v1.0.
 *
 * Les propriétés strictement conformes au contrat sont exposées ; aucune
 * colonne interne (`event_payload`, `producer_instance`, `causation_id`) ne
 * fuit dans la réponse. `payloadReference` est renvoyé tel quel : c'est une
 * référence de stockage, jamais une URL publique (contrat de transport §5).
 */

const instant = (value: Date | null | undefined): string | null =>
  value === null || value === undefined ? null : new Date(value).toISOString();

export interface EventRelayJobResponse {
  [key: string]: unknown;
  id: string;
  eventId: string;
  eventCode: string;
  schemaVersion: string;
  producerService: string;
  destinationService: string;
  deliveryKey: string;
  idempotencyKey: string;
  payloadReference?: string | null;
  routingContext?: Record<string, unknown> | null;
  deliveryStatus: string;
  correlationId: string;
  occurredAt: string;
  availableAt: string;
  createdAt: string;
  deliveredAt?: string | null;
}

export function toJobResponse(row: RelayJobRow): EventRelayJobResponse {
  const response: EventRelayJobResponse = {
    id: row.id,
    eventId: row.event_id,
    eventCode: row.event_code,
    schemaVersion: row.schema_version,
    producerService: row.producer_service,
    destinationService: row.destination_service,
    deliveryKey: row.delivery_key,
    idempotencyKey: row.idempotency_key,
    deliveryStatus: row.delivery_status,
    correlationId: row.correlation_id,
    occurredAt: instant(row.occurred_at) as string,
    availableAt: instant(row.available_at) as string,
    createdAt: instant(row.created_at) as string
  };
  if (row.payload_reference !== null) response.payloadReference = row.payload_reference;
  if (row.routing_context !== null) response.routingContext = row.routing_context;
  if (row.delivered_at !== null) response.deliveredAt = instant(row.delivered_at);
  return response;
}

export interface EventDeliveryAttemptResponse {
  [key: string]: unknown;
  id: string;
  relayJobId: string;
  attemptNumber: number;
  attemptStatus: string;
  responseCode: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
  nextRetryAt: string | null;
}

export function toAttemptResponse(row: DeliveryAttemptRow): EventDeliveryAttemptResponse {
  return {
    id: row.id,
    relayJobId: row.relay_job_id,
    attemptNumber: row.attempt_number,
    attemptStatus: row.attempt_status,
    responseCode: row.response_code,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    startedAt: instant(row.started_at) as string,
    completedAt: instant(row.completed_at),
    nextRetryAt: instant(row.next_retry_at)
  };
}

export interface EventRelayCheckpointResponse {
  [key: string]: unknown;
  id: string;
  sourceService: string;
  sourceName: string;
  partitionKey: string;
  checkpointValue: string;
  checkpointAt: string;
  updatedAt: string;
}

export function toCheckpointResponse(row: RelayCheckpointRow): EventRelayCheckpointResponse {
  return {
    id: row.id,
    sourceService: row.source_service,
    sourceName: row.source_name,
    partitionKey: row.partition_key,
    checkpointValue: row.checkpoint_value,
    checkpointAt: instant(row.checkpoint_at) as string,
    updatedAt: instant(row.updated_at) as string
  };
}
