/**
 * CORE-PAY-01 — Domaine des opérations de paiement.
 *
 * ORIGINE DES VALEURS — aucune invention :
 *  - `operationStatus` : catalogue arbitré B1, dérivé du catalogue d'événements
 *    approuvé (GATE-E) : chaque `payment.operation.<statut>.v1` définit un statut.
 *  - Transitions : une transition n'est autorisée que si le catalogue
 *    d'événements la rend exprimable. Aucune transition inventée.
 *  - Précision monétaire : `NUMERIC(19,4)` du DDL figé (Étape D) ; RES-17
 *    reste OUVERTE — la précision métier n'est pas certifiée ici.
 *  - `operationType` : texte libre validé au runtime ; PAY-01-D05 reste OUVERT.
 */

/** Statuts — catalogue B1 ARBITRÉ, dérivé de CORE-EVENT-CATALOG-001. */
export const PAYMENT_OPERATION_STATUSES = [
  'REQUESTED',
  'SUCCEEDED',
  'FAILED',
  'UNKNOWN',
  'RECONCILED'
] as const;

export type PaymentOperationStatus = (typeof PAYMENT_OPERATION_STATUSES)[number];

/**
 * Machine d'états.
 *
 * Chaque arête correspond à un événement réel du catalogue :
 *   REQUESTED  → SUCCEEDED   : payment.operation.succeeded.v1
 *   REQUESTED  → FAILED      : payment.operation.failed.v1
 *   REQUESTED  → UNKNOWN     : payment.operation.unknown.v1
 *   UNKNOWN    → RECONCILED  : payment.operation.reconciled.v1
 *   UNKNOWN    → SUCCEEDED   : payment.operation.succeeded.v1 (rattrapage)
 *   UNKNOWN    → FAILED      : payment.operation.failed.v1    (rattrapage)
 *   SUCCEEDED  → RECONCILED  : payment.operation.reconciled.v1
 *   FAILED     → RECONCILED  : payment.operation.reconciled.v1
 *
 * REQUESTED n'est pas une cible : une opération naît REQUESTED et n'y revient
 * jamais. SUCCEEDED/FAILED sont terminaux sauf rapprochement.
 */
const TRANSITIONS: Readonly<Record<PaymentOperationStatus, readonly PaymentOperationStatus[]>> = Object.freeze({
  REQUESTED: Object.freeze(['SUCCEEDED', 'FAILED', 'UNKNOWN'] as const),
  UNKNOWN: Object.freeze(['SUCCEEDED', 'FAILED', 'RECONCILED'] as const),
  SUCCEEDED: Object.freeze(['RECONCILED'] as const),
  FAILED: Object.freeze(['RECONCILED'] as const),
  RECONCILED: Object.freeze([] as const)
});

/** Statuts terminaux (aucune sortie sans rapprochement). */
export const TERMINAL_STATUSES: readonly PaymentOperationStatus[] = Object.freeze(['SUCCEEDED', 'FAILED', 'RECONCILED']);

export function isPaymentOperationStatus(value: unknown): value is PaymentOperationStatus {
  return typeof value === 'string' && (PAYMENT_OPERATION_STATUSES as readonly string[]).includes(value);
}

/** Vrai si la transition `from → to` est exprimable par un événement du catalogue. */
export function isAllowedTransition(from: PaymentOperationStatus, to: PaymentOperationStatus): boolean {
  const allowed = TRANSITIONS[from];
  return allowed !== undefined && allowed.includes(to);
}

/** Transitions sortantes d'un statut (lecture seule, pour tests et diagnostics). */
export function allowedTransitions(from: PaymentOperationStatus): readonly PaymentOperationStatus[] {
  return TRANSITIONS[from] ?? [];
}

/**
 * Statut initial d'une opération. `payment.operation.requested.v1` est le seul
 * événement de création du catalogue : REQUESTED est donc le point d'entrée.
 */
export const INITIAL_STATUS: PaymentOperationStatus = 'REQUESTED';

/** Événement du catalogue associé à un statut d'arrivée. */
export function catalogEventForStatus(status: PaymentOperationStatus): string | null {
  switch (status) {
    case 'REQUESTED':
      return 'payment.operation.requested.v1';
    case 'SUCCEEDED':
      return 'payment.operation.succeeded.v1';
    case 'FAILED':
      return 'payment.operation.failed.v1';
    case 'UNKNOWN':
      return 'payment.operation.unknown.v1';
    case 'RECONCILED':
      return 'payment.operation.reconciled.v1';
    default:
      return null;
  }
}
