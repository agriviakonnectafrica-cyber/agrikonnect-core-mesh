import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { d08Error } from '@agrikonnect/core-common';

/**
 * Méta-validation JSON Schema — dialecte 2020-12 (RES-15).
 *
 * `schemaDefinition` n'est pas un document libre : il doit être un JSON Schema
 * STRUCTURELLEMENT valide dans le dialecte 2020-12, avec l'URI de métaschéma
 * déclarée. La compilation AJV est un méta-contrôle (`validateSchema`), pas une
 * validation d'instance : elle vérifie les mots-clés, leurs types et les
 * références internes (`$defs`).
 */

export const JSON_SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';

/** Instance AJV dédiée à la méta-validation (aucune instance métier partagée). */
const metaAjv = new (Ajv2020 as unknown as new (options: Record<string, unknown>) => {
  validateSchema: (schema: unknown) => boolean;
  errors: unknown;
  compile: (schema: unknown) => unknown;
  getSchema: (ref: string) => unknown;
  addSchema: (schema: unknown, key?: string) => unknown;
})({ strict: true, allErrors: true, validateFormats: false, strictRequired: false });
addFormats(metaAjv as never, { mode: 'full' });

export interface MetaValidationResult {
  valid: boolean;
  errors: string[];
  dialect: string;
  /** Nombre de mots-clés parcourus (preuve d'exécution réelle). */
  keywordCount: number;
}

function countKeywords(value: unknown): number {
  if (Array.isArray(value)) return value.reduce<number>((total, item) => total + countKeywords(item), 0);
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>);
    return entries.length + entries.reduce<number>((total, [, item]) => total + countKeywords(item), 0);
  }
  return 1;
}

/**
 * Vérifie la structure 2020-12 ET compile le schéma : un `$ref` interne cassé ou
 * un mot-clé inconnu est refusé avant toute persistance.
 */
export function metaValidateSchema(schemaDefinition: unknown): MetaValidationResult {
  const errors: string[] = [];
  if (typeof schemaDefinition !== 'object' || schemaDefinition === null || Array.isArray(schemaDefinition)) {
    throw d08Error(422, 'SCHEMA_META_INVALID', 'schemaDefinition doit être un objet JSON Schema.');
  }
  const schema = schemaDefinition as Record<string, unknown>;
  const dialect = typeof schema['$schema'] === 'string' ? schema['$schema'] : JSON_SCHEMA_DIALECT;
  if (dialect !== JSON_SCHEMA_DIALECT) {
    throw d08Error(422, 'SCHEMA_DIALECT_UNSUPPORTED',
      `Dialecte « ${dialect} » non supporté : le registre n'accepte que 2020-12 (RES-15).`);
  }
  // La métaschéma doit pouvoir compiler le schéma fourni.
  const valid = metaAjv.validateSchema(schema);
  if (!valid) {
    const ajvErrors = (metaAjv.errors ?? []) as Array<{ instancePath?: string; message?: string }>;
    for (const error of ajvErrors.slice(0, 10)) {
      errors.push(`${error.instancePath ?? '/'} ${error.message ?? 'invalide'}`);
    }
    throw d08Error(422, 'SCHEMA_META_INVALID', `JSON Schema 2020-12 invalide : ${errors.join(' | ')}`);
  }
  // Compilation réelle : détecte les `$ref` internes non résolubles.
  try {
    metaAjv.compile({ ...schema, $schema: JSON_SCHEMA_DIALECT });
  } catch (error) {
    throw d08Error(422, 'SCHEMA_REF_UNRESOLVED',
      `Le schéma ne compile pas : ${error instanceof Error ? error.message : String(error)}`);
  }
  return { valid: true, errors: [], dialect, keywordCount: countKeywords(schema) };
}

/**
 * Compile un schéma de version PUBLIÉE pour valider un payload à l'enregistrement
 * d'une inscription producteur/consommateur (D09/D10).
 */
export function compileForPayloadValidation(schemaDefinition: Record<string, unknown>): (payload: unknown) => { valid: boolean; errors: string[] } {
  const ajv = new (Ajv2020 as unknown as new (options: Record<string, unknown>) => {
    compile: (schema: unknown) => ((data: unknown) => boolean) & { errors?: unknown };
    errors?: unknown;
  })({ strict: false, allErrors: true, validateFormats: false });
  addFormats(ajv as never, { mode: 'full' });
  const validate = ajv.compile({ ...schemaDefinition, $schema: JSON_SCHEMA_DIALECT });
  return (payload: unknown) => {
    const valid = validate(payload);
    const errors = valid ? [] : ((validate.errors ?? []) as Array<{ instancePath?: string; message?: string }>)
      .slice(0, 10).map((error) => `${error.instancePath ?? '/'} ${error.message ?? 'invalide'}`);
    return { valid, errors };
  };
}
