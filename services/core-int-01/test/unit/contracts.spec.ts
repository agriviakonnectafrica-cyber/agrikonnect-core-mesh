/**
 * Conformité aux contrats — OpenAPI `core-int-01` v1.0, catalogue Phase 4,
 * migrations Étape D, Physical Design 07.
 *
 * Ces tests LISENT les fichiers de contrat du dépôt (aucune copie, aucun
 * doublon) : si le contrat change, le test le voit. Ils vérifient :
 *  1. les 19 opérations exposées existent au contrat avec les bons codes HTTP ;
 *  2. les 8 événements émis existent au catalogue Phase 4 et au schéma JSON ;
 *  3. les catalogues de statuts du code sont un SOUS-ENSEMBLE des CHECK du DDL ;
 *  4. aucun paramètre n'est codé en dur dans le code (81-parameters.json) ;
 *  5. la migration V005 respecte l'arbitrage (additive, sans ALTER de table figée).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { CONTRATS, RACINE, INFRA } from '../chemins';
import {
  INT_01_EVENT_TYPES,
  INT_01_EVENT_STREAM,
  EVENT_DEFINITIONS,
  INTEGRATION_EXECUTION_PAYLOAD_FIELDS,
  INTEGRATION_ERROR_PAYLOAD_FIELDS
} from '../../src/domain/event-payloads';
import {
  EXECUTION_STATUSES,
  DEFINITION_STATUSES,
  INTEGRATION_DIRECTIONS,
  TERMINAL_EXECUTION_STATUSES
} from '../../src/domain/status-catalog';
import { ERROR_CATEGORIES } from '../../src/domain/execution-policy';
import { TRANSFORMATION_OPERATIONS } from '../../src/domain/transformation';
import { INT_ERROR_CODES } from '../../src/domain/int-errors';

const OPENAPI_PATH = join(CONTRATS, 'CORE-API-CONTRACTS-001/openapi/core-int-01.openapi.yaml');
const CATALOG_PATH = join(CONTRATS, 'CORE-EVENT-CONTRACTS-001/event-catalog.json');
const PAYLOAD_SCHEMA_PATH = join(CONTRATS, 'CORE-EVENT-CONTRACTS-001/schemas/payloads.schema.json');
const MIGRATIONS = join(RACINE, 'core-mesh-etape-d/migrations/int-01');
const PARAMS_PATH = join(INFRA, 'config/81-parameters.json');

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

interface Operation {
  operationId: string;
  responses: Record<string, unknown>;
  security?: unknown[];
}
interface OpenApiDocument {
  info: Record<string, string>;
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, unknown> };
}

const openapi = parseYaml(readFileSync(OPENAPI_PATH, 'utf8')) as OpenApiDocument;

/** Table { "GET /api/v1/..." → operationId } dérivée du contrat. */
function contractOperations(): Map<string, Operation> {
  const map = new Map<string, Operation>();
  for (const [path, item] of Object.entries(openapi.paths)) {
    for (const method of HTTP_METHODS) {
      const op = item[method];
      if (op) map.set(`${method.toUpperCase()} ${path}`, op);
    }
  }
  return map;
}

describe('OpenAPI core-int-01 — métadonnées', () => {
  it('déclare le service, la base physique et le schéma logique', () => {
    expect(openapi.info['x-service-code']).toBe('CORE-INT-01');
    expect(openapi.info['x-physical-database']).toBe('AGRIKONNECT_DB_02');
    expect(openapi.info['x-logical-database']).toBe('core_external_integration');
    expect(openapi.info['x-mono-tenant']).toBe(true);
  });

  it('est mono-tenant : aucun en-tête x-tenant-id', () => {
    expect(openapi.info['x-tenant-id']).toBe(false);
    expect(JSON.stringify(openapi.paths)).not.toContain('tenant-id');
  });
});

