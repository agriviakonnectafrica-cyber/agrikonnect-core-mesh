import { AttemptStatus, DeliveryStatus } from './relay.types';

/**
 * Machine d'états du job de relais — dérivée **exclusivement** des CHECK du
 * schéma figé Étape D et de l'OpenAPI `core-evt-02` v1.0.
 *
 * Transitions autorisées :
 *
 *   PENDING ──claim──▶ PROCESSING ──delivered──▶ DELIVERED   (terminal)
 *      │                   ├──failed(retryable)──▶ RETRY_SCHEDULED ──claim──▶ PROCESSING
 *      │                   ├──failed(terminal)───▶ DEAD_LETTER  (terminal)
 *      │                   └──cancelled──────────▶ CANCELLED    (terminal)
 *      └──cancelled──────────────────────────────▶ CANCELLED    (terminal)
 *   RETRY_SCHEDULED ──cancel──────────▶ CANCELLED (terminal)
 *
 * Toute autre transition est refusée par `assertTransition` : le service ne
 * peut produire ni `FAILED`, ni `QUARANTINED`, ni un retour vers `PENDING`
 * (aucun de ces états n'existe dans le DDL).
 *
 * `DELIVERED`, `DEAD_LETTER` et `CANCELLED` sont terminaux : plus aucune
 * tentative, aucun bail, aucun rejeu automatique. Un rejeu manuel sur un job
 * `DEAD_LETTER` crée de **nouvelles** tentatives (compteur poursuivi) et ne
 * réécrit jamais `delivered_at` (le trigger V001 l'interdit après publication).
 */

export const TERMINAL_DELIVERY_STATUSES: readonly DeliveryStatus[] = ['DELIVERED', 'DEAD_LETTER', 'CANCELLED'];

const TRANSITIONS: Readonly<Record<DeliveryStatus, readonly DeliveryStatus[]>> = Object.freeze({
  PENDING: ['PROCESSING', 'CANCELLED'],
  PROCESSING: ['DELIVERED', 'RETRY_SCHEDULED', 'DEAD_LETTER', 'CANCELLED'],
  RETRY_SCHEDULED: ['PROCESSING', 'CANCELLED'],
  DELIVERED: [],
  DEAD_LETTER: [],
  CANCELLED: []
});

export class IllegalTransitionError extends Error {
  constructor(readonly from: DeliveryStatus, readonly to: DeliveryStatus, readonly jobId: string) {
    super(`Transition de relais interdite : ${from} → ${to} (job ${jobId}).`);
    this.name = 'IllegalTransitionError';
  }
}

export function isTerminal(status: DeliveryStatus): boolean {
  return TERMINAL_DELIVERY_STATUSES.includes(status);
}

export function canTransition(from: DeliveryStatus, to: DeliveryStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: DeliveryStatus, to: DeliveryStatus, jobId: string): void {
  if (!canTransition(from, to)) throw new IllegalTransitionError(from, to, jobId);
}

/** Un rejeu manuel n'est admissible que sur un job non terminal ou en échec définitif. */
export function isReplayable(status: DeliveryStatus): boolean {
  return status === 'DEAD_LETTER';
}

/** Une annulation n'est admissible que si le job n'a pas atteint un état terminal. */
export function isCancellable(status: DeliveryStatus): boolean {
  return status === 'PENDING' || status === 'PROCESSING' || status === 'RETRY_SCHEDULED';
}

/**
 * Statut de tentative correspondant à une issue de relais. Une issue
 * `DELIVERED` termine le job ; une issue `RETRY_SCHEDULED` le replanifie ; une
 * issue `DEAD_LETTER` l'arrête définitivement (bascule DLQ durable).
 */
export function attemptStatusForOutcome(outcome: 'DELIVERED' | 'RETRY_SCHEDULED' | 'DEAD_LETTER' | 'CANCELLED'): AttemptStatus {
  return outcome;
}
