/**
 * Projection base → API.
 *
 * Règle stricte : la réponse HTTP ne porte JAMAIS un champ absent du schéma
 * OpenAPI. Les colonnes techniques du DDL (`quarantine_reason`, `reviewed_by`,
 * `error_summary` détaillé) sont volontairement ABSENTES des représentations
 * `PaymentWebhookReceipt`, `PaymentWebhookProcessing` et
 * `PaymentWebhookEventReference` : les exposer violerait `additionalProperties: false`.
 */
import { EventReferenceRow, ProcessingRow, ReceiptRow } from '../persistence/webhook.repository';

/** Instant ISO-8601 UTC avec microsecondes, tel que le contrat `Timestamp`. */
function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

export function presentReceipt(row: ReceiptRow): Record<string, unknown> {
  return {
    id: row.id,
    providerCode: row.provider_code,
    providerEnvironment: row.provider_environment,
    externalNotificationId: row.external_notification_id,
    notificationType: row.notification_type,
    payloadHash: row.payload_hash,
    payloadReference: row.payload_reference,
    signatureValidationStatus: row.signature_validation_status,
    receiptStatus: row.receipt_status,
    receivedAt: iso(row.received_at),
    verifiedAt: iso(row.verified_at)
  };
}

export function presentProcessing(row: ProcessingRow): Record<string, unknown> {
  return {
    id: row.id,
    webhookReceiptId: row.webhook_receipt_id,
    processingAttempt: row.processing_attempt,
    processingStatus: row.processing_status,
    processingResultCode: row.processing_result_code,
    // `errorSummary` est un RÉSUMÉ masqué : jamais un message technique brut.
    errorSummary: redactSummary(row.error_summary),
    correlationId: row.correlation_id,
    startedAt: iso(row.started_at),
    completedAt: iso(row.completed_at),
    nextRetryAt: iso(row.next_retry_at)
  };
}

export function presentEventReference(row: EventReferenceRow): Record<string, unknown> {
  return {
    id: row.id,
    webhookReceiptId: row.webhook_receipt_id,
    eventType: row.event_type,
    externalOperationReference: row.external_operation_reference,
    internalOperationReference: row.internal_operation_reference,
    destinationService: row.destination_service,
    referenceStatus: row.reference_status,
    createdAt: iso(row.created_at),
    publishedAt: iso(row.published_at)
  };
}

/**
 * Un résumé d'erreur ne doit jamais divulguer un secret ni une trace technique.
 * On borne la longueur et on filtre les motifs sensibles connus.
 */
function redactSummary(summary: string | null): string | null {
  if (summary === null) return null;
  const cleaned = summary
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/sk_(live|test)_[A-Za-z0-9]+/g, '[REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]{10,}/g, '[REDACTED]');
  return cleaned.length > 500 ? `${cleaned.slice(0, 500)}…` : cleaned;
}