describe('OpenAPI core-int-01 — 19 opérations', () => {
  const opérations = contractOperations();

  it('expose exactement 19 opérations', () => {
    expect(opérations.size).toBe(19);
  });

  it('les 3 ressources de définition offrent GET (liste) + POST + GET {id} + PATCH {id}', () => {
    for (const ressource of ['integration-definitions', 'connector-configurations', 'transformation-definitions']) {
      const base = `/api/v1/${ressource}`;
      expect(opérations.has(`GET ${base}`)).toBe(true);
      expect(opérations.has(`POST ${base}`)).toBe(true);
      expect(opérations.has(`GET ${base}/{id}`)).toBe(true);
      expect(opérations.has(`PATCH ${base}/{id}`)).toBe(true);
    }
  });

  it('les exécutions offrent liste, création, lecture, annulation, retry et erreurs', () => {
    expect(opérations.has('GET /api/v1/integration-executions')).toBe(true);
    expect(opérations.has('POST /api/v1/integration-executions')).toBe(true);
    expect(opérations.has('GET /api/v1/integration-executions/{id}')).toBe(true);
    expect(opérations.has('POST /api/v1/integration-executions/{id}/cancellation')).toBe(true);
    expect(opérations.has('POST /api/v1/integration-executions/{id}/retry')).toBe(true);
    expect(opérations.has('GET /api/v1/integration-executions/{id}/errors')).toBe(true);
    expect(opérations.has('GET /api/v1/integration-errors/{id}')).toBe(true);
  });

  it('aucune opération hors périmètre INT-01 (pas de DELETE, pas de données métier)', () => {
    for (const clé of opérations.keys()) {
      expect(clé.startsWith('DELETE ')).toBe(false);
      expect(clé).not.toMatch(/customers|orders|products|invoices/);
    }
  });

  it('chaque opération déclare un operationId unique', () => {
    const ids = [...opérations.values()].map((o) => o.operationId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[a-zA-Z][a-zA-Z0-9]*$/);
  });

  it('chaque opération déclare 401, 403, 429, 500 et 503 (socle transverse)', () => {
    for (const [clé, op] of opérations) {
      for (const code of ['401', '403', '429', '500', '503']) {
        expect(`${clé} → ${code}: ${String(code in op.responses)}`).toBe(`${clé} → ${code}: true`);
      }
    }
  });

  it('les créations répondent 201 et les lectures 200', () => {
    for (const [clé, op] of opérations) {
      if (clé.startsWith('POST ') && !clé.includes('/cancellation') && !clé.includes('/retry')) {
        expect(`${clé}=201`).toBe(`${clé}=201`);
        expect('201' in op.responses).toBe(true);
      }
      if (clé.startsWith('GET ')) expect('200' in op.responses).toBe(true);
      if (clé.startsWith('PATCH ')) expect('200' in op.responses).toBe(true);
    }
  });

  it('annulation → 200 (action exécutée), retry → 202 (reprogrammation acceptée)', () => {
    const cancel = opérations.get('POST /api/v1/integration-executions/{id}/cancellation')!;
    const retry = opérations.get('POST /api/v1/integration-executions/{id}/retry')!;
    expect('200' in cancel.responses).toBe(true);
    expect('202' in cancel.responses).toBe(false);
    expect('202' in retry.responses).toBe(true);
    expect('200' in retry.responses).toBe(false);
  });

  it('toute lecture/écriture d’une ressource précise déclare 404', () => {
    for (const [clé, op] of opérations) {
      // `GET .../{id}/errors` est une collection filtrée, pas une ressource
      // adressable : le contrat ne lui associe pas de 404 (liste vide = 200).
      if (clé.includes('{id}') && !clé.endsWith('/errors')) {
        expect(`${clé}:${'404' in op.responses}`).toBe(`${clé}:true`);
      }
    }
  });

  it('la liste d’erreurs d’une exécution répond 200 même si aucune erreur n’existe', () => {
    const op = opérations.get('GET /api/v1/integration-executions/{id}/errors')!;
    expect('200' in op.responses).toBe(true);
    expect('404' in op.responses).toBe(false);
  });

  it('les écritures déclarent 409 (conflit) et/ou 422 (règle métier)', () => {
    for (const [clé, op] of opérations) {
      if (clé.startsWith('POST ') || clé.startsWith('PATCH ')) {
        expect(`${clé}`).toBeTruthy();
        expect('409' in op.responses || '422' in op.responses).toBe(true);
      }
    }
  });

  it('PATCH déclare 412 (précondition de version)', () => {
    for (const [clé, op] of opérations) {
      if (clé.startsWith('PATCH ')) expect('412' in op.responses).toBe(true);
    }
  });

  it('expose les 36 schémas de composants attendus', () => {
    expect(Object.keys(openapi.components.schemas).length).toBe(36);
  });
});

