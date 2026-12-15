import { join } from 'node:path';
import { auth, createTestContext, idempotencyKey, uniqueCode, TestContext } from '../helpers/test-runtime';

/**
 * Intégration d'infrastructure RÉELLE :
 *  - idempotence REST durable (technical_idempotency_record, V002) ;
 *  - atomicité Outbox : mutation ⇔ lignes d'événements (aucun orphelin) ;
 *  - isolation SQL : `DatabaseService.assertOwnSchema` + privilèges runtime ;
 *  - Vault KV v2 (81 paramètres, aucun secret en workspace), Redis, OIDC réel ;
 *  - enveloppe Outbox conforme au catalogue Phase 4.
 */
jest.setTimeout(120_000);

let context: TestContext;
let sourceNamespaceId: string;
let targetNamespaceId: string;

const RUN = Date.now().toString(36).toUpperCase().slice(-6);
const src = (label: string): string => `INFRA-${RUN}-${label}`;
const tgt = (n: number): string => `018f0f2e-7c1a-7006-8024-0000${String(n).padStart(8, '0')}`;

beforeAll(async () => {
  context = await createTestContext();
  const suffix = uniqueCode('INFRA');
  const create = async (body: Record<string, unknown>): Promise<string> => {
    const response = await context.http
      .post('/api/v1/identifier-namespaces')
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('ns'))
      .send(body);
    if (response.status === 409) {
      const list = await context.http.get('/api/v1/identifier-namespaces?limit=200').set(auth(context.tokens.reader));
      return list.body.items.find((item: any) => item.namespaceCode === body.namespaceCode).id as string;
    }
    expect(response.status).toBe(201);
    return response.body.id as string;
  };
  sourceNamespaceId = await create({
    namespaceCode: `INFRA_${suffix}_SRC`, namespaceName: 'Source infra', systemOwner: 'INFRA',
    identifierType: 'EXTERNAL_CODE'
  });
  targetNamespaceId = await create({
    namespaceCode: `INFRA_${suffix}_TGT`, namespaceName: 'Cible infra', systemOwner: 'INFRA',
    identifierType: 'UUID'
  });
});

afterAll(async () => {
  await context.close();
});

