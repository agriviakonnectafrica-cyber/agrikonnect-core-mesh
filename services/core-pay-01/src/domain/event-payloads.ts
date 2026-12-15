/**
 * Construction des payloads d'événements depuis les lignes persistées.
 *
 * ARBITRAGE CORRIGÉ — `CORE-LOT6-PAYLOAD-ARBITRAGE-001-CORRIGENDUM` §3 :
 * le payload de `payment.provider_interaction.recorded.v1` est l'objet
 * `PaymentInteraction` du schéma Phase 4
 * (`payloads.schema.json#/$defs/PaymentInteraction`, `additionalProperties: false`),
 * **dérivé de la ligne d'interaction réellement insérée**.
 *
 * Aucun champ n'est inventé : chaque propriété provient d'une colonne.
 */
import { InteractionRow } from '../persistence/interaction.repository';

/**
 * Forme exacte de `$defs.PaymentInteraction` — `additionalProperties: false`.
 *
 * Propriétés : interactionId, providerOperationId, interactionNumber,
 * interactionType, responseReference, responseCode, interactionStatus,
 * errorCode, startedAt, completedAt.
 * Requis : interactionId, providerOperationId, interactionNumber,
 * interactionType, interactionStatus, startedAt.
 */
export interface PaymentInteractionPayload extends Record<string, unknown> {
  interactionId: string;
  providerOperationId: string;
  interactionNumber: number;
  interactionType: string;
  responseReference: string | null;
  responseCode: string | null;
  interactionStatus: string;
  errorCode: string | null;
  startedAt: string;
  completedAt: string | null;
}

/** Convertit une ligne `payment_provider_interaction` en payload catalogue. */
export function buildPaymentInteractionPayload(row: InteractionRow): PaymentInteractionPayload {
  return {
    interactionId: row.id,
    providerOperationId: row.provider_operation_id,
    interactionNumber: row.interaction_number,
    interactionType: row.interaction_type,
    responseReference: row.response_reference,
    responseCode: row.response_code,
    interactionStatus: row.interaction_status,
    errorCode: row.error_code,
    startedAt: toIsoUtc(row.started_at),
    completedAt: row.completed_at === null ? null : toIsoUtc(row.completed_at)
  };
}

/** Utilise le format RFC 3339 UTC exigé par le schéma (`format: date-time`). */
function toIsoUtc(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

/**
 * Champs du schéma, exposés pour les tests de conformité.
 * Un test vérifie que `buildPaymentInteractionPayload` ne produit AUCUNE clé
 * hors de cette liste (`additionalProperties: false`).
 */
export const PAYMENT_INTERACTION_FIELDS: readonly (keyof PaymentInteractionPayload)[] = Object.freeze([
  'interactionId',
  'providerOperationId',
  'interactionNumber',
  'interactionType',
  'responseReference',
  'responseCode',
  'interactionStatus',
  'errorCode',
  'startedAt',
  'completedAt'
]);

/** Champs requis par le schéma. */
export const PAYMENT_INTERACTION_REQUIRED: readonly (keyof PaymentInteractionPayload)[] = Object.freeze([
  'interactionId',
  'providerOperationId',
  'interactionNumber',
  'interactionType',
  'interactionStatus',
  'startedAt'
]);
