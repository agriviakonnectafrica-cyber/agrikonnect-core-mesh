/**
 * Construction des payloads des DIX événements du catalogue Phase 4 produits par
 * CORE-PAY-02 (`contracts/CORE-EVENT-CONTRACTS-001/event-catalog.json`).
 *
 * Chaque payload est MINIMISÉ et EXPURGÉ : ni corps brut, ni secret, ni
 * référence de clé. Les champs correspondent aux définitions de payload du
 * catalogue (`WebhookReceipt`, `WebhookProcessing`, `WebhookEventReference`).
 *
 * Contrainte dure du catalogue : `payloadDefinition` ∈ {WebhookReceipt,
 * WebhookProcessing, WebhookEventReference}. Aucun événement hors ces trois
 * formes n'est émis.
 */
import { DataClassification } from './status-catalog';

export const PAY_02_EVENT_TYPES = Object.freeze([
  'payment.webhook.received.v1',
  'payment.webhook.verified.v1',
  'payment.webhook.invalid_signature.v1',
  'payment.webhook.duplicate.v1',
  'payment.webhook.rejected.v1',
  'payment.webhook.processing_started.v1',
  'payment.webhook.processing_succeeded.v1',
  'payment.webhook.processing_retry_scheduled.v1',
  'payment.webhook.processing_failed.v1',
  'payment.webhook.reconciled.v1'
] as const);

export type Pay02EventType = (typeof PAY_02_EVENT_TYPES)[number];

export interface EventDefinition {
  readonly eventType: Pay02EventType;
  readonly eventVersion: number;
  readonly schemaVersion: string;
  readonly payloadDefinition: 'WebhookReceipt' | 'WebhookProcessing' | 'WebhookEventReference';
  readonly dataClassification: DataClassification;
  readonly aggregateType: string;
}

/**
 * Définitions alignées sur le catalogue. `eventVersion` suit le suffixe `.vN` ;
 * `schemaVersion` est la version SemVer du schéma de payload.
 */
export const EVENT_DEFINITIONS: Readonly<Record<Pay02EventType, EventDefinition>> = Object.freeze({
  'payment.webhook.received.v1': def('payment.webhook.received.v1', 'WebhookReceipt', 'SECRET', 'PAYMENT_WEBHOOK_RECEIPT'),
  'payment.webhook.verified.v1': def('payment.webhook.verified.v1', 'WebhookReceipt', 'SECRET', 'PAYMENT_WEBHOOK_RECEIPT'),
  'payment.webhook.invalid_signature.v1': def('payment.webhook.invalid_signature.v1', 'WebhookReceipt', 'SECRET', 'PAYMENT_WEBHOOK_RECEIPT'),
  'payment.webhook.duplicate.v1': def('payment.webhook.duplicate.v1', 'WebhookReceipt', 'SECRET', 'PAYMENT_WEBHOOK_RECEIPT'),
  'payment.webhook.rejected.v1': def('payment.webhook.rejected.v1', 'WebhookReceipt', 'SECRET', 'PAYMENT_WEBHOOK_RECEIPT'),
  'payment.webhook.processing_started.v1': def('payment.webhook.processing_started.v1', 'WebhookProcessing', 'CONFIDENTIEL', 'PAYMENT_WEBHOOK_PROCESSING'),
  'payment.webhook.processing_succeeded.v1': def('payment.webhook.processing_succeeded.v1', 'WebhookProcessing', 'CONFIDENTIEL', 'PAYMENT_WEBHOOK_PROCESSING'),
  'payment.webhook.processing_retry_scheduled.v1': def('payment.webhook.processing_retry_scheduled.v1', 'WebhookProcessing', 'CONFIDENTIEL', 'PAYMENT_WEBHOOK_PROCESSING'),
  'payment.webhook.processing_failed.v1': def('payment.webhook.processing_failed.v1', 'WebhookProcessing', 'CONFIDENTIEL', 'PAYMENT_WEBHOOK_PROCESSING'),
  'payment.webhook.reconciled.v1': def('payment.webhook.reconciled.v1', 'WebhookEventReference', 'CONFIDENTIEL', 'PAYMENT_WEBHOOK_EVENT_REFERENCE')
} satisfies Record<Pay02EventType, EventDefinition>);

function def(
  eventType: Pay02EventType,
  payloadDefinition: EventDefinition['payloadDefinition'],
  dataClassification: DataClassification,
  aggregateType: string
): EventDefinition {
  const version = Number(/\.v(\d+)$/.exec(eventType)![1]);
  return Object.freeze({ eventType, eventVersion: version, schemaVersion: '1.0.0', payloadDefinition, dataClassification, aggregateType });
}

