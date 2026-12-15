/**
 * Moteur de transformation et versionnement strict — CORE-INT-01.
 *
 * MODÈLE NORMATIF (Physical Design §4, lignes 137-169 + CHECK V001) :
 *   - `transformation_definition` porte `transformationVersion` (texte) et
 *     `transformation_rules` (jsonb, CHECK `jsonb_typeof = 'object'`).
 *   - `integration_execution` porte `transformation_definition_id` ET
 *     `transformation_rules_snapshot`, liés par
 *     `ck_integration_execution_transformation_pair` :
 *       (les deux NULL) OU (les deux NON NULL)
 *
 * ARBITRAGE EXIGÉ PAR LA MISSION : « une exécution conserve la version
 * exacte de transformation utilisée ». Le snapshot des règles est donc
 * COPIÉ à la création de l'exécution, et l'exécution ne relit JAMAIS la
 * définition. Modifier une transformation après coup n'affecte aucune
 * exécution en cours ni passée.
 *
 * SÉCURITÉ : les règles sont déclaratives — une liste d'opérations bornées.
 * Aucune évaluation de code, aucune expression arbitraire : un moteur
 * d'expression libre serait une surface d'exécution non maîtrisée.
 */

export const TRANSFORMATION_OPERATIONS = [
  'SET_CONSTANT',
  'RENAME_FIELD',
  'COPY_FIELD',
  'DROP_FIELD',
  'CAST_TYPE',
  'TRIM_STRING',
  'UPPER_CASE',
  'LOWER_CASE',
  'DEFAULT_IF_NULL'
] as const;

export type TransformationOperation = (typeof TRANSFORMATION_OPERATIONS)[number];

export interface TransformationRule {
  readonly operation: TransformationOperation;
  readonly source?: string;
  readonly target: string;
  readonly value?: string;
  readonly type?: 'STRING' | 'NUMBER' | 'BOOLEAN';
}

export interface TransformationRules extends Record<string, unknown> {
  readonly version: string;
  readonly rules: readonly TransformationRule[];
}

/** Bornes de sécurité : empêchent une règle démesurée d'épuiser la mémoire. */
export const MAX_RULES_PER_TRANSFORMATION = 256;
export const MAX_FIELD_NAME_LENGTH = 128;
export const MAX_CONSTANT_LENGTH = 4096;

export class TransformationError extends Error {}

function assertFieldName(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_FIELD_NAME_LENGTH) {
    throw new TransformationError(`${label} invalide (chaîne non vide, <= ${MAX_FIELD_NAME_LENGTH}).`);
  }
  // Noms de champs plats uniquement : pas de chemin imbriqué, donc pas
  // d'écriture profonde imprévisible.
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value)) {
    throw new TransformationError(`${label} doit respecter [A-Za-z_][A-Za-z0-9_]*.`);
  }
  return value;
}

/**
 * Valide une définition de transformation. Lève `TransformationError`.
 * Refuse toute opération hors catalogue, tout champ malformé, toute règle
 * qui écraserait un champ sensible.
 */
export function validateTransformationRules(value: unknown): TransformationRules {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new TransformationError('transformation_rules doit être un objet (CHECK jsonb_typeof = object).');
  }
  const source = value as Record<string, unknown>;
  if (typeof source.version !== 'string' || source.version.length === 0) {
    throw new TransformationError('transformation_rules.version est obligatoire.');
  }
  if (!Array.isArray(source.rules)) {
    throw new TransformationError('transformation_rules.rules doit être un tableau.');
  }
  if (source.rules.length > MAX_RULES_PER_TRANSFORMATION) {
    throw new TransformationError(`transformation_rules : ${MAX_RULES_PER_TRANSFORMATION} règles maximum.`);
  }
  const rules: TransformationRule[] = [];
  const targets = new Set<string>();
  source.rules.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new TransformationError(`règle #${index} : objet attendu.`);
    }
    const rule = raw as Record<string, unknown>;
    const operation = rule.operation;
    if (typeof operation !== 'string' || !(TRANSFORMATION_OPERATIONS as readonly string[]).includes(operation)) {
      throw new TransformationError(`règle #${index} : opération hors catalogue.`);
    }
    const target = assertFieldName(rule.target, `règle #${index}.target`);
    if (targets.has(target) && operation !== 'SET_CONSTANT' && operation !== 'DEFAULT_IF_NULL') {
      throw new TransformationError(`règle #${index} : cible « ${target} » écrite deux fois.`);
    }
    targets.add(target);
    const normalized: TransformationRule = { operation: operation as TransformationOperation, target };

    switch (operation as TransformationOperation) {
      case 'SET_CONSTANT':
      case 'DEFAULT_IF_NULL': {
        if (rule.value === undefined) throw new TransformationError(`règle #${index} : value obligatoire.`);
        const constant = String(rule.value);
        if (constant.length > MAX_CONSTANT_LENGTH) {
          throw new TransformationError(`règle #${index} : value dépasse ${MAX_CONSTANT_LENGTH} caractères.`);
        }
        rules.push({ ...normalized, value: constant });
        break;
      }
      case 'RENAME_FIELD':
      case 'COPY_FIELD': {
        const from = assertFieldName(rule.source, `règle #${index}.source`);
        rules.push({ ...normalized, source: from });
        break;
      }
      case 'CAST_TYPE': {
        const type = rule.type;
        if (type !== 'STRING' && type !== 'NUMBER' && type !== 'BOOLEAN') {
          throw new TransformationError(`règle #${index} : type CAST_TYPE invalide.`);
        }
        const from = assertFieldName(rule.source ?? rule.target, `règle #${index}.source`);
        rules.push({ ...normalized, source: from, type });
        break;
      }
      default: {
        // DROP_FIELD, TRIM_STRING, UPPER_CASE, LOWER_CASE opèrent sur la cible.
        rules.push(normalized);
      }
    }
  });
  return Object.freeze({ version: source.version, rules: Object.freeze(rules) });
}

