/**
 * Catalogues FERMÉS de statuts — alignés sur les contraintes CHECK du DDL Étape D.
 *
 * Ces catalogues sont vérifiés contre la base par un test d'intégration : si la
 * migration et le code divergent, la suite échoue. Aucune valeur hors schéma
 * n'est jamais écrite.
 */

/** `payment_webhook_receipt.receipt_status` (V001). */
export const RECEIPT_STATUSES = Object.freeze(['RECEIVED', 'VERIFIED', 'INVALID_SIGNATURE', 'DUPLICATE', 'REJECTED'] as const);
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

/** `payment_webhook_receipt.signature_validation_status` — harmonisation GATE-A (valeurs utilisées). */
export const SIGNATURE_VALIDATION_STATUSES = Object.freeze(['PENDING', 'VALID', 'INVALID', 'UNKNOWN'] as const);
export type SignatureValidationStatus = (typeof SIGNATURE_VALIDATION_STATUSES)[number];

/** `payment_webhook_processing.processing_status` (V001 + V002 qui ajoute QUARANTINED). */
export const PROCESSING_STATUSES = Object.freeze([
  'PENDING',
  'PROCESSING',
  'SUCCEEDED',
  'RETRY_SCHEDULED',
  'FAILED',
  'QUARANTINED'
] as const);
export type ProcessingStatus = (typeof PROCESSING_STATUSES)[number];

/** `payment_webhook_event_reference.reference_status` (valeurs utilisées par le service). */
export const REFERENCE_STATUSES = Object.freeze(['PENDING', 'PUBLISHED', 'REPLAYED', 'QUARANTINED'] as const);
export type ReferenceStatus = (typeof REFERENCE_STATUSES)[number];

/** `technical_outbox_event.publication_status` (V001). */
export const OUTBOX_STATUSES = Object.freeze(['PENDING', 'PROCESSING', 'RETRY_SCHEDULED', 'PUBLISHED', 'DEAD_LETTER'] as const);
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

/** Classification de donnée des événements publiés (catalogue Phase 4). */
export const DATA_CLASSIFICATIONS = Object.freeze(['PUBLIC', 'INTERNE', 'CONFIDENTIEL', 'SECRET'] as const);
export type DataClassification = (typeof DATA_CLASSIFICATIONS)[number];

/**
 * Raisons de quarantaine — texte libre borné stocké dans `quarantine_reason`.
 * On normalise en codes stables pour que l'exploitation puisse filtrer.
 */
export const QUARANTINE_REASONS = Object.freeze([
  'INVALID_SIGNATURE',
  'REPLAY_WINDOW_EXCEEDED',
  'UNKNOWN_PROVIDER',
  'MALFORMED_PAYLOAD',
  'PROVIDER_DISABLED',
  'MAX_ATTEMPTS_EXCEEDED',
  'PROCESSING_ERROR'
] as const);
export type QuarantineReason = (typeof QUARANTINE_REASONS)[number];

/** Verdict de signature → statut de reçu correspondant. */
export function receiptStatusForVerdict(valid: boolean): ReceiptStatus {
  return valid ? 'VERIFIED' : 'INVALID_SIGNATURE';
}

/** Verdict de signature → statut de validation harmonisé. */
export function signatureStatusForVerdict(valid: boolean): SignatureValidationStatus {
  return valid ? 'VALID' : 'INVALID';
}

/** Un reçu est « traitable » s'il a une signature valide et n'est pas terminal. */
export function isProcessableReceipt(receiptStatus: string): boolean {
  return receiptStatus === 'RECEIVED' || receiptStatus === 'VERIFIED';
}

/** Un statut de traitement est terminal s'il n'ouvre plus de transition automatique. */
export function isTerminalProcessing(status: string): boolean {
  return status === 'SUCCEEDED' || status === 'FAILED' || status === 'QUARANTINED';
}
