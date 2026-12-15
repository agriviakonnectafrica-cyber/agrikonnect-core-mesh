import { d08Error } from '@agrikonnect/core-common';

/**
 * Nommage canonique et versionnement de schéma — arbitrages RES-15 / D01..D04.
 *
 * Trois contrôles indépendants, tous testés unitairement :
 *   1. `eventCode` : `domain.entity.action.v1` — trois segments `[a-z][a-z0-9_]*`
 *      puis un suffixe majeur `v<N>` (le type déclaré dans le catalogue Phase 4) ;
 *   2. `version`   : SemVer strict `MAJOR.MINOR.PATCH`, sans préfixe `v` ni
 *      métadonnée de build ;
 *   3. cohérence  : le MAJOR de la version doit égaler le suffixe du code —
 *      `event.definition.created.v2` ne peut pas publier `1.x.y`.
 */

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
}

export const EVENT_CODE_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){2}\.v([1-9][0-9]*)$/;
export const SEMVER_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

/** `domain.entity.action.vN` → les trois segments et le majeur déclaré. */
export function parseEventCode(code: string): { segments: [string, string, string]; major: number } {
  if (typeof code !== 'string' || code.length > 200) {
    throw d08Error(422, 'EVENT_CODE_INVALID', 'eventCode doit être une chaîne de moins de 200 caractères.');
  }
  const match = EVENT_CODE_PATTERN.exec(code);
  if (!match) {
    throw d08Error(422, 'EVENT_CODE_INVALID',
      `eventCode « ${code} » ne respecte pas le format canonique domain.entity.action.vN (RES-15).`);
  }
  const segments = code.split('.');
  const version = segments.pop()!;          // « v1 »
  return {
    segments: [segments[0]!, segments[1]!, segments[2]!],
    major: Number(version.slice(1))
  };
}

/** Valide le SemVer strict et restitue ses composantes. */
export function parseSemVer(version: string): SemVer {
  if (typeof version !== 'string') {
    throw d08Error(422, 'SCHEMA_VERSION_INVALID', 'version doit être une chaîne SemVer MAJOR.MINOR.PATCH.');
  }
  const match = SEMVER_PATTERN.exec(version);
  if (!match) {
    throw d08Error(422, 'SCHEMA_VERSION_INVALID',
      `version « ${version} » ne respecte pas SemVer strict MAJOR.MINOR.PATCH (RES-15).`);
  }
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return { major, minor, patch };
}

/**
 * Contrôle de cohérence code ↔ version (D02) : le MAJOR publié doit correspondre
 * au suffixe majeur du `eventCode`. Une montée de MAJOR exige donc un nouveau
 * `event_definition` (nouveau type d'événement), jamais une réécriture.
 */
export function assertCodeVersionCoherence(eventCode: string, version: string): SemVer {
  const { major: declaredMajor } = parseEventCode(eventCode);
  const semver = parseSemVer(version);
  if (semver.major !== declaredMajor) {
    throw d08Error(422, 'SCHEMA_VERSION_MAJOR_MISMATCH',
      `La version ${version} (MAJOR ${semver.major}) ne correspond pas au suffixe majeur du code ${eventCode} (v${declaredMajor}).`);
  }
  return semver;
}

/** Compare deux SemVer : négatif si a < b, 0 si égaux, positif si a > b. */
export function compareSemVer(a: string, b: string): number {
  const left = parseSemVer(a);
  const right = parseSemVer(b);
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (left[key] !== right[key]) return left[key] - right[key];
  }
  return 0;
}

/**
 * Relation version → type de changement (D03) :
 *   patch → correctif compatible ; mineure → ajout compatible (BACKWARD par défaut) ;
 *   majeure → rupture, réservée à un nouveau type d'événement (vN+1).
 */
export function classifyVersionChange(previous: string, next: string): 'PATCH' | 'MINOR' | 'MAJOR' {
  const before = parseSemVer(previous);
  const after = parseSemVer(next);
  if (after.major !== before.major) return 'MAJOR';
  if (after.minor !== before.minor) return 'MINOR';
  return 'PATCH';
}