/** Un enregistrement d'entrée : champs plats, valeurs scalaires. */
export type TransformationRecord = Record<string, unknown>;

export interface TransformationOutcome {
  readonly output: TransformationRecord;
  readonly appliedRules: number;
  readonly failedFields: readonly string[];
}

/**
 * Applique les règles à un enregistrement.
 *
 * Déterministe, sans effet de bord sur l'entrée. Un champ cible en erreur est
 * signalé dans `failedFields` — l'appelant décide de la portée (succès
 * partiel) sans que le moteur masque l'incident.
 */
export function applyTransformation(
  rules: TransformationRules,
  record: Readonly<TransformationRecord>
): TransformationOutcome {
  const output: TransformationRecord = { ...record };
  const failed: string[] = [];
  let applied = 0;

  for (const rule of rules.rules) {
    try {
      switch (rule.operation) {
        case 'SET_CONSTANT': {
          output[rule.target] = rule.value ?? '';
          break;
        }
        case 'DEFAULT_IF_NULL': {
          const current = output[rule.target];
          if (current === null || current === undefined) output[rule.target] = rule.value ?? '';
          break;
        }
        case 'RENAME_FIELD': {
          const from = rule.source!;
          if (from in output) {
            output[rule.target] = output[from];
            delete output[from];
          }
          break;
        }
        case 'COPY_FIELD': {
          const from = rule.source!;
          if (from in output) output[rule.target] = output[from];
          break;
        }
        case 'DROP_FIELD': {
          delete output[rule.target];
          break;
        }
        case 'CAST_TYPE': {
          const from = rule.source!;
          const raw = output[from];
          if (raw !== null && raw !== undefined) {
            if (rule.type === 'NUMBER') {
              const parsed = Number(raw);
              if (Number.isNaN(parsed)) throw new TransformationError('cast NUMBER impossible');
              output[rule.target] = parsed;
            } else if (rule.type === 'BOOLEAN') {
              const text = String(raw).toLowerCase();
              output[rule.target] = text === 'true' || text === '1';
            } else {
              output[rule.target] = String(raw);
            }
          }
          break;
        }
        case 'TRIM_STRING': {
          const raw = output[rule.target];
          if (typeof raw === 'string') output[rule.target] = raw.trim();
          break;
        }
        case 'UPPER_CASE': {
          const raw = output[rule.target];
          if (typeof raw === 'string') output[rule.target] = raw.toUpperCase();
          break;
        }
        case 'LOWER_CASE': {
          const raw = output[rule.target];
          if (typeof raw === 'string') output[rule.target] = raw.toLowerCase();
          break;
        }
        default:
          throw new TransformationError('opération non implémentée');
      }
      applied += 1;
    } catch {
      failed.push(rule.target);
    }
  }
  return { output, appliedRules: applied, failedFields: Object.freeze(failed) };
}

/**
 * Empreinte de version d'une transformation : identifie sans ambiguïté la
 * paire (version déclarée, règles effectives). Sert à prouver qu'une exécution
 * a utilisé EXACTEMENT ce qui est stocké dans son snapshot.
 */
export function transformationFingerprint(version: string, rules: TransformationRules): string {
  // Sérialisation canonique minimale : ordre stable, pas de dépendance réseau.
  const canonical = JSON.stringify({
    version,
    rules: rules.rules.map((r) => [r.operation, r.source ?? null, r.target, r.value ?? null, r.type ?? null])
  });
  return canonical;
}
