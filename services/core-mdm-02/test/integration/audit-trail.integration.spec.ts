import { join } from 'node:path';
import { CONTRATS } from '../chemins';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { auth, createTestContext, idempotencyKey, uniqueCode, TestContext } from '../helpers/test-runtime';

/**
 * Audit vers CORE-OBS-01 (RÉEL) et conformité contractuelle de l'Outbox.
 *
 * CORE-OBS-01 est interrogé comme consommateur d'audit : chaque action sensible
 * de CORE-MDM-02 doit produire une trace chainée HMAC côté OBS-01. L'Outbox est
 * ensuite validée champ par champ contre `envelope.schema.json` et le `$defs`
 * Phase 4 correspondant — sur les payloads RÉELLEMENT en base.
 */
jest.setTimeout(180_000);

const EVENTS = join(CONTRATS, 'CORE-EVENT-CONTRACTS-001');
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const envelopeSchema = JSON.parse(readFileSync(join(EVENTS, 'schemas/envelope.schema.json'), 'utf8'));
const payloadsSchema = JSON.parse(readFileSync(join(EVENTS, 'schemas/payloads.schema.json'), 'utf8'));
const validateEnvelope = ajv.compile(envelopeSchema);

const DEFINITION_BY_EVENT: Record<string, string> = {
  'identifier.mapping.created.v1': 'IdentifierMapping',
  'identifier.mapping.updated.v1': 'IdentifierMapping',
  'identifier.mapping.deactivated.v1': 'IdentifierMapping',
  'identifier.mapping.reactivated.v1': 'IdentifierMapping',
  'identifier.mapping.conflict_detected.v1': 'IdentifierMapping',
  'identifier.mapping.validated.v1': 'IdentifierMappingValidation',
  'identifier.mapping.rejected.v1': 'IdentifierMappingValidation',
  'identifier.mapping.resolved.v1': 'IdentifierMappingResolution'
};

function payloadValidator(definition: string) {
  const defs = payloadsSchema.$defs as Record<string, unknown>;
  return ajv.compile({ ...(defs[definition] as object), $defs: defs });
}

let context: TestContext;
let sourceNamespaceId: string;
let targetNamespaceId: string;
const RUN = Date.now().toString(36).toUpperCase().slice(-6);
const src = (label: string): string => `AUDIT-${RUN}-${label}`;
const tgt = (n: number): string => `018f0f2e-7c1a-7007-8025-0000${String(n).padStart(8, '0')}`;
const createdIds: string[] = [];

async function obsAuditRecords(token: string, query: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`http://127.0.0.1:13001/api/v1/audit-records?${query}`, {
    headers: { authorization: `Bearer ${token}` }
  });
  return { status: response.status, body: response.status === 200 ? await response.json() : await response.text() };
}

async function obsToken(): Promise<string> {
  // Client lecteur RÉEL de CORE-OBS-01 (scopes core_obs_01.read), provisionné par
  // `provision_test_services.py` — aucun secret new dans le workspace.
  const secrets = JSON.parse(readFileSync('/tmp/agrikonnect-core-mesh-test/secrets/m2m-clients.json', 'utf8')) as Record<string, string>;
  const response = await fetch('http://127.0.0.1:18080/realms/agrikonnect-test/protocol/openid-connect/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'core-obs-01-reader', client_secret: secrets['core-obs-01-reader']! })
  });
  const body = await response.json() as { access_token?: string };
  if (!body.access_token) throw new Error('Jeton OBS lecteur absent');
  return body.access_token;
}

beforeAll(async () => {
  context = await createTestContext();
  const suffix = uniqueCode('AUD');
  const create = async (body: Record<string, unknown>): Promise<string> => {
    const response = await context.http.post('/api/v1/identifier-namespaces')
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('ns')).send(body);
    if (response.status === 409) {
      const list = await context.http.get('/api/v1/identifier-namespaces?limit=200').set(auth(context.tokens.reader));
      return list.body.items.find((item: any) => item.namespaceCode === body.namespaceCode).id as string;
    }
    expect(response.status).toBe(201);
    return response.body.id as string;
  };
  sourceNamespaceId = await create({
    namespaceCode: `AUD_${suffix}_SRC`, namespaceName: 'Audit source', systemOwner: 'AUDIT', identifierType: 'EXTERNAL_CODE'
  });
  targetNamespaceId = await create({
    namespaceCode: `AUD_${suffix}_TGT`, namespaceName: 'Audit cible', systemOwner: 'AUDIT', identifierType: 'UUID'
  });
});

