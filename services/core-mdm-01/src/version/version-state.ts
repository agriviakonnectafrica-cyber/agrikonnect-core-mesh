import { d08Error, DomainError } from '@agrikonnect/core-common';
import { VersionStatus } from '../domain/reference.types';

/**
 * Machine d'états de version — MDM-01-D04 (cycle de vie contrôlé) et MDM-01-D05
 * (validation distincte de publication).
 *
 * Seules les transitions listées sont admises. Toute transition inverse,
 * tout saut d'étape ou toute transition depuis un état terminal est refusé
 * avec un code D08 explicite : la machine d'états ne dépend d'aucune valeur
 * métier configurable, elle est purement structurelle.
 */
export const VERSION_TRANSITIONS: Readonly<Record<VersionStatus, readonly VersionStatus[]>> = Object.freeze({
  DRAFT: ['VALIDATED'],
  VALIDATED: ['PUBLISHED', 'DRAFT'],
  PUBLISHED: ['DEPRECATED'],
  DEPRECATED: ['RETIRED'],
  RETIRED: []
});

/** Un franchissement qui rend le contenu définitif et donc immuable. */
export const IRREVERSIBLE_TARGETS: readonly VersionStatus[] = ['PUBLISHED', 'DEPRECATED', 'RETIRED'];

/** Un état depuis lequel le contenu n'est plus modifiable. */
export const CONTENT_FROZEN_STATUSES: readonly VersionStatus[] = ['PUBLISHED', 'DEPRECATED', 'RETIRED'];

export function isVersionStatus(value: string): value is VersionStatus {
  return (['DRAFT', 'VALIDATED', 'PUBLISHED', 'DEPRECATED', 'RETIRED'] as string[]).includes(value);
}

export function canTransition(from: VersionStatus, to: VersionStatus): boolean {
  return VERSION_TRANSITIONS[from].includes(to);
}

export function assertTransition(from: VersionStatus, to: VersionStatus, expectedCurrentStatus?: VersionStatus | null): void {
  if (expectedCurrentStatus && expectedCurrentStatus !== from) {
    throw d08Error(409, 'VERSION_STATE_CONFLICT', `État courant ${from} différent de l'état attendu ${expectedCurrentStatus}.`);
  }
  if (from === to) {
    throw d08Error(409, 'VERSION_STATE_CONFLICT', `Transition sans effet refusée : la version est déjà ${from}.`);
  }
  if (!canTransition(from, to)) {
    const allowed = VERSION_TRANSITIONS[from];
    const detail = allowed.length === 0 ? 'état terminal : aucune transition sortante' : `transitions autorisées depuis ${from} : ${allowed.join(', ')}`;
    throw d08Error(409, 'INVALID_VERSION_TRANSITION', `Transition ${from} → ${to} interdite (${detail}).`);
  }
}

export function assertContentMutable(status: VersionStatus, action: string): void {
  if (CONTENT_FROZEN_STATUSES.includes(status)) {
    throw d08Error(409, 'VERSION_IMMUTABLE', `Contenu immuable : ${action} impossible sur une version ${status}.`);
  }
}

/** Une validation exige au moins un item : une version vide ne peut pas être validée. */
export function assertValidatable(status: VersionStatus, itemCount: number): void {
  if (status !== 'DRAFT') {
    throw d08Error(409, 'VERSION_STATE_CONFLICT', `Seule une version DRAFT peut être validée (état actuel ${status}).`);
  }
  if (itemCount < 1) {
    throw d08Error(422, 'VERSION_EMPTY', 'Une version sans item ne peut pas être validée.');
  }
}

/**
 * Règle de séparation des tâches — MDM-01-D13 / MDM-01-D05 / RES-14 / D19.
 *
 * La séparation porte sur la PATERNITÉ DU CONTENU et sur la DISTINCTION
 * validation/publication, pas sur l'enchaînement des actions de cycle de vie
 * par un même rôle d'exploitation :
 *
 *  - `VALIDATED` : le validateur ne peut pas être l'auteur d'une modification
 *    du contenu de la version (création ou modification d'item) ;
 *  - `PUBLISHED` : le publicateur ne peut être ni l'auteur du contenu, ni le
 *    validateur qui vient de valider la version (MDM-01-D05) ;
 *  - `DEPRECATED` / `RETIRED` : opérations de cycle de vie réservées au rôle
 *    Publisher par le scope OIDC ; aucune contrainte d'auteur ne s'y ajoute,
 *    le retrait logique d'une version publiée restant une décision de gestion.
 *
 * Le caractère « configurable » de MDM-01-D13 est porté par la matrice
 * externe des rôles : les habilitations sont des scopes OIDC
 * (`core_mdm_01.validate` / `core_mdm_01.publish`) attribués aux clients et
 * aux utilisateurs dans Keycloak, jamais par un jeu de noms codé dans le
 * service. Seul le principe de non-cumul est structurel.
 */
export const SOD_ROLES: Readonly<Record<VersionStatus, 'Editor' | 'Validator' | 'Publisher' | 'None'>> = Object.freeze({
  DRAFT: 'Editor',
  VALIDATED: 'Validator',
  PUBLISHED: 'Publisher',
  DEPRECATED: 'Publisher',
  RETIRED: 'None'
});

/** Étapes soumises à la non-coïncidence d'acteur, et étapes antérieures concernées. */
const SOD_CONSTRAINTS: Readonly<Record<string, readonly VersionStatus[]>> = Object.freeze({
  VALIDATED: ['DRAFT'],
  PUBLISHED: ['DRAFT', 'VALIDATED']
});

export interface SoDTrailEntry {
  /** Étape réellement franchie par l'acteur (DRAFT = contenu, VALIDATED = validation). */
  status: VersionStatus;
  actor: string;
}

export function sodAppliesTo(target: VersionStatus): boolean {
  return Object.prototype.hasOwnProperty.call(SOD_CONSTRAINTS, target);
}

export function assertSeparationOfDuties(target: VersionStatus, actor: string, trail: readonly SoDTrailEntry[]): void {
  const conflicting = SOD_CONSTRAINTS[target];
  if (!conflicting) return;
  const infringement = trail.find((entry) => entry.actor === actor && conflicting.includes(entry.status));
  if (!infringement) return;
  const role = SOD_ROLES[target];
  const previousRole = SOD_ROLES[infringement.status];
  throw d08Error(
    409,
    'SOD_VIOLATION',
    `Séparation des tâches violée : l'acteur ${actor} cumule l'étape ${infringement.status} (rôle ${previousRole}) `
      + `et l'étape ${target} (rôle ${role}) sur la même version.`
  );
}

export function asDomainError(error: unknown): DomainError | null {
  return error instanceof DomainError ? error : null;
}