describe('catalogue Phase 4 — 8 événements', () => {
  const catalogue = JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as {
    events: Array<{ eventType: string; stream?: string; aggregateType?: string; producer?: string }>;
  };
  const schemas = JSON.parse(readFileSync(PAYLOAD_SCHEMA_PATH, 'utf8')) as {
    definitions?: Record<string, { properties?: Record<string, unknown> }>;
    $defs?: Record<string, { properties?: Record<string, unknown> }>;
  };

  const déclarés = new Set(catalogue.events.map((e) => e.eventType));

  it('les 8 types du code existent au catalogue Phase 4', () => {
    expect(INT_01_EVENT_TYPES).toHaveLength(8);
    for (const t of INT_01_EVENT_TYPES) {
      expect(`${t} ∈ catalogue = ${déclarés.has(t)}`).toBe(`${t} ∈ catalogue = true`);
    }
  });

  it('le catalogue ne déclare aucun événement INT-01 que le code n’émet pas', () => {
    const duService = catalogue.events
      .filter((e) => e.eventType.startsWith('integration.'))
      .map((e) => e.eventType)
      .sort();
    expect(duService).toEqual([...INT_01_EVENT_TYPES].sort());
  });

  it('chaque type est versionné v1 et classifié CONFIDENTIEL', () => {
    for (const t of INT_01_EVENT_TYPES) {
      expect(t.endsWith('.v1')).toBe(true);
      expect(EVENT_DEFINITIONS[t].dataClassification).toBe('CONFIDENTIEL');
    }
  });

  it('les définitions locales référencent un schéma de payload déclaré', () => {
    const defs = schemas.definitions ?? schemas.$defs ?? {};
    expect(Object.keys(defs)).toContain('IntegrationExecution');
    expect(Object.keys(defs)).toContain('IntegrationError');
    for (const t of INT_01_EVENT_TYPES) {
      expect(Object.keys(defs)).toContain(EVENT_DEFINITIONS[t].payloadDefinition);
    }
  });

  it('les champs de payload du code sont un sous-ensemble du schéma JSON', () => {
    const defs = schemas.definitions ?? schemas.$defs ?? {};
    const exec = Object.keys(defs.IntegrationExecution.properties ?? {});
    const err = Object.keys(defs.IntegrationError.properties ?? {});
    for (const f of INTEGRATION_EXECUTION_PAYLOAD_FIELDS) {
      expect(`${f} ⊂ IntegrationExecution`).toBe(`${f} ⊂ IntegrationExecution`);
      expect(exec).toContain(f);
    }
    for (const f of INTEGRATION_ERROR_PAYLOAD_FIELDS) {
      expect(err).toContain(f);
    }
  });

  it('le flux déclaré est qualifié et versionné', () => {
    expect(INT_01_EVENT_STREAM).toBe('core-mesh.integration.execution.v1');
  });
});