describe('Idempotence REST durable (V002 technical_idempotency_record)', () => {
  it('rejoue à l\'identique sans créer de doublon métier', async () => {
    const key = idempotencyKey('idem-replay');
    const body = {
      sourceNamespaceId, targetNamespaceId,
      sourceIdentifier: src('REPLAY'), targetIdentifier: tgt(1), mappingMethod: 'MANUAL'
    };
    const first = await context.http.post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.editor)).set('idempotency-key', key).send(body);
    expect(first.status).toBe(201);
    const second = await context.http.post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.editor)).set('idempotency-key', key).send(body);
    expect([200, 201]).toContain(second.status);
    expect(second.body.id).toBe(first.body.id);
    // En-tête contractuel : la 1re réponse n'est pas un rejeu, la 2e l'est.
    expect(String(first.headers['idempotency-replayed'])).toBe('false');
    expect(String(second.headers['idempotency-replayed'])).toBe('true');

    const records = await context.database.query<{ record_state: string; response_status: number }>(
      `SELECT record_state,response_status FROM core_identifier_mapping.technical_idempotency_record
       WHERE idempotency_key=$1`, [key]);
    expect(records.rows).toHaveLength(1);
    expect(records.rows[0]!.record_state).toBe('SUCCEEDED');
    expect(records.rows[0]!.response_status).toBe(201);

    const mappings = await context.database.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM core_identifier_mapping.identifier_mapping WHERE source_identifier=$1`,
      [src('REPLAY')]);
    expect(mappings.rows[0]!.count).toBe('1');
  });

  it('refuse la réutilisation d\'une clé avec un contenu différent (409)', async () => {
    const key = idempotencyKey('idem-conflict');
    const base = {
      sourceNamespaceId, targetNamespaceId, sourceIdentifier: src('CONFLICT'),
      targetIdentifier: tgt(2), mappingMethod: 'MANUAL'
    };
    const first = await context.http.post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.editor)).set('idempotency-key', key).send(base);
    expect(first.status).toBe(201);
    const conflict = await context.http.post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.editor)).set('idempotency-key', key)
      .send({ ...base, targetIdentifier: tgt(3) });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('exige l\'en-tête Idempotency-Key sur les écritures (400)', async () => {
    const response = await context.http.post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.editor))
      .send({ sourceNamespaceId, targetNamespaceId, sourceIdentifier: src('NOKEY'), targetIdentifier: tgt(4), mappingMethod: 'MANUAL' });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_FAILED');
  });
});

describe('Atomicité Outbox (D12) et enveloppe contractuelle', () => {
  it('chaque mapping possède au moins un événement Outbox, et chaque événement a son agrégat', async () => {
    const orphans = await context.database.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM core_identifier_mapping.technical_outbox_event e
       LEFT JOIN core_identifier_mapping.identifier_mapping m ON m.id = e.aggregate_id
       WHERE e.aggregate_type='IDENTIFIER_MAPPING' AND m.id IS NULL`);
    expect(orphans.rows[0]!.count).toBe('0');

    const withoutEvent = await context.database.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM core_identifier_mapping.identifier_mapping m
       WHERE NOT EXISTS (SELECT 1 FROM core_identifier_mapping.technical_outbox_event e
                         WHERE e.aggregate_id=m.id AND e.event_type='identifier.mapping.created.v1')`);
    expect(withoutEvent.rows[0]!.count).toBe('0');
  });

  it('l\'enveloppe Outbox porte schemaVersion/partitionKey/classification/producer/traceparent', async () => {
    const rows = await context.database.query<{
      event_type: string; schema_version: string; partition_key: string; data_classification: string;
      producer_instance: string; traceparent: string; payload: any; idempotency_key: string;
    }>(`SELECT e.event_type,e.schema_version,e.partition_key,e.data_classification,e.producer_instance,
               e.traceparent,e.payload,e.idempotency_key
        FROM core_identifier_mapping.technical_outbox_event e
        JOIN core_identifier_mapping.identifier_mapping m ON m.id=e.aggregate_id
        WHERE m.source_identifier LIKE $1 ORDER BY e.occurred_at`, [`INFRA-${RUN}-%`]);
    expect(rows.rows.length).toBeGreaterThan(0);
    for (const row of rows.rows) {
      expect(row.schema_version).toBe('1.0.0');
      expect(row.partition_key).toMatch(/^[0-9a-f-]{36}$/);
      expect(row.data_classification).toBe('CONFIDENTIEL');
      expect(row.producer_instance).toContain('CORE-MDM-02');
      expect(row.traceparent).toMatch(/^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/);
      expect(row.payload.mappingId).toBe(row.partition_key);
      expect(row.idempotency_key.length).toBeGreaterThan(10);
    }
  });

  it('les événements émis couvrent le catalogue (created + validated après décision)', async () => {
    const created = await context.http.post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('evt'))
      .send({ sourceNamespaceId, targetNamespaceId, sourceIdentifier: src('EVT'), targetIdentifier: tgt(5), mappingMethod: 'MANUAL' });
    expect(created.status).toBe(201);
    await context.http.post(`/api/v1/identifier-mappings/${created.body.id}/validations`)
      .set(auth(context.tokens.validator)).set('idempotency-key', idempotencyKey('evt-val'))
      .send({ validationType: 'SOURCE_VERIFICATION', decision: 'VALIDATED' });
    const events = await context.database.query<{ event_type: string }>(
      `SELECT event_type FROM core_identifier_mapping.technical_outbox_event
       WHERE aggregate_id=$1 ORDER BY occurred_at`, [created.body.id]);
    expect(events.rows.map((row) => row.event_type)).toEqual([
      'identifier.mapping.created.v1', 'identifier.mapping.validated.v1'
    ]);
  });

  it('une erreur métier ne laisse NI ligne Outbox NI mapping (rollback complet)', async () => {
    const before = await context.database.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM core_identifier_mapping.technical_outbox_event`);
    const rejected = await context.http.post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('rollback'))
      .send({ sourceNamespaceId: '018f0f2e-0000-7000-8000-000000000000', targetNamespaceId,
        sourceIdentifier: src('ROLLBACK'), targetIdentifier: tgt(6), mappingMethod: 'MANUAL' });
    expect(rejected.status).toBe(422);
    const after = await context.database.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM core_identifier_mapping.technical_outbox_event`);
    expect(after.rows[0]!.count).toBe(before.rows[0]!.count);
  });
});

describe('Isolation SQL et privilèges runtime (pas d\'accès croisé V1–V10)', () => {
  it('le pool du service refuse toute référence à un schéma étranger', () => {
    expect(() => context.database.assertOwnSchema('SELECT * FROM core_reference_data.reference_domain')).toThrow();
    expect(() => context.database.assertOwnSchema('SELECT * FROM core_audit_event.audit_record')).toThrow();
    expect(() => context.database.assertOwnSchema('SELECT * FROM public.anything')).toThrow();
    expect(() => context.database.assertOwnSchema(
      'SELECT * FROM core_identifier_mapping.identifier_mapping')).not.toThrow();
  });

  it('la connexion runtime ne PEUT PAS lire les tables des autres schémas (privilèges PG réels)', async () => {
    await expect(context.database.query('SELECT count(*) FROM core_reference_data.reference_domain')).rejects.toThrow();
    await expect(context.database.query('SELECT count(*) FROM core_audit_event.audit_record')).rejects.toThrow();
  });

  it('la connexion runtime n\'a aucun droit DELETE ni UPDATE sur les tables append-only', async () => {
    const created = await context.http.post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.editor)).set('idempotency-key', idempotencyKey('priv'))
      .send({ sourceNamespaceId, targetNamespaceId, sourceIdentifier: src('PRIV'), targetIdentifier: tgt(7), mappingMethod: 'MANUAL' });
    await expect(context.database.query(
      'DELETE FROM core_identifier_mapping.identifier_mapping WHERE id=$1', [created.body.id])).rejects.toThrow();
    await expect(context.database.query(
      'UPDATE core_identifier_mapping.identifier_mapping_history SET actor_reference=$2 WHERE mapping_id=$1',
      [created.body.id, 'x'])).rejects.toThrow();
    // UPDATE autorisé sur identifier_mapping (cycle de vie) : le privilège existe.
    const privileges = await context.database.query<{ has_update: boolean; has_delete: boolean }>(
      `SELECT has_table_privilege(current_user,'core_identifier_mapping.identifier_mapping','UPDATE') AS has_update,
              has_table_privilege(current_user,'core_identifier_mapping.identifier_mapping','DELETE') AS has_delete`);
    expect(privileges.rows[0]).toEqual({ has_update: true, has_delete: false });
  });

  it('le search_path de la session est bien confiné au schéma propriétaire', async () => {
    const result = await context.database.query<{ schema: string }>(
      `SELECT current_setting('search_path') AS schema`);
    expect(result.rows[0]!.schema).toContain('core_identifier_mapping');
    expect(result.rows[0]!.schema).not.toContain('public');
  });
});

describe('Vault KV v2, OIDC et Redis (services réels)', () => {
  it('Vault expose les 81 paramètres externes (+ addenda isolés) et le credential DB est résolu par Vault', async () => {
    const parameters = await context.vault.readKvV2('agrikonnect/test/core-mesh/config');
    // Catalogue de base : 81 paramètres approuvés. Les lots ultérieurs ont ajouté
    // des clés ADDITIVES ISOLÉES (ex. `core.relay.collect_interval` pour le relais
    // d'outbox, lot 5) : elles ne modifient aucune des 81 clés d'origine.
    const catalogue = JSON.parse(
      require('node:fs').readFileSync(join(__dirname, '../../../../infra/config/81-parameters.json'), 'utf8')
    ) as { parameters: Array<{ key: string }> };
    const approved = new Set(catalogue.parameters.map((entry) => entry.key));
    expect(approved.size).toBe(81);
    // Les 81 clés du catalogue sont TOUTES présentes, sans exception.
    // `toHaveProperty` traite les points comme un chemin : on indexe directement.
    for (const key of approved) expect(parameters[key]).toBeDefined();
    // Aucune clé hors catalogue n'est une clé du catalogue renommée : les clés
    // supplémentaires sont documentées comme addenda du lot qui les a introduites.
    const additive = Object.keys(parameters).filter((key) => !approved.has(key));
    expect(additive).toEqual(['core.relay.collect_interval']);
    const runtime = await context.vault.readKvV2('agrikonnect/test/core-mdm-02/runtime-db');
    expect(runtime.username).toBe('core_mdm_02_runtime');
    expect(typeof runtime.password).toBe('string');
  });

  it('Redis répond au ping (dépendance de readiness)', async () => {
    expect(await context.redis.ping()).toBe(true);
  });

  it('sans jeton → 401 ; avec un jeton de scope insuffisant → 403 (Keycloak réel)', async () => {
    const anonymous = await context.http.get('/api/v1/identifier-mappings');
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.code).toBe('UNAUTHENTICATED');
    const forbidden = await context.http.post('/api/v1/identifier-mappings')
      .set(auth(context.tokens.reader)).set('idempotency-key', idempotencyKey('403'))
      .send({ sourceNamespaceId, targetNamespaceId, sourceIdentifier: src('F403'), targetIdentifier: tgt(8), mappingMethod: 'MANUAL' });
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.code).toBe('FORBIDDEN');
  });

  it('un jeton forgé (signature invalide) est rejeté (401)', async () => {
    const forged = `${Buffer.from('{"alg":"RS256","typ":"JWT"}').toString('base64url')}.` +
      `${Buffer.from(JSON.stringify({ sub: 'x', aud: 'core-mdm-02', iss: 'http://127.0.0.1:18080/realms/agrikonnect-test', exp: 9_999_999_999, iat: 1, azp: 'core-mdm-02-editor', scope: 'core_mdm_02.read' })).toString('base64url')}.` +
      `${'A'.repeat(342)}`;
    const response = await context.http.get('/api/v1/identifier-mappings').set(auth(forged));
    expect(response.status).toBe(401);
  });

  it('readiness : PG/Vault/Redis UP et configuration dérivée des paramètres externes', async () => {
    const ready = await context.http.get('/health/ready');
    expect(ready.status).toBe(200);
    expect(ready.body.checks.postgresql.status).toBe('UP');
    expect(ready.body.checks.vault.status).toBe('UP');
    expect(ready.body.checks.redis.status).toBe('UP');
    expect(ready.body.configuration.conflictTargetBusinessDays).toBe(5);
    expect(ready.body.configuration.importMaxRows).toBe(50_000);
    expect(ready.body.configuration.pagination).toEqual({ defaultLimit: 50, maxLimit: 200 });
  });

  it('métriques Prometheus exposées après trafic', async () => {
    await context.http.get('/api/v1/identifier-mappings?limit=1').set(auth(context.tokens.reader));
    const metrics = await context.http.get('/metrics');
    expect(metrics.status).toBe(200);
    expect(metrics.text).toContain('core_http_requests_total');
  });
});
