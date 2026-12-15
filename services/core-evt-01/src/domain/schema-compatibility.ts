import { d08Error } from '@agrikonnect/core-common';
import { CompatibilityMode } from './event.types';

/**
 * Moteur de compatibilité JSON Schema 2020-12 (RES-15 / D03/D04).
 *
 * Le registre ne publie une version mineure/patch que si la comparaison
 * structurelle avec la dernière version publiée est compatible dans le mode
 * retenu. Le moteur est un comparateur d'ARBRES partiel mais conservateur :
 * lorsque la relation n'est pas démontrable, la publication est REFUSÉE
 * (fail-closed), jamais autorisée par défaut.
 *
 * Définitions opérationnelles :
 *   - BACKWARD : tout document valide contre l'ANCIEN schéma reste valide le
 *     nouveau (le producteur n'a rien à changer → le consommateur tolère le
 *     nouveau). C'est le défaut RES-15.
 *   - FORWARD : tout document valide contre le NOUVEAU schéma l'était déjà
 *     avec l'ancien.
 *   - FULL : les deux à la fois (équivalence de jeu de documents).
 *   - NONE : aucune garantie exigée (la comparaison n'est pas exécutée).
 *
 * Règles de rupture (breaking) BACKWARD, exactement celles du périmètre Lot 4 :
 *   - nouveau `required` absent de l'ancien ;
 *   - suppression/restriction d'une propriété existante ;
 *   - type changé, `enum` réduit, `const` modifié, `format` changé ;
 *   - `pattern` modifié (indécidable sans moteur de regexes → refus) ;
 *   - `additionalProperties` devenu `false` alors qu'il ne l'était pas ;
 *   - `minimum`/`maximum`/`minLength`/`maxLength` resserrés ;
 *   - un `$ref` ajouté/modifié ou `oneOf`/`anyOf`/`allOf` modifié.
 */

export interface CompatibilityIssue {
  pointer: string;
  code: string;
  message: string;
}

export interface CompatibilityReport {
  mode: CompatibilityMode;
  compatible: boolean;
  issues: CompatibilityIssue[];
  /** Nombre de nœuds comparés (profondeur × propriétés) — preuve d'exécution réelle. */
  comparedNodes: number;
}

export interface CompatibilityInput {
  mode: CompatibilityMode;
  previous: Record<string, unknown>;
  next: Record<string, unknown>;
  /** `true` si la version est la première du type : aucune comparaison n'est possible. */
  firstVersion: boolean;
  /** `true` si le type de changement est une montée MAJOR (interdite dans ce service). */
  majorChange: boolean;
}

type JsonObject = Record<string, unknown>;

const RESERVED_OK = new Set(['$schema', '$id', '$comment', 'title', 'description', 'examples', 'default', 'deprecated', 'readOnly', 'writeOnly']);

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function typeOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.map(String).sort();
  return typeof value === 'string' ? [value] : [];
}