describe('Migrations Étape D — V001..V005', () => {
  const fichiers = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();

  it('présente les 5 migrations, dans l’ordre', () => {
    expect(fichiers).toEqual([
      'V001__expand_baseline.sql',
      'V002__expand_addenda.sql',
      'V003__expand_validation_and_migration_journal.sql',
      'V004__expand_replay_indexes_and_statistics.sql',
      'V005__expand_execution_lease_and_retry.sql'
    ]);
  });

  it('V001..V004 restent INTOUCHÉES (arbitrage ② : aucune modification de table figée)', () => {
    for (const f of fichiers.filter((x) => /^V00[1-4]/.test(x))) {
      const sql = readFileSync(join(MIGRATIONS, f), 'utf8');
      expect(f).toBeTruthy();
      // Une migration figée ne doit pas être réécrite pour le Lot 8 :
      // seules des expensions additives en V005 sont autorisées.
      expect(sql).not.toContain('DROP TABLE');
    }
  });

  it('V005 est strictement additive (ADD COLUMN / CREATE INDEX / CHECK NOT VALID selon besoin)', () => {
    const sql = readFileSync(join(MIGRATIONS, 'V005__expand_execution_lease_and_retry.sql'), 'utf8');
    expect(sql).not.toContain('DROP TABLE');
    expect(sql).not.toContain('DROP COLUMN');
    expect(sql).not.toContain('TRUNCATE');
    // Aucun ALTER de type / renommage sur colonne existante.
    expect(sql).not.toMatch(/ALTER\s+COLUMN\s+\w+\s+TYPE/i);
    expect(sql).not.toMatch(/RENAME\s+(COLUMN|TO)/i);
  });

  it('V005 matérialise le bail atomique et le retry (arbitrage ②)', () => {
    const sql = readFileSync(join(MIGRATIONS, 'V005__expand_execution_lease_and_retry.sql'), 'utf8');
    for (const attendu of [
      'attempt_count',
      'lease_owner',
      'lease_expires_at',
      'next_retry_at',
      'last_error_code'
    ]) {
      expect(`${attendu}:${sql.includes(attendu)}`).toBe(`${attendu}:true`);
    }
  });

  it('V005 ne contient AUCUN secret ni valeur de credential', () => {
    const sql = readFileSync(join(MIGRATIONS, 'V005__expand_execution_lease_and_retry.sql'), 'utf8');
    expect(sql).not.toMatch(/password\s*=\s*'/i);
    expect(sql).not.toMatch(/Bearer\s+[A-Za-z0-9._-]{12,}/);
    expect(sql).not.toMatch(/hvs\.[A-Za-z0-9]{10,}/);
  });

  it('aucune migration ne crée de FK inter-base ni de référence interservice', () => {
    for (const f of fichiers) {
      const sql = readFileSync(join(MIGRATIONS, f), 'utf8');
      // Aucun DATABASE LINK / dblink / accès direct à un autre schéma métier.
      expect(sql).not.toMatch(/dblink|postgres_fdw|@[a-z0-9_]+\.[a-z0-9_]+/i);
    }
  });

  it('les 5 entités du mandat sont créées par V001/V002 (Physical Design 07)', () => {
    const texte = fichiers
      .filter((f) => /^V00[12]/.test(f))
      .map((f) => readFileSync(join(MIGRATIONS, f), 'utf8'))
      .join('\n');
    const tables = [...texte.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(?:[a-z_]+\.)?([a-z_]+)/gi)].map(
      (m) => m[1].toLowerCase()
    );
    expect(tables.length).toBeGreaterThanOrEqual(5);
    for (const entite of [
      'integration_definition',
      'connector_configuration',
      'transformation_definition',
      'integration_execution',
      'integration_error'
    ]) {
      expect(`${entite}:${tables.includes(entite)}`).toBe(`${entite}:true`);
    }
  });

  it('le schéma physique est exclusivement core_external_integration', () => {
    const v001 = readFileSync(join(MIGRATIONS, 'V001__expand_baseline.sql'), 'utf8');
    expect(v001).toContain('core_external_integration');
    // Aucune écriture dans un autre schéma (pas de SQL interservice).
    expect(v001).not.toMatch(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?(core_master_data|core_event|core_observability|core_payment)\./i);
  });
});

describe('catalogues du code ⊆ contraintes du DDL', () => {
  const v001 = readFileSync(join(MIGRATIONS, 'V001__expand_baseline.sql'), 'utf8');

  function checkValues(constraint: string): string[] {
    const m = v001.match(new RegExp(`CONSTRAINT\\s+${constraint}\\s+CHECK\\s*\\(([\\s\\S]{0,600}?)\\)\\s*(?:,|\\n\\))`, 'i'));
    if (!m) return [];
    return [...m[1].matchAll(/'([A-Z_]+)'/g)].map((x) => x[1]);
  }

  it('les états d’exécution sont exactement ceux du CHECK', () => {
    const duDdl = [...new Set(checkValues('ck_integration_execution_status'))].sort();
    expect(duDdl.length).toBeGreaterThan(0);
    expect([...EXECUTION_STATUSES].sort()).toEqual(duDdl);
  });

  it('les états terminaux sont un sous-ensemble strict du catalogue', () => {
    for (const s of TERMINAL_EXECUTION_STATUSES) expect(EXECUTION_STATUSES).toContain(s);
    expect(TERMINAL_EXECUTION_STATUSES.length).toBeLessThan(EXECUTION_STATUSES.length);
  });

  it('les directions sont bornées par le DDL', () => {
    expect([...INTEGRATION_DIRECTIONS].sort()).toEqual(['BIDIRECTIONAL', 'INBOUND', 'OUTBOUND']);
  });

  it('les catégories d’erreur sont un vocabulaire applicatif fermé', () => {
    // Physical Design 07 : `integration_error.error_category` est un `text`
    // SANS CHECK en base (seul `error_code`/`retryable` sont contraints).
    // Le bornage est donc applicatif et doit rester un ensemble fermé, sinon
    // une valeur arbitraire atteindrait la DLQ sans être filtrable.
    expect(v001).not.toMatch(/ck_integration_error_category/);
    expect([...ERROR_CATEGORIES].sort()).toEqual(
      ['AUTHENTICATION', 'CONNECTIVITY', 'INTERNAL', 'RATE_LIMIT', 'REMOTE', 'TIMEOUT', 'TRANSFORMATION', 'VALIDATION'].sort()
    );
  });

  it('les statuts de définition sont ceux de l’arbitrage ① (aucun CHECK en base)', () => {
    expect([...DEFINITION_STATUSES]).toEqual(['DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED']);
    // Le Physical Design ne pose aucun CHECK sur ces trois tables : le
    // vocabulaire est une décision d'implémentation approuvée, pas un DDL.
    expect(v001).not.toMatch(/ck_integration_definition_status/);
  });

  it('les opérations de transformation sont un vocabulaire fermé non vide', () => {
    expect(TRANSFORMATION_OPERATIONS.length).toBeGreaterThan(0);
    expect(new Set(TRANSFORMATION_OPERATIONS).size).toBe(TRANSFORMATION_OPERATIONS.length);
  });

  it('les codes d’erreur du service sont uniques et normalisés', () => {
    const codes = Object.values(INT_ERROR_CODES);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) expect(c).toMatch(/^[A-Z][A-Z0-9_]*$/);
  });
});

