import { MAPPING_STATUSES, MappingStatus } from '../domain/mapping.types';

/**
 * Machine d'états PURE des correspondances (MDM-02-D03…D09) — aucune I/O.
 *
 * Principes approuvés :
 *  - D07/D08 : la validation est explicite ; la réactivation exige une NOUVELLE
 *    vérification (nouvelle validation) — elle ne peut donc pas être une simple
 *    transition de statut : le service impose l'ajout d'une validation préalable.
 *  - D09 : un conflit place la correspondance en revue ; aucune résolution
 *    automatique. Seul un appel `resolution` explicite avec scope résolveur
 *    franchit l'état CONFLICT.
 *  - D15 : `MERGED` est terminal, jamais produit implicitement.
 *
 * Les transitions sont exposées pour l'OpenAPI/UI et testées unitairement ; la
 * décision réelle est prise par `MappingLifecycle` qui vérifie acteur, SoD et
 * données de preuve.
 */
export const MAPPING_TRANSITIONS: Readonly<Record<MappingStatus, readonly MappingStatus[]>> = Object.freeze({
  PENDING_VALIDATION: ['ACTIVE', 'REJECTED', 'CONFLICT'],
  ACTIVE: ['SUSPENDED', 'REVOKED', 'MERGED', 'CONFLICT'],
  SUSPENDED: ['ACTIVE', 'REVOKED', 'CONFLICT'],
  CONFLICT: ['ACTIVE', 'SUSPENDED', 'REJECTED'],
  REJECTED: [],
  REVOKED: [],
  MERGED: []
});

export const TERMINAL_STATUSES: readonly MappingStatus[] = Object.freeze(['REJECTED', 'REVOKED', 'MERGED']);

/** Statuts « actifs » au sens de l'unicité D05 : une seule correspondance active par (namespace, source). */
export const UNIQUE_ACTIVE_STATUSES: readonly MappingStatus[] = Object.freeze(['ACTIVE', 'PENDING_VALIDATION']);

export function isTerminal(status: MappingStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export function canTransition(from: MappingStatus, to: MappingStatus): boolean {
  return MAPPING_TRANSITIONS[from].includes(to);
}

export interface TransitionRequest {
  from: MappingStatus;
  to: MappingStatus;
  /** Justification obligatoire pour toute résolution (D10) et les franchissements sensibles. */
  justification?: string | null;
  /** Une réactivation doit être adossée à une validation postérieure à la suspension. */
  hasRevalidationSinceSuspension?: boolean;
  /** Le contenu (source ET cible) change-t-il au cours de cette transition ? */
  changesContent?: boolean;
}

export class TransitionError extends Error {
  constructor(readonly reason: 'ILLEGAL' | 'JUSTIFICATION_REQUIRED' | 'REVALIDATION_REQUIRED' | 'CONTENT_IMMUTABLE', message: string) {
    super(message);
    this.name = 'TransitionError';
  }
}

/**
 * Vérifie une transition de statut SANS effet de bord.
 * Toute règle D0x est appliquée ici, de façon déterministe et testable.
 */
export function assertTransition(request: TransitionRequest): MappingStatus {
  const { from, to } = request;
  if (isTerminal(from)) {
    throw new TransitionError('ILLEGAL', `Correspondance ${from} : aucune transition sortante n'est autorisée.`);
  }
  if (!canTransition(from, to)) {
    throw new TransitionError('ILLEGAL', `Transition ${from} → ${to} interdite par la machine d'états.`);
  }
  // D15/D05 : les valeurs source et cible ne sont jamais réécrites par une
  // transition de cycle de vie. Une correction passe par une nouvelle
  // correspondance ou une résolution explicite (trace append-only).
  if (request.changesContent) {
    throw new TransitionError('CONTENT_IMMUTABLE', 'Les identifiants source/cible sont immuables ; toute correction crée une nouvelle trace.');
  }
  // D10 : toute résolution de conflit est justifiée.
  if (from === 'CONFLICT' && (!request.justification || request.justification.trim().length === 0)) {
    throw new TransitionError('JUSTIFICATION_REQUIRED', 'Une résolution de conflit exige une justification documentée (MDM-02-D10).');
  }
  // D08 : réactivation après nouvelle vérification et validation.
  if (from === 'SUSPENDED' && to === 'ACTIVE' && !request.hasRevalidationSinceSuspension) {
    throw new TransitionError('REVALIDATION_REQUIRED', 'Réactivation refusée : nouvelle vérification et validation requises (MDM-02-D08).');
  }
  return to;
}

/** Décision de résolution (MappingResolutionAction) → statut cible. */
export function statusForResolution(resolution: 'CONFIRMED' | 'REJECTED' | 'CONFLICT_RESOLVED', current: MappingStatus): MappingStatus {
  if (resolution === 'REJECTED') return 'REJECTED';
  if (resolution === 'CONFIRMED') return current === 'CONFLICT' ? 'ACTIVE' : 'ACTIVE';
  // CONFLICT_RESOLVED : l'état cible est fixé par la route appelante (ACTIVE|SUSPENDED|REJECTED),
  // jamais automatiquement ACTIVE par défaut.
  return current === 'CONFLICT' ? 'ACTIVE' : current;
}

/**
 * Décision INITIALE de statut (MDM-02-D03/D04/D05/D09) — fonction pure.
 *
 *  - une autre correspondance ACTIVE/PENDING_VALIDATION partage déjà la source
 *    → CONFLICT (`SOURCE_ALREADY_MAPPED`) : plusieurs cibles pour une source
 *    interdites par défaut (D04) ;
 *  - une autre correspondance partage déjà la cible et la politique du
 *    namespace ne l'autorise pas → CONFLICT (`TARGET_SHARED_WITHOUT_POLICY`) ;
 *  - sinon → PENDING_VALIDATION (jamais ACTIVE d'emblée : D07 exige une
 *    validation explicite par un acteur distinct du créateur).
 */
export function decideInitialStatus(input: {
  competingSameSource: number;
  competingSameTarget: number;
  allowsSharedTarget: boolean;
}): { status: MappingStatus; conflictReason: 'SOURCE_ALREADY_MAPPED' | 'TARGET_SHARED_WITHOUT_POLICY' | null } {
  if (input.competingSameSource > 0) return { status: 'CONFLICT', conflictReason: 'SOURCE_ALREADY_MAPPED' };
  if (input.competingSameTarget > 0 && !input.allowsSharedTarget) {
    return { status: 'CONFLICT', conflictReason: 'TARGET_SHARED_WITHOUT_POLICY' };
  }
  return { status: 'PENDING_VALIDATION', conflictReason: null };
}

/** Un état permet-il d'être résolu par validation (hors CONFLICT) ? */
export function canBeValidated(status: MappingStatus): boolean {
  return status === 'PENDING_VALIDATION' || status === 'SUSPENDED';
}

/** SoD paternité (D07) : le validateur/résolveur doit différer du créateur. */
export function violatesSegregationOfDuties(createdBy: string, actingSubject: string): boolean {
  return createdBy === actingSubject;
}
