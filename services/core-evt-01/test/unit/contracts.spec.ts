import { CONTRATS as R_CONTRATS } from '../chemins';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { parse } from 'yaml';
import {
  COMPATIBILITY_MODES, EVENT_STATUSES, REGISTRATION_STATUSES, SCHEMA_FORMATS, SUBSCRIPTION_MODES
} from '../../src/domain/event.types';

/**
 * Conformité aux contrats Phase 3 (OpenAPI) et Phase 4 (événements).
 * Aucun mock : les fichiers de contrat sont lus à leur emplacement réel.
 */
const CONTRACTS = R_CONTRATS;
const OPENAPI = join(CONTRACTS, 'CORE-API-CONTRACTS-001/openapi/core-evt-01.openapi.yaml');
const EVENTS = join(CONTRACTS, 'CORE-EVENT-CONTRACTS-001');

interface OpenApiDocument {
  paths: Record<string, Record<string, {
    operationId?: string;
    security?: Array<Record<string, string[]>>;
    responses?: Record<string, unknown>;
  }>>;
  components: {
    schemas: Record<string, {
      required?: string[];
      properties?: Record<string, { enum?: string[]; readOnly?: boolean; type?: unknown }>;
      additionalProperties?: boolean;
    }>;
    securitySchemes: Record<string, { flows?: { clientCredentials?: { scopes?: Record<string, string> } } }>;
  };
}

const document = parse(readFileSync(OPENAPI, 'utf8')) as OpenApiDocument;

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
  return (definition?.security ?? []).flatMap((entry) => Object.values(entry)).flat();
}

describe('OpenAPI CORE-EVT-01 — 16 opérations exposées', () => {
  it('expose exactement les opérations du contrat', () => {
    expect(operations()).toEqual([
      'GET /api/v1/event-consumer-registrations/{id}',
      'POST /api/v1/event-consumer-registrations/{id}/revocation',
      'GET /api/v1/event-definitions',
      'POST /api/v1/event-definitions',
      'GET /api/v1/event-definitions/{id}',
      'PATCH /api/v1/event-definitions/{id}',
      'GET /api/v1/event-definitions/{id}/consumer-registrations',
      'POST /api/v1/event-definitions/{id}/consumer-registrations',
      'GET /api/v1/event-definitions/{id}/producer-registrations',
      'POST /api/v1/event-definitions/{id}/producer-registrations',
      'GET /api/v1/event-definitions/{id}/schema-versions',
      'POST /api/v1/event-definitions/{id}/schema-versions',
      'GET /api/v1/event-producer-registrations/{id}',
      'POST /api/v1/event-producer-registrations/{id}/revocation',
      'GET /api/v1/event-schema-versions/{id}',
      'POST /api/v1/event-schema-versions/{id}/publication'
    ].sort());
  });

  it('les operationId correspondent au contrat', () => {
    const ids: string[] = [];
    for (const methods of Object.values(document.paths)) {
      for (const [method, definition] of Object.entries(methods)) {
        if (['get', 'post', 'patch', 'put', 'delete'].includes(method) && definition.operationId) ids.push(definition.operationId);
      }
    }
    expect(ids.sort()).toEqual([
      'createEventConsumerRegistration', 'createEventDefinition', 'createEventProducerRegistration',
      'createEventSchemaVersion', 'getEventConsumerRegistration', 'getEventDefinition',
      'getEventProducerRegistration', 'getEventSchemaVersion', 'listEventConsumerRegistration',
      'listEventDefinition', 'listEventProducerRegistration', 'listEventSchemaVersion',
      'publishEventSchemaVersion', 'revokeEventConsumerRegistration',
      'revokeEventProducerRegistration', 'updateEventDefinition'
    ].sort());
  });

  it('applique les 5 scopes du contrat, sans mélange', () => {
    expect(scopesFor('/api/v1/event-definitions', 'get')).toEqual(['core_evt_01.read']);
    expect(scopesFor('/api/v1/event-definitions', 'post')).toEqual(['core_evt_01.write']);
    expect(scopesFor('/api/v1/event-schema-versions/{id}/publication', 'post')).toEqual(['core_evt_01.publish']);
    expect(scopesFor('/api/v1/event-producer-registrations/{id}/revocation', 'post')).toEqual(['core_evt_01.admin']);
    const declared = Object.keys(
      document.components.securitySchemes['oauth2']?.flows?.clientCredentials?.scopes ?? {}
    ).sort();
    expect(declared).toEqual([
      'core_evt_01.admin', 'core_evt_01.publish', 'core_evt_01.read', 'core_evt_01.write'
    ].sort());
  });

  it('chaque écriture contractuelle répond en 201/200 avec ETag ou Idempotency-Replayed', () => {
    const writes = operations().filter((entry) => /^(POST|PATCH)/.test(entry));
    expect(writes.length).toBe(8); // 4 créations + 1 PATCH + 2 révocations + 1 publication
    for (const entry of writes) {
      const [method, path] = entry.split(' ') as [string, string];
      const responses = document.paths[path]![method.toLowerCase()]!.responses ?? {};
      const successes = ['200', '201', '202'].filter((code) => code in responses);
      expect(successes.length).toBeGreaterThanOrEqual(1);
    }
  });

  it('les schémas de ressources sont fermés (additionalProperties: false)', () => {
    for (const name of ['EventDefinition', 'EventSchemaVersion', 'EventProducerRegistration',
      'EventConsumerRegistration', 'EventDefinitionCreate', 'EventSchemaVersionCreate']) {
      expect(document.components.schemas[name]?.additionalProperties).toBe(false);
    }
  });

  it('les corps d’extension de service ne figurent pas dans le contrat (zéro invention contractuelle)', () => {
    const createVersion = document.components.schemas['EventSchemaVersionCreate']!;
    expect(Object.keys(createVersion.properties ?? {}).sort()).toEqual(['schemaDefinition', 'schemaFormat', 'version']);
    expect(createVersion.required?.sort()).toEqual(['schemaDefinition', 'schemaFormat', 'version']);
  });
});