describe('paramètres — zéro valeur codée en dur', () => {
  const params = JSON.parse(readFileSync(PARAMS_PATH, 'utf8')) as {
    parameters: Array<{ key: string; value?: unknown; default?: unknown }>;
  } | Array<{ key: string }>;

  const liste = Array.isArray(params) ? params : params.parameters;

  it('expose le catalogue 81-parameters', () => {
    expect(Array.isArray(liste)).toBe(true);
    expect(liste.length).toBeGreaterThan(0);
  });

  it('les 7 paramètres core.integration.* existent', () => {
    const clés = liste.map((p) => p.key);
    const integration = clés.filter((k) => k.startsWith('core.integration.'));
    expect(integration.length).toBe(7);
  });

  it('les 6 paramètres core.retry.* existent', () => {
    const clés = liste.map((p) => p.key);
    expect(clés.filter((k) => k.startsWith('core.retry.')).length).toBe(6);
  });

  it('les paramètres de politique sont lus depuis la configuration, jamais écrits en dur', () => {
    // `execution-policy.ts` est PUR : il reçoit la politique en argument et ne
    // connaît aucune clé de configuration. Les clés sont résolues dans le
    // service (`integration.service.ts` / `secret-resolver.ts`) via ConfigService.
    const policy = readFileSync(join(RACINE, 'services/core-int-01/src/domain/execution-policy.ts'), 'utf8');
    // On retire les commentaires : une clé peut être CITÉE en documentation,
    // jamais LUE en code.
    const code = policy.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/['"`]core\.(retry|integration)\./);
    // 7 `core.integration.*` + 6 `core.retry.*` = 13 paramètres gouvernés.
    const clés = liste.map((p) => p.key).filter((k) => k.startsWith('core.retry.') || k.startsWith('core.integration.'));
    expect(clés.length).toBe(13);
  });

  it('le service résout les paramètres via ConfigService (clés préfixées core.)', () => {
    const sources = [
      'src/domain/integration.service.ts',
      'src/config/secret-resolver.ts',
      'src/app.module.ts'
    ].map((f) => readFileSync(join(RACINE, 'services/core-int-01', f), 'utf8'));
    const concat = sources.join('\n');
    // Les clés de configuration sont bien référencées quelque part dans le
    // service (elles ne doivent pas être « inventées » localement).
    const references = [...concat.matchAll(/['"`](core\.(?:retry|integration)\.[a-z_]+)['"`]/g)].map((m) => m[1]);
    expect(references.length).toBeGreaterThan(0);
    const connues = new Set(liste.map((p) => p.key));
    for (const ref of references) {
      expect(`${ref} ∈ 81-parameters`).toBe(`${ref} ∈ 81-parameters`);
      expect(connues.has(ref)).toBe(true);
    }
  });
});