// ───────────────────────────── formes de payload ─────────────────────────────

export interface ReceiptPayloadSource {
  readonly id: string;
  readonly providerCode: string;
  readonly providerEnvironment: string;
  readonly notificationType: string;
  readonly payloadHash: string;
  readonly payloadReference: string;
  readonly signatureValidationStatus: string;
  readonly receiptStatus: string;
  readonly receivedAt: string;
}

export interface ProcessingPayloadSource {
  readonly id: string;
  readonly webhookReceiptId: string;
  readonly processingAttempt: number;
  readonly processingStatus: string;
  readonly processingResultCode: string | null;
  readonly errorSummary: string | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
}

export interface EventReferencePayloadSource {
  readonly id: string;
  readonly webhookReceiptId: string;
  readonly eventType: string;
  readonly externalOperationReference: string | null;
  readonly internalOperationReference: string | null;
  readonly destinationService: string | null;
  readonly referenceStatus: string;
  readonly createdAt: string;
  readonly publishedAt: string | null;
}

/** Payload `WebhookReceipt` — miroir exact de l'exemple du catalogue. */
export function receiptPayload(r: ReceiptPayloadSource): Record<string, unknown> {
  return {
    webhookReceiptId: r.id,
    providerCode: r.providerCode,
    providerEnvironment: r.providerEnvironment,
    notificationType: r.notificationType,
    payloadHash: r.payloadHash,
    payloadReference: r.payloadReference,
    signatureValidationStatus: r.signatureValidationStatus,
    receiptStatus: r.receiptStatus,
    receivedAt: r.receivedAt
  };
}

/** Payload `WebhookProcessing` — minimisé, sans message technique brut. */
export function processingPayload(p: ProcessingPayloadSource): Record<string, unknown> {
  return {
    webhookProcessingId: p.id,
    webhookReceiptId: p.webhookReceiptId,
    processingAttempt: p.processingAttempt,
    processingStatus: p.processingStatus,
    processingResultCode: p.processingResultCode,
    errorSummary: p.errorSummary,
    startedAt: p.startedAt,
    completedAt: p.completedAt
  };
}

/** Payload `WebhookEventReference` — référence de rapprochement sans FK inter-service. */
export function eventReferencePayload(e: EventReferencePayloadSource): Record<string, unknown> {
  return {
    eventReferenceId: e.id,
    webhookReceiptId: e.webhookReceiptId,
    eventType: e.eventType,
    externalOperationReference: e.externalOperationReference,
    internalOperationReference: e.internalOperationReference,
    destinationService: e.destinationService,
    referenceStatus: e.referenceStatus,
    createdAt: e.createdAt,
    publishedAt: e.publishedAt
  };
}

/**
 * Clé d'idempotence Outbox, selon la règle du catalogue :
 *  - reçu     : `<webhookReceiptId>:<STATUT>`
 *  - traitement : `<processingId>:<STATUT>`
 *  - référence  : `<eventReferenceId>`
 * La stabilité de cette clé est ce qui garantit « zéro double publication ».
 */
export function outboxIdempotencyKey(eventType: Pay02EventType, subjectId: string): string {
  switch (eventType) {
    case 'payment.webhook.received.v1':
      return `${subjectId}:RECEIVED`;
    case 'payment.webhook.verified.v1':
      return `${subjectId}:VERIFIED`;
    case 'payment.webhook.invalid_signature.v1':
      return `${subjectId}:INVALID_SIGNATURE`;
    case 'payment.webhook.duplicate.v1':
      return `${subjectId}:DUPLICATE`;
    case 'payment.webhook.rejected.v1':
      return `${subjectId}:REJECTED`;
    case 'payment.webhook.processing_started.v1':
      return `${subjectId}:PROCESSING`;
    case 'payment.webhook.processing_succeeded.v1':
      return `${subjectId}:SUCCEEDED`;
    case 'payment.webhook.processing_retry_scheduled.v1':
      // Une nouvelle tentative est un NOUVEAU traitement (id de processing
      // distinct) : la clé reste donc stable par traitement, pas par reçu.
      return `${subjectId}:RETRY_SCHEDULED`;
    case 'payment.webhook.processing_failed.v1':
      return `${subjectId}:FAILED`;
    case 'payment.webhook.reconciled.v1':
      return subjectId;
    default:
      throw new Error('Type d’événement hors catalogue Phase 4.');
  }
}

/** Vérifie qu'un type est bien au catalogue (jamais d'émission hors catalogue). */
export function isPay02EventType(value: string): value is Pay02EventType {
  return (PAY_02_EVENT_TYPES as readonly string[]).includes(value);
}