function escapePointer(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** Union d'`enum` : renvoie null si le schéma n'en porte pas. */
function enumOf(schema: JsonObject): unknown[] | null {
  return Array.isArray(schema['enum']) ? schema['enum'] : null;
}

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Vérifie qu'un sous-schéma est au moins aussi permissif après qu'avant
 * (sens BACKWARD : les instances de `before` doivent toutes valider `after`).
 */
function checkNarrowing(before: JsonObject, after: JsonObject, pointer: string, issues: CompatibilityIssue[], direction: 'BACKWARD' | 'FORWARD'): number {
  let compared = 1;
  const push = (code: string, message: string): void => {
    issues.push({ pointer: pointer || '/', code, message });
  };

  // `$ref` : toute modification est considérée comme une rupture (fail-closed).
  if ('$ref' in before || '$ref' in after) {
    if (!sameValue(before['$ref'], after['$ref'])) push('REF_CHANGED', '$ref ajouté, retiré ou modifié.');
    return compared;
  }

  // `type`
  const beforeTypes = typeOf(before['type']);
  const afterTypes = typeOf(after['type']);
  if (beforeTypes.length > 0) {
    if (afterTypes.length === 0) {
      push('TYPE_REMOVED', `type ${beforeTypes.join('|')} supprimé (devient universel).`);
    } else if (!afterTypes.every((t) => beforeTypes.includes(t))) {
      const removed = afterTypes.filter((t) => !beforeTypes.includes(t));
      // Un type AJOUTÉ élargit ; un type RETIRÉ (dans before mais pas after) restreint.
      const restricted = beforeTypes.filter((t) => !afterTypes.includes(t));
      if (restricted.length > 0) push('TYPE_RESTRICTED', `type(s) ${restricted.join('|')} retirés ; ajout de ${removed.join('|') || 'aucun'}.`);
    }
  } else if (afterTypes.length > 0) {
    push('TYPE_ADDED', `contrainte type ${afterTypes.join('|')} ajoutée sur un schéma non typé.`);
  }

  // `enum`
  const beforeEnum = enumOf(before);
  const afterEnum = enumOf(after);
  if (beforeEnum && afterEnum) {
    const missing = beforeEnum.filter((item) => !afterEnum.some((candidate) => sameValue(candidate, item)));
    if (missing.length > 0) push('ENUM_VALUE_REMOVED', `valeur(s) d'enum retirées : ${JSON.stringify(missing)}.`);
  } else if (!beforeEnum && afterEnum) {
    push('ENUM_ADDED', 'enum ajouté là où il n’y en avait pas (restriction du domaine autorisé).');
  }

  // `const`
  if ('const' in before || 'const' in after) {
    if (!sameValue(before['const'], after['const'])) push('CONST_CHANGED', 'const ajouté ou modifié.');
  }

  // `format`
  if ((before['format'] ?? null) !== (after['format'] ?? null)) {
    push('FORMAT_CHANGED', `format ${String(before['format'])} → ${String(after['format'])}.`);
  }

  // `pattern`
  if ((before['pattern'] ?? null) !== (after['pattern'] ?? null)) {
    push('PATTERN_CHANGED', 'pattern ajouté ou modifié (vérification d’inclusion indécidable).');
  }

  // Bornes numériques : resserrement = rupture.
  for (const [key, worse] of [['minimum', 'up'], ['exclusiveMinimum', 'up'], ['maximum', 'down'], ['exclusiveMaximum', 'down']] as const) {
    const beforeBound = before[key];
    const afterBound = after[key];
    if (typeof afterBound === 'number' && typeof beforeBound !== 'number') {
      push('BOUND_ADDED', `${key} ajoutée (${String(afterBound)}).`);
    } else if (typeof beforeBound === 'number' && typeof afterBound === 'number' && beforeBound !== afterBound) {
      const tightened = worse === 'up' ? afterBound > beforeBound : afterBound < beforeBound;
      if (tightened) push('BOUND_TIGHTENED', `${key} resserrée ${String(beforeBound)} → ${String(afterBound)}.`);
    }
  }
  for (const key of ['minLength', 'minItems', 'minProperties'] as const) {
    const beforeBound = before[key];
    const afterBound = after[key];
    if (typeof afterBound === 'number' && (typeof beforeBound !== 'number' || afterBound > (beforeBound as number))) {
      push('BOUND_TIGHTENED', `${key} resserrée.`);
    }
  }
  for (const key of ['maxLength', 'maxItems', 'maxProperties'] as const) {
    const beforeBound = before[key];
    const afterBound = after[key];
    if (typeof afterBound === 'number' && (typeof beforeBound !== 'number' || afterBound < (beforeBound as number))) {
      push('BOUND_TIGHTENED', `${key} resserrée.`);
    }
  }

  // `additionalProperties`
  if (sameValue(before['additionalProperties'], true) || before['additionalProperties'] === undefined) {
    if (after['additionalProperties'] === false || isObject(after['additionalProperties'])) {
      push('ADDITIONAL_PROPERTIES_RESTRICTED', 'additionalProperties restreint alors qu’il était libre.');
    }
  } else if (isObject(before['additionalProperties']) && isObject(after['additionalProperties'])) {
    compared += checkNarrowing(before['additionalProperties'], after['additionalProperties'],
      `${pointer}/additionalProperties`, issues, direction);
  }

  // `required`
  const beforeRequired = Array.isArray(before['required']) ? before['required'].map(String) : [];
  const afterRequired = Array.isArray(after['required']) ? after['required'].map(String) : [];
  const addedRequired = afterRequired.filter((key) => !beforeRequired.includes(key));
  const removedRequired = beforeRequired.filter((key) => !afterRequired.includes(key));
  if (direction === 'BACKWARD' && addedRequired.length > 0) {
    push('REQUIRED_ADDED', `propriété(s) devenue(s) obligatoire(s) : ${addedRequired.join(', ')}.`);
  }
  if (direction === 'FORWARD' && removedRequired.length > 0) {
    push('REQUIRED_REMOVED', `propriété(s) obligatoire(s) supprimée(s) : ${removedRequired.join(', ')}.`);
  }

  // Composition
  for (const keyword of ['oneOf', 'anyOf', 'allOf', 'not', 'if', 'then', 'else', 'dependentRequired', 'dependentSchemas', 'unevaluatedProperties', 'propertyNames'] as const) {
    if (!sameValue(before[keyword], after[keyword])) {
      push('COMPOSITION_CHANGED', `mot-clé ${keyword} ajouté, retiré ou modifié.`);
    }
  }

  // `properties`
  const beforeProps = isObject(before['properties']) ? before['properties'] : {};
  const afterProps = isObject(after['properties']) ? after['properties'] : {};
  for (const [name, beforeProp] of Object.entries(beforeProps)) {
    const childPointer = `${pointer}/properties/${escapePointer(name)}`;
    const afterProp = afterProps[name];
    if (afterProp === undefined) {
      // Une propriété déclarée qui DISPARAÎT : tout document qui la porte devient
      // invalide si le schéma cible ferme `additionalProperties`. C'est la règle
      // décisive, indépendamment du caractère obligatoire ou optionnel.
      const closesObject = after['additionalProperties'] === false || isObject(after['additionalProperties']);
      if (direction === 'BACKWARD' && closesObject) {
        issues.push({
          pointer: childPointer,
          code: 'PROPERTY_REMOVED',
          message: `propriété « ${name} » supprimée alors que additionalProperties ferme l’objet.`
        });
      }

      continue;
    }
    if (isObject(beforeProp) && isObject(afterProp)) {
      compared += checkNarrowing(beforeProp, afterProp, childPointer, issues, direction);
    }
  }
  // Propriété présente seulement dans `after`.
  //
  // Sens BACKWARD (before = ancien schéma, after = nouveau) : c'est un AJOUT,
  // compatible sauf s'il devient obligatoire (traité par `required`).
  //
  // Sens FORWARD (before = nouveau schéma, after = ancien) : la propriété est
  // TYPÉE par l'ancien contrat mais n'est plus déclarée par le nouveau. Si
  // l'objet n'est pas fermé, un document du nouveau schéma peut y placer
  // n'importe quelle valeur que l'ancien interdisait → rupture FORWARD.
  for (const name of Object.keys(afterProps)) {
    if (!(name in beforeProps)) {
      compared += 1;
      if (direction === 'FORWARD' && after['additionalProperties'] !== false) {
        issues.push({
          pointer: `${pointer}/properties/${escapePointer(name)}`,
          code: 'PROPERTY_REMOVED',
          message: `propriété « ${name} » n'est plus déclarée : la clé devient libre et échappe au typage de l'ancien contrat.`
        });
      }
    }
  }

  // Mots-clés de validation portant du contenu structurant, non couverts plus haut.
  for (const [key, value] of Object.entries(after)) {
    if (RESERVED_OK.has(key)) continue;
    if (['type', 'enum', 'const', 'format', 'pattern', 'minimum', 'maximum', 'exclusiveMinimum',
      'exclusiveMaximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties',
      'maxProperties', 'additionalProperties', 'required', 'properties', '$ref'].includes(key)) continue;
    if (!(key in before) && !isObject(value)) {
      push('KEYWORD_ADDED', `mot-clé de validation « ${key} » ajouté.`);
    }
  }

  return compared;
}

/** Évalue la compatibilité d'une nouvelle version contre la précédente publiée. */
export function evaluateCompatibility(input: CompatibilityInput): CompatibilityReport {
  if (input.majorChange) {
    return {
      mode: input.mode,
      compatible: false,
      comparedNodes: 0,
      issues: [{
        pointer: '/',
        code: 'MAJOR_CHANGE_FORBIDDEN',
        message: 'Une montée MAJOR crée un nouveau type d’événement (vN+1) ; elle ne peut pas être publiée sur une définition existante.'
      }]
    };
  }
  if (input.firstVersion || input.mode === 'NONE') {
    return { mode: input.mode, compatible: true, comparedNodes: 0, issues: [] };
  }

  const issues: CompatibilityIssue[] = [];
  let compared = 0;
  if (input.mode === 'BACKWARD' || input.mode === 'FULL') {
    compared += checkNarrowing(input.previous, input.next, '', issues, 'BACKWARD');
  }
  if (input.mode === 'FORWARD' || input.mode === 'FULL') {
    compared += checkNarrowing(input.next, input.previous, '', issues, 'FORWARD');
  }
  return { mode: input.mode, compatible: issues.length === 0, issues, comparedNodes: compared };
}

/** Lève une erreur D08 `422 SCHEMA_INCOMPATIBLE` en portant les anomalies. */
export function assertCompatible(report: CompatibilityReport): void {
  if (report.compatible) return;
  const details = report.issues.slice(0, 8).map((issue) => `${issue.pointer} ${issue.code}: ${issue.message}`).join(' | ');
  throw d08Error(422, 'SCHEMA_INCOMPATIBLE',
    `Version incompatible en mode ${report.mode} : ${details}`, true);
}
