import { d08Error } from '@agrikonnect/core-common';
import { EventStatus, EVENT_TRANSITIONS, IMMUTABLE_STATUSES } from '../domain/event.types';

/**
 * Cycle de vie des versions de schéma (D05..D08).
 *
 *   DRAFT --(validator)--> VALIDATED --(publisher)--> PUBLISHED
 *   PUBLISHED --(publisher)--> DEPRECATED --(publisher)--> RETIRED
 *
 * Deux invariants non négociables :
 *   1. le CONTENU est gelé dès `PUBLISHED` (le trigger Étape D le refuse au
 *      niveau moteur ; le service refuse les PATCH de contenu en amont) ;
 *   2. la SÉPARATION DES TÂCHES porte sur la paternité : l'auteur du contenu ne
 *      peut pas le valider ; le validateur ne peut pas le publier ; le
 *      publicateur doit être distinct du créateur ET du validateur.
 */

export class LifecycleError extends Error {
  constructor(readonly reason: 'ILLEGAL_TRANSITION' | 'SOD_VIOLATION' | 'IMMUTABLE_CONTENT' | 'TERMINAL', message: string) {
    super(message);
    this.name = 'LifecycleError';
  }
}

/** Transitions autorisées par la machine d'états. */
export function assertTransition(from: EventStatus, to: EventStatus): void {
  if (from === to) throw new LifecycleError('ILLEGAL_TRANSITION', `La version est déjà ${from}.`);
  if (EVENT_TRANSITIONS[from].length === 0) {
    throw new LifecycleError('TERMINAL', `Le statut ${from} est terminal : aucune transition possible.`);
  }
  if (!EVENT_TRANSITIONS[from].includes(to)) {
    throw new LifecycleError('ILLEGAL_TRANSITION',
      `Transition ${from} → ${to} interdite (autorisées : ${EVENT_TRANSITIONS[from].join(', ')}).`);
  }
}

/** Un contenu publié (ou au-delà) ne peut plus être modifié (D07). */
export function assertContentMutable(status: EventStatus): void {
  if (IMMUTABLE_STATUSES.includes(status)) {
    throw new LifecycleError('IMMUTABLE_CONTENT',
      `Le contenu d'une version ${status} est immuable : créez une nouvelle version mineure.`);
  }
}

export interface SodActors {
  createdBy: string | null;
  validatedBy: string | null;
  publishedBy: string | null;
}

/**
 * Séparation des tâches sur la paternité du contenu (D06/D07).
 *
 *   - la validation exige un acteur différent du créateur ;
 *   - la publication exige un acteur différent du créateur ET du validateur.
 *
 * Les contrôles sont STRICTS sur la référence d'identité (`sub` Keycloak) ; un
 * acteur inconnu (null) est refusé : on ne publie pas « au nom de personne ».
 */
export function violatesSegregationOfDuties(action: 'VALIDATE' | 'PUBLISH', actor: string, actors: SodActors): boolean {
  const same = (left: string | null, right: string): boolean => left !== null && left.toLowerCase() === right.toLowerCase();
  if (!actor) return true;
  if (action === 'VALIDATE') return same(actors.createdBy, actor);
  return same(actors.createdBy, actor) || same(actors.validatedBy, actor);
}

export function assertSegregationOfDuties(action: 'VALIDATE' | 'PUBLISH', actor: string, actors: SodActors): void {
  if (violatesSegregationOfDuties(action, actor, actors)) {
    throw new LifecycleError('SOD_VIOLATION',
      action === 'VALIDATE'
        ? 'Séparation des tâches : le validateur ne peut pas être l’auteur du schéma (D06).'
        : 'Séparation des tâches : le publicateur doit différer de l’auteur ET du validateur (D07).');
  }
}

/** Traduit une erreur de cycle de vie en erreur D08 (409 conflit d'état / 422 contenu). */
export function lifecycleToD08(error: unknown): Error {
  if (error instanceof LifecycleError) {
    switch (error.reason) {
      case 'ILLEGAL_TRANSITION':
      case 'TERMINAL':
        return d08Error(409, `SCHEMA_${error.reason}`, error.message);
      case 'SOD_VIOLATION':
        return d08Error(403, 'SOD_VIOLATION', error.message);
      case 'IMMUTABLE_CONTENT':
        return d08Error(409, 'SCHEMA_IMMUTABLE', error.message);
    }
  }
  return error as Error;
}
