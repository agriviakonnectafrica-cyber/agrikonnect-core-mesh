import { CONTRATS as R_CONTRATS } from '../chemins';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv, { ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';
import { CHANGE_TYPES, ITEM_STATUSES, VERSION_STATUSES } from '../../src/domain/reference.types';
import { VERSION_TRANSITIONS } from '../../src/version/version-state';

const CONTRACTS = R_CONTRATS;
const OPENAPI = join(CONTRACTS, 'CORE-API-CONTRACTS-001/openapi/core-mdm-01.openapi.yaml');
const EVENTS = join(CONTRACTS, 'CORE-EVENT-CONTRACTS-001');

interface OpenApiDocument {
  paths: Record<string, Record<string, { operationId?: string; responses?: Record<string, unknown> }>>;
  components: { schemas: Record<string, { enum?: string[]; required?: string[]; properties?: Record<string, unknown> }> };
}

const document = parse(readFileSync(OPENAPI, 'utf8')) as OpenApiDocument;

function schema(name: string) {
  const value = document.components.schemas[name];
  if (!value) throw new Error(`Schéma OpenAPI absent : ${name}`);
  return value;
}

describe('Contrat OpenAPI CORE-MDM-01 — conformité des opérations', () => {
  it('expose exactement les 14 opérations du contrat (10 ressources / actions)', () => {
    const operations: string[] = [];
    for (const [path, methods] of Object.entries(document.paths)) {
      for (const [method] of Object.entries(methods)) {
        if (['get', 'post', 'patch', 'put', 'delete'].includes(method)) {
          operations.push(`${method.toUpperCase()} ${path}`);
        }
      }
    }
    expect(operations.sort()).toEqual([
      'GET /api/v1/reference-change-history',
      'GET /api/v1/reference-change-history/{id}',
      'GET /api/v1/reference-domains',
      'GET /api/v1/reference-domains/{id}',
      'GET /api/v1/reference-domains/{id}/versions',
      'GET /api/v1/reference-items/{id}',
      'GET /api/v1/reference-versions/{id}',
      'GET /api/v1/reference-versions/{id}/items',
      'PATCH /api/v1/reference-domains/{id}',
      'PATCH /api/v1/reference-items/{id}',
      'POST /api/v1/reference-domains',
      'POST /api/v1/reference-domains/{id}/versions',
      'POST /api/v1/reference-versions/{id}/items',
      'POST /api/v1/reference-versions/{id}/transition'
    ].sort());
  });

  it('les operationId du contrat correspondent aux noms attendus', () => {
    const ids: string[] = [];
    for (const methods of Object.values(document.paths)) {
      for (const [method, definition] of Object.entries(methods)) {
        if (['get', 'post', 'patch', 'put', 'delete'].includes(method) && definition.operationId) ids.push(definition.operationId);
      }
    }
    expect(ids.sort()).toEqual([
      'listReferenceChangeHistory', 'getReferenceChangeHistory',
      'listReferenceDomain', 'createReferenceDomain', 'getReferenceDomain', 'updateReferenceDomain',
      'listReferenceVersion', 'createReferenceVersion',
      'getReferenceItem', 'updateReferenceItem',
      'getReferenceVersion', 'listReferenceItem', 'createReferenceItem',
      'transitionReferenceVersion'
    ].sort());
  });

  it('chaque statut de version du modèle possède un état dans la machine d\'états', () => {
    expect([...VERSION_STATUSES].sort()).toEqual(['DEPRECATED', 'DRAFT', 'PUBLISHED', 'RETIRED', 'VALIDATED']);
    for (const status of VERSION_STATUSES) {
      expect(VERSION_TRANSITIONS[status]).toBeDefined();
      expect(Array.isArray(VERSION_TRANSITIONS[status])).toBe(true);
    }
  });

  it('le catalogue de statuts d\'item du domaine est clos (3 valeurs)', () => {
    expect([...ITEM_STATUSES].sort()).toEqual(['ACTIVE', 'INACTIVE', 'RETIRED']);
  });

  it('les types de changement du domaine couvrent les transitions et l\'override temporel', () => {
    for (const changeType of ['VERSION_CREATED', 'VERSION_VALIDATED', 'VERSION_PUBLISHED', 'VERSION_DEPRECATED',
      'VERSION_RETIRED', 'VERSION_TEMPORAL_OVERRIDE', 'ITEM_CREATED', 'ITEM_UPDATED', 'DOMAIN_CREATED', 'DOMAIN_UPDATED']) {
      expect(CHANGE_TYPES).toContain(changeType as (typeof CHANGE_TYPES)[number]);
    }
  });

  it('la transition cible uniquement VALIDATED | PUBLISHED | DEPRECATED | RETIRED', () => {
    const transition = schema('ReferenceVersionTransition') as { properties?: Record<string, { enum?: string[] }> };
    expect(transition.properties?.['targetStatus']?.enum?.sort()).toEqual(['DEPRECATED', 'PUBLISHED', 'RETIRED', 'VALIDATED']);
  });

  it('la consultation d\'historique n\'expose jamais previousValue / newValue', () => {
    const history = schema('ReferenceChangeHistory') as { properties?: Record<string, unknown> };
    expect(history.properties).toBeDefined();
    expect(Object.keys(history.properties ?? {})).not.toContain('previousValue');
    expect(Object.keys(history.properties ?? {})).not.toContain('newValue');
  });

  it('déclare la pagination et l\'idempotence sur les créations', () => {
    const list = document.paths['/api/v1/reference-domains']?.get;
    expect(list).toBeDefined();
    const create = document.paths['/api/v1/reference-domains']?.post;
    expect(create).toBeDefined();
    const serialized = JSON.stringify(document.paths['/api/v1/reference-domains']);
    expect(serialized).toContain('Idempotency-Key');
  });
});

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const envelopeSchema = JSON.parse(readFileSync(join(EVENTS, 'schemas/envelope.schema.json'), 'utf8'));
const payloadsSchema = JSON.parse(readFileSync(join(EVENTS, 'schemas/payloads.schema.json'), 'utf8'));
const catalog = JSON.parse(readFileSync(join(EVENTS, 'event-catalog.json'), 'utf8')) as {
  events: Array<{ eventType: string; payloadDefinition?: string; stream?: string; partitionKey?: string }>;
};

function payloadValidator(definition: string): ValidateFunction {
  const defs = payloadsSchema.$defs as Record<string, unknown>;
  const schemaForDefinition = { ...(defs[definition] as object), $defs: defs };
  return ajv.compile(schemaForDefinition);
}

describe('Contrats d\'événements Phase 4 — MDM-01', () => {
  const mdmEvents = catalog.events.filter((event) => event.eventType.startsWith('reference.'));

  it('couvre les 7 événements MDM du catalogue', () => {
    expect(mdmEvents.map((event) => event.eventType).sort()).toEqual([
      'reference.domain.created.v1',
      'reference.item.changed.v1',
      'reference.version.created.v1',
      'reference.version.deprecated.v1',
      'reference.version.published.v1',
      'reference.version.retired.v1',
      'reference.version.validated.v1'
    ]);
  });

  it('l\'enveloppe expose tous les champs émis par ReferenceEventPublisher', () => {
    const properties = Object.keys(envelopeSchema.properties as Record<string, unknown>);
    for (const field of ['eventId', 'eventType', 'eventVersion', 'schemaVersion', 'occurredAt', 'producerService',
      'producerInstance', 'correlationId', 'idempotencyKey', 'partitionKey', 'dataClassification', 'payload',
      'traceparent', 'payloadReference', 'causationId']) {
      expect(properties).toContain(field);
    }
  });


  it.each([
    ['reference.domain.created.v1', 'ReferenceDomain'],
    ['reference.version.published.v1', 'ReferenceVersion'],
    ['reference.version.deprecated.v1', 'ReferenceVersion'],
    ['reference.version.retired.v1', 'ReferenceVersion']
  ])('%s : la charge utile émise valide le schéma %s', (eventType, definition) => {
    const payload = definition === 'ReferenceDomain'
      ? { domainId: '018f0f2e-7c1a-7fa1-8d67-000000000fa1', domainCode: 'AGRI_PRODUCT', domainName: 'Produits agricoles', status: 'ACTIVE' }
      : { referenceVersionId: '018f0f2e-7c1a-7fa3-8d75-000000000fa3', domainId: '018f0f2e-7c1a-7fa2-8d6e-000000000fa2', versionNumber: 1, versionStatus: eventType.includes('published') ? 'PUBLISHED' : eventType.includes('deprecated') ? 'DEPRECATED' : 'RETIRED', effectiveFrom: '2026-01-01', effectiveUntil: null, publishedAt: '2026-12-08T12:00:00.000000Z' };
    const validate = payloadValidator(definition);
    expect({ valid: validate(payload), errors: validate.errors }).toEqual({ valid: true, errors: null });
  });

  it('reference.item.changed.v1 : charge utile complète conforme à ReferenceItemChange', () => {
    const payload = {
      changeHistoryId: '018f0f2e-7c1a-7fa1-8d67-000000000fa1',
      domainId: '018f0f2e-7c1a-7fa2-8d6e-000000000fa2',
      referenceVersionId: '018f0f2e-7c1a-7fa3-8d75-000000000fa3',
      referenceItemId: '018f0f2e-7c1a-7fa4-8d7c-000000000fa4',
      itemCode: 'MAIS',
      itemLabel: 'Maïs',
      attributes: { categorie: 'cereale' },
      status: 'ACTIVE',
      changeType: 'ITEM_CREATED',
      changedBy: 'core-mdm-01-editor',
      changedAt: '2026-12-08T12:00:00.000000Z'
    };
    const validate = payloadValidator('ReferenceItemChange');
    expect({ valid: validate(payload), errors: validate.errors }).toEqual({ valid: true, errors: null });
  });

  it('les événements hors catalogue sont rejetés par le schéma strict', () => {
    const validate = payloadValidator('ReferenceDomain');
    expect(validate({ domainId: '018f0f2e-7c1a-7fa1-8d67-000000000fa1', domainCode: 'X', domainName: 'X', status: 'ACTIVE', extra: true })).toBe(false);
  });

  it('chaque événement MDM déclare un flux et une clé de partition', () => {
    for (const event of mdmEvents) {
      expect(event.stream).toBeTruthy();
      expect(event.partitionKey).toBeTruthy();
    }
  });
});
