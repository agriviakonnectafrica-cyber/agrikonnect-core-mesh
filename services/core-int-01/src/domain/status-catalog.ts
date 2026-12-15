/**
 * Catalogues de statuts et machine d'états B8 — CORE-INT-01.
 *
 * SOURCES NORMATIVES
 * ──────────────────
 * 1. États d'exécution : `core-mesh-etape-d/migrations/int-01/V001` —
 *    `ck_integration_execution_status` (7 états, bornés par la base).
 * 2. Statuts des entités de définition : **arbitrage propriétaire**
 *    `CORE-LOT8-BLOCKER-ARBITRAGE-001` + `ADDENDUM-001` du 11 déc. 2026 :
 *    `DRAFT / ACTIVE / INACTIVE / ARCHIVED`.
 *
 *    Ces trois tables n'ont AUCUN CHECK en base (Physical Design lignes 81,
 *    114, 153 ; RES-21 « PENDING_APPROVAL »). Le vocabulaire est donc une
 *    décision d'implémentation approuvée, PAS un transfert du cycle des
 *    référentiels gouvernés (`DRAFT/VALIDATED/PUBLISHED/DEPRECATED/RETIRED`
 *    de mdm-01 et evt-01) : l'addendum exclut explicitement cette analogie.
 *
 * Toute valeur hors de ces ensembles est refusée avant d'atteindre la base.
 */

/** États d'exécution — ordre de la machine B8, borné par CHECK en base. */
export const EXECUTION_STATUSES = [
  'QUEUED',
  'RUNNING',
  'SUCCEEDED',
  'PARTIALLY_SUCCEEDED',
  'FAILED',
  'CANCELLED',
  'RETRY_SCHEDULED'
] as const;

export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];

/** États terminaux : plus aucune transition sortante. */
export const TERMINAL_EXECUTION_STATUSES: readonly ExecutionStatus[] = [
  'SUCCEEDED',
  'PARTIALLY_SUCCEEDED',
  'FAILED',
  'CANCELLED'
];

/**
 * Transitions autorisées de la machine B8.
 *
 * QUEUED           → RUNNING | CANCELLED
 * RUNNING          → SUCCEEDED | PARTIALLY_SUCCEEDED | FAILED | RETRY_SCHEDULED
 * RETRY_SCHEDULED  → RUNNING | CANCELLED | FAILED   (épuisement des tentatives)
 *
 * Une transition non listée est refusée (`409 ILLEGAL_TRANSITION`).
 */
export const EXECUTION_TRANSITIONS: Readonly<Record<ExecutionStatus, readonly ExecutionStatus[]>> = Object.freeze({
  QUEUED: Object.freeze(['RUNNING', 'CANCELLED'] as const),
  RUNNING: Object.freeze(['SUCCEEDED', 'PARTIALLY_SUCCEEDED', 'FAILED', 'RETRY_SCHEDULED'] as const),
  RETRY_SCHEDULED: Object.freeze(['RUNNING', 'CANCELLED', 'FAILED'] as const),
  SUCCEEDED: Object.freeze([] as const),
  PARTIALLY_SUCCEEDED: Object.freeze([] as const),
  FAILED: Object.freeze([] as const),
  CANCELLED: Object.freeze([] as const)
});

/** Statuts des entités de définition — arbitrage propriétaire du 11 déc. 2026. */
export const DEFINITION_STATUSES = ['DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED'] as const;

export type DefinitionStatus = (typeof DEFINITION_STATUSES)[number];

/**
 * Transitions autorisées des définitions.
 *
 * DRAFT     → ACTIVE | ARCHIVED
 * ACTIVE    → INACTIVE | ARCHIVED
 * INACTIVE  → ACTIVE | ARCHIVED
 * ARCHIVED  → ∅ (définitif)
 *
 * `ARCHIVED` est terminal : une définition archivée ne peut plus être exécutée.
 */
export const DEFINITION_TRANSITIONS: Readonly<Record<DefinitionStatus, readonly DefinitionStatus[]>> = Object.freeze({
  DRAFT: Object.freeze(['ACTIVE', 'ARCHIVED'] as const),
  ACTIVE: Object.freeze(['INACTIVE', 'ARCHIVED'] as const),
  INACTIVE: Object.freeze(['ACTIVE', 'ARCHIVED'] as const),
  ARCHIVED: Object.freeze([] as const)
});

/** Directions d'intégration — bornées par `ck_integration_definition_direction`. */
export const INTEGRATION_DIRECTIONS = ['INBOUND', 'OUTBOUND', 'BIDIRECTIONAL'] as const;
export type IntegrationDirection = (typeof INTEGRATION_DIRECTIONS)[number];

export function isExecutionStatus(value: string): value is ExecutionStatus {
  return (EXECUTION_STATUSES as readonly string[]).includes(value);
}

export function isDefinitionStatus(value: string): value is DefinitionStatus {
  return (DEFINITION_STATUSES as readonly string[]).includes(value);
}

export function isIntegrationDirection(value: string): value is IntegrationDirection {
  return (INTEGRATION_DIRECTIONS as readonly string[]).includes(value);
}

/** Vrai si l'état d'exécution est terminal (aucune transition sortante). */
export function isTerminalExecutionStatus(value: ExecutionStatus): boolean {
  return TERMINAL_EXECUTION_STATUSES.includes(value);
}

/** Vrai si la transition d'exécution est autorisée par la machine B8. */
export function canTransitionExecution(from: ExecutionStatus, to: ExecutionStatus): boolean {
  return EXECUTION_TRANSITIONS[from].includes(to);
}

/** Vrai si la transition de statut d'une définition est autorisée. */
export function canTransitionDefinition(from: DefinitionStatus, to: DefinitionStatus): boolean {
  return DEFINITION_TRANSITIONS[from].includes(to);
}

/**
 * Statuts depuis lesquels une exécution peut être demandée.
 * `ARCHIVED` et `DRAFT` sont exclues : on n'exécute pas un brouillon ni une
 * définition retirée.
 */
export const EXECUTABLE_DEFINITION_STATUSES: readonly DefinitionStatus[] = ['ACTIVE', 'INACTIVE'];

/**
 * Nombre maximal de tentatives : lu depuis `core.retry.max_attempts` (Vault).
 * Aucune valeur par défaut n'est codée ici — le paramètre est obligatoire.
 */
export function exhaustedAttempts(attemptCount: number, maxAttempts: number): boolean {
  return attemptCount >= maxAttempts;
}
