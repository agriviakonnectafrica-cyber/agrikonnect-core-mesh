import { CONTRATS as R_CONTRATS } from '../chemins';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv, { ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';
import {
  HISTORY_ACTIONS, IDENTIFIER_TYPES, MAPPING_METHODS, MAPPING_STATUSES, NAMESPACE_STATUSES,
  RESOLUTIONS, VALIDATION_STATUSES, VALIDATION_TYPES
} from '../../src/domain/mapping.types';

/**
 * Conformité aux contrats Phase 3 (OpenAPI) et Phase 4 (événements).
 * Aucun mock : les fichiers de contrat sont lus à leur emplacement réel.
 */
const CONTRACTS = R_CONTRATS;
const OPENAPI = join(CONTRACTS, 'CORE-API-CONTRACTS-001/openapi/core-mdm-02.openapi.yaml');
const EVENTS = join(CONTRACTS, 'CORE-EVENT-CONTRACTS-001');

interface OpenApiDocument {
  paths: Record<string, Record<string, {
    operationId?: string;
    security?: Array<Record<string, string[]>>;
    parameters?: Array<{ $ref?: string; name?: string; required?: boolean }>;
    responses?: Record<string, unknown>;
  }>>;
  components: {
    schemas: Record<string, {
      enum?: string[];
      required?: string[];
      properties?: Record<string, { type?: unknown; enum?: string[]; pattern?: string }>;
      additionalProperties?: boolean;
    }>;
    securitySchemes: Record<string, { flows?: { clientCredentials?: { scopes?: Record<string, string> } } }>;
  };
}

const document = parse(readFileSync(OPENAPI, 'utf8')) as OpenApiDocument;

function schema(name: string) {
  const value = document.components.schemas[name];
  if (!value) throw new Error(`Schéma OpenAPI absent : ${name}`);
  return value;
}

function operations(): string[] {
  const list: string[] = [];
  for (const [path, methods] of Object.entries(document.paths)) {
    for (const [method] of Object.entries(methods)) {
      if (['get', 'post', 'patch', 'put', 'delete'].includes(method)) list.push(`${method.toUpperCase()} ${path}`);
    }
  }
  return list.sort();
}

function scopesFor(path: string, method: string): string[] {
  const definition = document.paths[path]?.[method];
  const security = definition?.security ?? [];
  return security.flatMap((entry) => Object.values(entry)).flat();
}

describe('Contrat OpenAPI CORE-MDM-02 — opérations', () => {
  it('expose exactement les 14 opérations du contrat', () => {
    expect(operations()).toEqual([
      'GET /api/v1/identifier-mapping-history/{id}',
      'GET /api/v1/identifier-mapping-validations/{id}',
      'GET /api/v1/identifier-mappings',
      'POST /api/v1/identifier-mappings',
      'GET /api/v1/identifier-mappings/{id}',
      'PATCH /api/v1/identifier-mappings/{id}',
      'GET /api/v1/identifier-mappings/{id}/history',
      'POST /api/v1/identifier-mappings/{id}/resolution',
      'GET /api/v1/identifier-mappings/{id}/validations',
      'POST /api/v1/identifier-mappings/{id}/validations',
      'GET /api/v1/identifier-namespaces',
      'POST /api/v1/identifier-namespaces',
      'GET /api/v1/identifier-namespaces/{id}',
      'PATCH /api/v1/identifier-namespaces/{id}'
    ].sort());
  });

  it('les operationId correspondent aux noms du contrat', () => {
    const ids: string[] = [];
    for (const methods of Object.values(document.paths)) {
      for (const [method, definition] of Object.entries(methods)) {
        if (['get', 'post', 'patch', 'put', 'delete'].includes(method) && definition.operationId) ids.push(definition.operationId);
      }
    }
    expect(ids.sort()).toEqual([
      'getIdentifierMappingHistory', 'getIdentifierMappingValidation',
      'listIdentifierMapping', 'createIdentifierMapping', 'getIdentifierMapping', 'updateIdentifierMapping',
      'listIdentifierMappingHistory', 'resolveIdentifierMapping',
      'listIdentifierMappingValidation', 'createIdentifierMappingValidation',
      'listIdentifierNamespace', 'createIdentifierNamespace', 'getIdentifierNamespace', 'updateIdentifierNamespace'
    ].sort());
  });

  it('les 4 scopes OAuth2 du contrat sont déclarés', () => {
    const scopes = document.components.securitySchemes['oauth2']?.flows?.clientCredentials?.scopes ?? {};
    expect(Object.keys(scopes).sort()).toEqual([
      'core_mdm_02.edit', 'core_mdm_02.read', 'core_mdm_02.resolve', 'core_mdm_02.validate'
    ]);
  });

  it('chaque opération porte un scope conforme (read/edit/validate/resolve)', () => {
    const expectations: Array<[string, string, string]> = [
      ['/api/v1/identifier-mappings', 'get', 'core_mdm_02.read'],
      ['/api/v1/identifier-mappings', 'post', 'core_mdm_02.edit'],
      ['/api/v1/identifier-mappings/{id}', 'get', 'core_mdm_02.read'],
      ['/api/v1/identifier-mappings/{id}', 'patch', 'core_mdm_02.edit'],
      ['/api/v1/identifier-mappings/{id}/resolution', 'post', 'core_mdm_02.resolve'],
      ['/api/v1/identifier-mappings/{id}/validations', 'get', 'core_mdm_02.read'],
      ['/api/v1/identifier-mappings/{id}/validations', 'post', 'core_mdm_02.validate'],
      ['/api/v1/identifier-mappings/{id}/history', 'get', 'core_mdm_02.read'],
      ['/api/v1/identifier-namespaces', 'get', 'core_mdm_02.read'],
      ['/api/v1/identifier-namespaces', 'post', 'core_mdm_02.edit'],
      ['/api/v1/identifier-namespaces/{id}', 'get', 'core_mdm_02.read'],
      ['/api/v1/identifier-namespaces/{id}', 'patch', 'core_mdm_02.edit'],
      ['/api/v1/identifier-mapping-history/{id}', 'get', 'core_mdm_02.read'],
      ['/api/v1/identifier-mapping-validations/{id}', 'get', 'core_mdm_02.read']
    ];
    for (const [path, method, scope] of expectations) {
      expect({ path, method, scopes: scopesFor(path, method) }).toEqual({ path, method, scopes: [scope] });
    }
  });

  it('les créations et actions exigent Idempotency-Key, les PATCH exigent If-Match', () => {
    for (const [path, method] of [['/api/v1/identifier-mappings', 'post'], ['/api/v1/identifier-mappings/{id}/resolution', 'post'],
      ['/api/v1/identifier-mappings/{id}/validations', 'post'], ['/api/v1/identifier-namespaces', 'post']] as const) {
      expect(JSON.stringify(document.paths[path]?.[method]?.parameters)).toContain('IdempotencyHeader');
    }
    for (const path of ['/api/v1/identifier-mappings/{id}', '/api/v1/identifier-namespaces/{id}']) {
      expect(JSON.stringify(document.paths[path]?.['patch']?.parameters)).toContain('IfMatch');
    }
  });

  it('MappingResolutionAction interdit la fusion automatique et exige une justification', () => {
    const action = schema('MappingResolutionAction');
    expect(action.properties?.['resolution']?.enum?.sort()).toEqual(['CONFIRMED', 'CONFLICT_RESOLVED', 'REJECTED']);
    expect(action.required).toEqual(expect.arrayContaining(['resolution', 'justification']));
  });

  it('IdentifierMappingHistory n\'expose jamais previousState/newState', () => {
    const history = schema('IdentifierMappingHistory');
    expect(Object.keys(history.properties ?? {})).not.toContain('previousState');
    expect(Object.keys(history.properties ?? {})).not.toContain('newState');
    expect(history.properties).toBeDefined();
  });

  it('le motif de confidenceScore du contrat est strictement celui du service', () => {
    const pattern = String(schema('IdentifierMapping')?.properties?.['confidenceScore']?.pattern);
    expect(pattern).toBe('^(0(\\.[0-9]{1,4})?|1(\\.0{1,4})?)$');
  });

  it('les statuts exposés par le service couvrent le catalogue du contrat (x-status-catalog PROPOSED)', () => {
    // Le contrat laisse `mappingStatus` en chaîne libre (catalogue PROPOSED) :
    // le service expose un catalogue FERMÉ, ce qui est plus strict que le contrat.
    expect([...MAPPING_STATUSES]).toHaveLength(7);
    expect([...NAMESPACE_STATUSES].sort()).toEqual(['ACTIVE', 'RETIRED', 'SUSPENDED']);
    expect([...VALIDATION_STATUSES].sort()).toEqual(['EXPIRED', 'PENDING', 'REJECTED', 'VALIDATED']);
  });
});

// AJV 2020-12 : l'enveloppe déclare ce dialecte ($schema draft/2020-12).
import Ajv2020 from 'ajv/dist/2020';
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const envelopeSchema = JSON.parse(readFileSync(join(EVENTS, 'schemas/envelope.schema.json'), 'utf8'));
const payloadsSchema = JSON.parse(readFileSync(join(EVENTS, 'schemas/payloads.schema.json'), 'utf8'));
const catalog = JSON.parse(readFileSync(join(EVENTS, 'event-catalog.json'), 'utf8')) as {
  events: Array<{ eventType: string; payloadDefinition?: string; stream?: string; partitionKey?: string; idempotencyKey?: string; dataClassification?: string; producer?: string }>;
};

function payloadValidator(definition: string): ValidateFunction {
  const defs = payloadsSchema.$defs as Record<string, unknown>;
  const schemaForDefinition = { ...(defs[definition] as object), $defs: defs };
  return ajv.compile(schemaForDefinition);
}

const validateEnvelope = ajv.compile(envelopeSchema);
const UUID_A = '018f0f2e-7c1a-7005-8023-000000001005';
const UUID_B = '018f0f2e-7c1a-7006-802a-000000001006';
const UUID_C = '018f0f2e-7c1a-7007-8031-000000001007';
const UUID_D = '018f0f2e-7c1a-7008-8038-000000001008';
const NOW = '2026-12-09T12:00:00.000000Z';

describe('Contrats d\'événements Phase 4 — MDM-02', () => {
  const events = catalog.events.filter((event) => event.eventType.startsWith('identifier.mapping.'));

  it('couvre les 8 événements MDM-02 du catalogue, tous produits par CORE-MDM-02', () => {
    expect(events.map((event) => event.eventType).sort()).toEqual([
      'identifier.mapping.conflict_detected.v1',
      'identifier.mapping.created.v1',
      'identifier.mapping.deactivated.v1',
      'identifier.mapping.reactivated.v1',
      'identifier.mapping.rejected.v1',
      'identifier.mapping.resolved.v1',
      'identifier.mapping.updated.v1',
      'identifier.mapping.validated.v1'
    ]);
    for (const event of events) {
      expect(event.producer).toBe('CORE-MDM-02');
      expect(event.stream).toBe('core-mesh.identifier.mapping.v1');
      expect(event.partitionKey).toBe('payload.mappingId');
      expect(event.dataClassification).toBe('confidentiel');
    }
  });

  it('chaque événement porte une clé d\'idempotence documentée', () => {
    const keys = Object.fromEntries(events.map((event) => [event.eventType, event.idempotencyKey]));
    expect(keys['identifier.mapping.created.v1']).toBe('mappingId + CREATED');
    expect(keys['identifier.mapping.updated.v1']).toBe('mappingId + updatedAt');
    expect(keys['identifier.mapping.validated.v1']).toBe('validationId + VALIDATED');
    expect(keys['identifier.mapping.rejected.v1']).toBe('validationId + REJECTED');
    expect(keys['identifier.mapping.deactivated.v1']).toBe('mappingId + DEACTIVATED');
    expect(keys['identifier.mapping.reactivated.v1']).toBe('mappingId + REACTIVATED');
    expect(keys['identifier.mapping.conflict_detected.v1']).toBe('mappingId + CONFLICT');
    expect(keys['identifier.mapping.resolved.v1']).toBe('mappingId + resolvedAt');
  });

  it('l\'enveloppe émise par le service respecte le schéma (champs requis réels)', () => {
    const envelope = {
      eventId: UUID_D, eventType: 'identifier.mapping.created.v1', eventVersion: 1, schemaVersion: '1.0.0',
      occurredAt: NOW, emittedAt: NOW, producerService: 'CORE-MDM-02', producerInstance: 'CORE-MDM-02-1',
      correlationId: UUID_D, causationId: null, idempotencyKey: `${UUID_A}:CREATED`, partitionKey: UUID_A,
      dataClassification: 'confidentiel',
      payload: {
        mappingId: UUID_A, sourceNamespaceId: UUID_B, targetNamespaceId: UUID_C,
        sourceIdentifier: 'temp-42', targetIdentifier: UUID_B, mappingStatus: 'PENDING_VALIDATION',
        mappingMethod: 'MANUAL', confidenceScore: null, createdBy: 'core-mdm-02-editor',
        createdAt: NOW, updatedAt: NOW
      }
    };
    expect({ valid: validateEnvelope(envelope), errors: validateEnvelope.errors }).toEqual({ valid: true, errors: null });
  });

  it('identifier.mapping.created.v1 : charge utile conforme à IdentifierMapping', () => {
    const validate = payloadValidator('IdentifierMapping');
    const payload = {
      mappingId: UUID_A, sourceNamespaceId: UUID_B, targetNamespaceId: UUID_C,
      sourceIdentifier: 'temp-42', targetIdentifier: UUID_B, mappingStatus: 'PENDING_VALIDATION',
      mappingMethod: 'MANUAL', confidenceScore: '0.9', createdBy: 'core-mdm-02-editor', createdAt: NOW, updatedAt: NOW
    };
    expect({ valid: validate(payload), errors: validate.errors }).toEqual({ valid: true, errors: null });
  });

  it('identifier.mapping.validated.v1 / rejected.v1 : charge utile conforme à IdentifierMappingValidation', () => {
    const validate = payloadValidator('IdentifierMappingValidation');
    for (const status of ['VALIDATED', 'REJECTED']) {
      const payload = {
        validationId: UUID_D, mappingId: UUID_A, validationType: 'IDENTITY_CHECK',
        validationStatus: status, validatedBy: 'core-mdm-02-validator', validatedAt: NOW
      };
      expect({ status, valid: validate(payload), errors: validate.errors }).toEqual({ status, valid: true, errors: null });
    }
  });

  it('identifier.mapping.resolved.v1 : charge utile conforme à IdentifierMappingResolution', () => {
    const validate = payloadValidator('IdentifierMappingResolution');
    const payload = {
      mappingId: UUID_A, resolution: 'CONFLICT_RESOLVED', targetIdentifier: null,
      justification: 'Source vérifiée par appel du 2026-12-09.', evidenceReference: 'TICKET-42',
      resolvedBy: 'core-mdm-02-resolver', resolvedAt: NOW
    };
    expect({ valid: validate(payload), errors: validate.errors }).toEqual({ valid: true, errors: null });
  });

  it('le schéma strict refuse un payload hors catalogue (additionalProperties: false)', () => {
    const validate = payloadValidator('IdentifierMapping');
    expect(validate({
      mappingId: UUID_A, sourceNamespaceId: UUID_B, targetNamespaceId: UUID_C,
      sourceIdentifier: 'x', targetIdentifier: 'y', mappingStatus: 'ACTIVE', mappingMethod: 'MANUAL',
      createdBy: 'a', createdAt: NOW, updatedAt: NOW, extra: true
    })).toBe(false);
  });

  it('les catalogues du service couvrent les valeurs émises par les événements', () => {
    expect([...MAPPING_METHODS]).toEqual(['MANUAL', 'IMPORT', 'EXTERNAL_SYSTEM', 'MIGRATION']);
    expect([...IDENTIFIER_TYPES]).toHaveLength(7);
    expect([...VALIDATION_TYPES]).toHaveLength(5);
    expect([...RESOLUTIONS].sort()).toEqual(['CONFIRMED', 'CONFLICT_RESOLVED', 'REJECTED']);
    for (const action of ['CREATED', 'UPDATED', 'VALIDATED', 'REJECTED', 'CONFLICT_DETECTED',
      'RESOLVED', 'SUSPENDED', 'REACTIVATED', 'REVOKED', 'MERGED']) {
      expect(HISTORY_ACTIONS).toContain(action as (typeof HISTORY_ACTIONS)[number]);
    }
  });
});