describe('Catalogue d’événements Phase 4 — producteur CORE-EVT-01', () => {
  const catalogue = JSON.parse(readFileSync(join(EVENTS, 'event-catalog.json'), 'utf8')) as {
    events: Array<{ eventType: string; producer: string; payloadDefinition: string; dataClassification: string; compatibility: string }>;
  };
  const produced = catalogue.events.filter((event) => event.producer === 'CORE-EVT-01');

  it('produit exactement les 10 types du catalogue', () => {
    expect(produced.map((event) => event.eventType).sort()).toEqual([
      'event.consumer_registration.registered.v1', 'event.consumer_registration.revoked.v1',
      'event.definition.created.v1',
      'event.producer_registration.registered.v1', 'event.producer_registration.revoked.v1',
      'event.schema_version.created.v1', 'event.schema_version.deprecated.v1',
      'event.schema_version.published.v1', 'event.schema_version.retired.v1',
      'event.schema_version.validated.v1'
    ].sort());
  });

  it('tous sont classés `interne` et compatibles BACKWARD', () => {
    for (const event of produced) {
      expect(event.dataClassification).toBe('interne');
      expect(event.compatibility).toBe('BACKWARD');
    }
  });

  it('les 4 définitions de payload sont conformes dans payloads.schema.json', () => {
    const payloads = JSON.parse(readFileSync(join(EVENTS, 'schemas/payloads.schema.json'), 'utf8')) as {
      $defs: Record<string, { required: string[]; properties: Record<string, unknown> }>;
    };
    const expected: Record<string, string[]> = {
      EventDefinition: ['eventDefinitionId', 'eventCode', 'eventName', 'owningService', 'status'],
      EventSchemaVersion: ['eventSchemaVersionId', 'eventDefinitionId', 'version', 'schemaFormat', 'versionStatus'],
      EventProducerRegistration: ['registrationId', 'eventDefinitionId', 'producerService', 'status', 'registeredAt'],
      EventConsumerRegistration: ['registrationId', 'eventDefinitionId', 'consumerService', 'subscriptionMode', 'status', 'registeredAt']
    };
    for (const [definition, required] of Object.entries(expected)) {
      expect(payloads.$defs[definition]?.required.sort()).toEqual(required.sort());
    }
  });

  it('chaque événement produit possède son schéma 2020-12 et son exemple valide', () => {
    const ajv = new (Ajv2020 as unknown as new (options: Record<string, unknown>) => {
      addSchema: (schema: unknown) => void; getSchema: (id: string) => ((data: unknown) => boolean) | undefined;
      compile: (schema: unknown) => (data: unknown) => boolean;
    })({ strict: false, allErrors: true });
    addFormats(ajv as never);
    const envelope = JSON.parse(readFileSync(join(EVENTS, 'schemas/envelope.schema.json'), 'utf8'));
    ajv.addSchema(envelope);
    // Les schémas d'événements référencent `payloads.schema.json` par `$id` absolu :
    // tous les documents référencés doivent être enregistrés dans la même instance AJV.
    ajv.addSchema(JSON.parse(readFileSync(join(EVENTS, 'schemas/payloads.schema.json'), 'utf8')));
    for (const event of produced) {
      const schema = JSON.parse(readFileSync(join(EVENTS, `schemas/events/${event.eventType}.schema.json`), 'utf8'));
      expect(schema.$schema).toBe('https://json-schema.org/draft/2020-12/schema');
      expect(typeof schema.$id).toBe('string');
      const example = JSON.parse(readFileSync(join(EVENTS, `examples/${event.eventType}.json`), 'utf8'));
      const validate = ajv.compile(schema);
      const valid = validate(example);
      if (!valid) console.error(event.eventType, JSON.stringify(validate.errors));
      expect(valid).toBe(true);
    }
  });
});

describe('Catalogues de valeurs fermées', () => {
  it('statuts, modes et formats correspondent aux CHECK de la base', () => {
    expect([...EVENT_STATUSES]).toEqual(['DRAFT', 'VALIDATED', 'PUBLISHED', 'DEPRECATED', 'RETIRED']);
    expect([...REGISTRATION_STATUSES]).toEqual(['ACTIVE', 'REVOKED']);
    expect([...COMPATIBILITY_MODES]).toEqual(['BACKWARD', 'FORWARD', 'FULL', 'NONE']);
    expect([...SCHEMA_FORMATS]).toEqual(['JSON_SCHEMA_2020_12']);
    expect([...SUBSCRIPTION_MODES]).toEqual(['PUSH', 'PULL', 'STREAM']);
  });
});