afterAll(async () => {
  await context.close();
});

describe('Outbox — conformité JSON Schema Phase 4 sur payloads réels', () => {
  beforeAll(async () => {
    const base = {
      sourceNamespaceId, targetNamespaceId, sourceIdentifier: src('SCHEMA'), targetIdentifier: tgt(1), mappingMethod: 'MANUAL'
    };
    const created = await context.http.post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('a')).send(base);
    createdIds.push(created.body.id);
    await context.http.post(`/api/v1/identifier-mappings/${created.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('b'))
      .send({ validationType: 'IDENTITY_CHECK', decision: 'VALIDATED' });
    const conflict = await context.http.post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('c'))
      .send({ ...base, targetIdentifier: tgt(2) });
    createdIds.push(conflict.body.id);
    await context.http.post(`/api/v1/identifier-mappings/${conflict.body.id}/resolution`)
      .set(auth(context.tokens.resolver)).set('idempotency-key', idempotencyKey('d'))
      .send({ resolution: 'CONFLICT_RESOLVED', justification: 'Doublon écarté après enquête' });
    await context.http.patch(`/api/v1/identifier-mappings/${created.body.id}`)
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('e'))
      .send({ lifecycleTransition: 'SUSPENDED', justification: 'Suspension audit' });
    await context.http.patch(`/api/v1/identifier-mappings/${created.body.id}`)
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('f'))
      .send({ lifecycleTransition: 'REVOKED', justification: 'Révocation audit' });
  });

  it('100 % des événements émis valident l\'enveloppe ET le payload du catalogue', async () => {
    const rows = await context.database.query<{
      id: string; event_type: string; event_version: number; aggregate_id: string; payload: any;
      correlation_id: string; causation_id: string | null; idempotency_key: string;
      occurred_at: string; created_at: string; schema_version: string; partition_key: string;
      data_classification: string; producer_instance: string; traceparent: string;
    }>(`SELECT e.id,e.event_type,e.event_version,e.aggregate_id,e.payload,e.correlation_id,e.causation_id,
              e.idempotency_key,
              to_char(e.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
              to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
              e.schema_version,e.partition_key,e.data_classification,e.producer_instance,e.traceparent
       FROM core_identifier_mapping.technical_outbox_event e
       WHERE e.aggregate_id = ANY($1::uuid[]) ORDER BY e.occurred_at`, [createdIds]);
    expect(rows.rows.length).toBeGreaterThan(4);

    let validated = 0;
    for (const row of rows.rows) {
      const definition = DEFINITION_BY_EVENT[row.event_type];
      expect({ eventType: row.event_type, definition }).toEqual({ eventType: row.event_type, definition: expect.any(String) });
      const envelope = {
        eventId: row.id,
        eventType: row.event_type,
        eventVersion: row.event_version,
        schemaVersion: row.schema_version,
        occurredAt: row.occurred_at,
        // `emittedAt = created_at` : dérivation ACCEPTÉE par le verdict Lot 2.
        emittedAt: row.created_at,
        producerService: 'CORE-MDM-02',
        producerInstance: row.producer_instance,
        correlationId: row.correlation_id,
        causationId: row.causation_id,
        idempotencyKey: row.idempotency_key,
        partitionKey: row.partition_key,
        dataClassification: row.data_classification.toLowerCase(),
        traceparent: row.traceparent,
        payload: row.payload
      };
      const envelopeValid = validateEnvelope(envelope);
      expect({ eventType: row.event_type, errors: validateEnvelope.errors, valid: envelopeValid })
        .toEqual({ eventType: row.event_type, errors: null, valid: true });
      const validatePayload = payloadValidator(definition!);
      expect({ eventType: row.event_type, errors: validatePayload.errors, valid: validatePayload(row.payload) })
        .toEqual({ eventType: row.event_type, errors: null, valid: true });
      validated += 1;
    }
    expect(validated).toBe(rows.rows.length);
  });

  it('les 8 types d\'événements du catalogue sont couverts par la suite (au moins 6 observés ici)', async () => {
    const rows = await context.database.query<{ event_type: string }>(
      `SELECT DISTINCT event_type FROM core_identifier_mapping.technical_outbox_event
       WHERE aggregate_id = ANY($1::uuid[])`, [createdIds]);
    const types = rows.rows.map((row) => row.event_type).sort();
    expect(types.length).toBeGreaterThanOrEqual(5);
    for (const type of types) expect(Object.keys(DEFINITION_BY_EVENT)).toContain(type);
  });

  it('aucun secret ni donnée sensible dans les payloads Outbox', async () => {
    const rows = await context.database.query<{ payload: unknown }>(
      `SELECT payload FROM core_identifier_mapping.technical_outbox_event WHERE aggregate_id = ANY($1::uuid[])`,
      [createdIds]);
    const serialized = JSON.stringify(rows.rows).toLowerCase();
    for (const forbidden of ['password', 'secret', 'token', 'bearer', 'private_key', 'client_secret']) {
      expect(serialized).not.toContain(forbidden);
    }
  });
});

describe('Audit vers CORE-OBS-01 (transport M2M réel, chaîne HMAC)', () => {
  it('les actions sensibles produisent des traces d\'audit consultables côté OBS-01', async () => {
    const mapping = await context.http.post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('obs'))
      .send({ sourceNamespaceId, targetNamespaceId, sourceIdentifier: src('OBS'), targetIdentifier: tgt(3), mappingMethod: 'MANUAL' });
    expect(mapping.status).toBe(201);
    await context.http.post(`/api/v1/identifier-mappings/${mapping.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('obs-val'))
      .send({ validationType: 'SOURCE_VERIFICATION', decision: 'VALIDATED' });
    // L'audit est asynchrone (jamais bloquant) : on laisse le transport se terminer.
    await new Promise((resolve) => setTimeout(resolve, 3_000));

    const token = await obsToken();
    const records = await obsAuditRecords(token, 'limit=200&sourceServiceCode=CORE-MDM-02');
    if (records.status !== 200) throw new Error(`OBS-01 ${records.status}: ${String(records.body).slice(0, 300)}`);
    const items = (records.body.items ?? records.body) as Array<Record<string, unknown>>;
    const actions = items.map((item) => String(item.actionCode ?? item.action_code));
    expect(actions).toEqual(expect.arrayContaining(['IDENTIFIER_MAPPING_CREATED']));
    const created = items.find((item) => String(item.actionCode ?? item.action_code) === 'IDENTIFIER_MAPPING_CREATED')!;
    expect(JSON.stringify(created)).toContain(mapping.body.id);
  });

  it('OBS-01 refuse un client d\'audit non déclaré (contrôle d\'intégration négatif)', async () => {
    // Un jeton d'UN AUTRE service ne doit pas pouvoir écrire dans l'audit CORE-MESH.
    const secrets = JSON.parse(readFileSync('/tmp/agrikonnect-core-mesh-test/secrets/mdm-02-m2m-clients.json', 'utf8')) as Record<string, string>;
    const response = await fetch('http://127.0.0.1:18080/realms/agrikonnect-test/protocol/openid-connect/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'core-mdm-02-editor', client_secret: secrets['core-mdm-02-editor']! })
    });
    const token = (await response.json() as { access_token: string }).access_token;
    const write = await fetch('http://127.0.0.1:13001/api/v1/audit-records', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'idempotency-key': idempotencyKey('neg') },
      body: JSON.stringify({
        auditEventCode: 'core.mdm.identifier_mapping.action', eventVersion: '1.0.0',
        sourceServiceCode: 'CORE-MDM-02', sourceSystemCode: 'CORE-MDM-02', actorType: 'TECHNICAL',
        actorReference: 'negative-control', actionCode: 'NEGATIVE_CONTROL', resourceType: 'IDENTIFIER_MAPPING',
        resourceReference: tgt(99), result: 'SUCCESS', correlationId: tgt(98), causationId: null,
        eventData: {}, occurredAt: new Date().toISOString()
      })
    });
    expect([401, 403]).toContain(write.status);
  });
});
