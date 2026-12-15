import { createTestContext, auth, demoSchema, idempotencyKey, TestContext, uniqueEventCode } from '../helpers/test-runtime';

/**
 * CORE-EVT-01 — validation de payload (D09/D10), isolation du schéma,
 * atomicité de l'Outbox et résilience transactionnelle.
 */
describe('CORE-EVT-01 — payload, isolation et atomicité (services réels)', () => {
  let context: TestContext;
  let definitionId: string;

  beforeAll(async () => {
    context = await createTestContext();
  }, 600000);

  afterAll(async () => {
    await context.close();
  });

  describe('Validation de payload contre la version publiée (D09/D10)', () => {
    beforeAll(async () => {
      const definition = await context.http
        .post('/api/v1/event-definitions')
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('pl-def'))
        .send({ eventCode: uniqueEventCode('payload', 'created'), eventName: 'Payload de test', owningService: 'CORE-EVT-01' });
      definitionId = definition.body.id;
    }, 60000);

    it('refuse de valider un payload quand aucune version n’est publiée (409)', async () => {
      await expect(context.app.get(require('../../src/registry/schema-version.service').SchemaVersionService)
        .validatePayload(definitionId, { entityId: '01920000-0000-7000-8000-000000000001' }))
        .rejects.toMatchObject({ code: 'NO_PUBLISHED_SCHEMA', statusCode: 409 });
    }, 60000);

    it('après publication, accepte un payload conforme et rejette un payload non conforme', async () => {
      const version = await context.http
        .post(`/api/v1/event-definitions/${definitionId}/schema-versions`)
        .set(auth(context.tokens.editorPublisher))
        .set('idempotency-key', idempotencyKey('pl-v1'))
        .send({ version: '1.0.0', schemaFormat: 'JSON_SCHEMA_2020_12', schemaDefinition: demoSchema() });
      await context.http
        .post(`/api/v1/event-schema-versions/${version.body.id}/transition`)
        .set(auth(context.tokens.validator))
        .set('idempotency-key', idempotencyKey('pl-val'))
        .send({ target: 'VALIDATED' });
      await context.http
        .post(`/api/v1/event-schema-versions/${version.body.id}/publication`)
        .set(auth(context.tokens.publisher))
        .set('idempotency-key', idempotencyKey('pl-pub'))
        .send({ reason: 'Prêt' });

      const service = context.app.get(require('../../src/registry/schema-version.service').SchemaVersionService);

      const good = await service.validatePayload(definitionId, {
        entityId: '01920000-0000-7000-8000-000000000001', label: 'conforme'
      });
      expect(good.valid).toBe(true);
      expect(good.version).toBe('1.0.0');
      expect(good.errors).toEqual([]);

      const missingRequired = await service.validatePayload(definitionId, { label: 'sans identifiant' });
      expect(missingRequired.valid).toBe(false);
      expect(missingRequired.errors.join(' ')).toMatch(/entityId|required/i);

      const wrongType = await service.validatePayload(definitionId, { entityId: 42 });
      expect(wrongType.valid).toBe(false);
      expect(wrongType.errors.join(' ')).toMatch(/string|type/i);

      const extraProperty = await service.validatePayload(definitionId, {
        entityId: '01920000-0000-7000-8000-000000000001', inconnu: true
      });
      expect(extraProperty.valid).toBe(false); // additionalProperties: false
    }, 90000);

    it('valide contre la version ACTIVE la plus récente après une nouvelle publication', async () => {
      const version = await context.http
        .post(`/api/v1/event-definitions/${definitionId}/schema-versions`)
        .set(auth(context.tokens.editorPublisher))
        .set('idempotency-key', idempotencyKey('pl-v11'))
        .send({
          version: '1.1.0', schemaFormat: 'JSON_SCHEMA_2020_12',
          schemaDefinition: demoSchema({ tenantId: { type: 'string', format: 'uuid' } })
        });
      expect(version.status).toBe(201);
      await context.http
        .post(`/api/v1/event-schema-versions/${version.body.id}/transition`)
        .set(auth(context.tokens.validator))
        .set('idempotency-key', idempotencyKey('pl-val11'))
        .send({ target: 'VALIDATED' });
      const published = await context.http
        .post(`/api/v1/event-schema-versions/${version.body.id}/publication`)
        .set(auth(context.tokens.publisher))
        .set('idempotency-key', idempotencyKey('pl-pub11'))
        .send({ reason: 'Ajout tenantId optionnel' });
      expect(published.status).toBe(200);
      expect(published.body.isActive).toBe(true);

      const service = context.app.get(require('../../src/registry/schema-version.service').SchemaVersionService);
      const outcome = await service.validatePayload(definitionId, {
        entityId: '01920000-0000-7000-8000-000000000001', tenantId: '01920000-0000-7000-8000-0000000000ab'
      });
      expect(outcome.valid).toBe(true);
      expect(outcome.version).toBe('1.1.0');

      // Une seule version ACTIVE par définition (index partiel Étape D).
      const actives = await context.database.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM core_event_registry.event_schema_version
          WHERE event_definition_id=$1 AND is_active`, [definitionId]);
      expect(Number(actives.rows[0]!.n)).toBe(1);
    }, 120000);
  });

  describe('Isolation du schéma et permissions (Étape D)', () => {
    it('les tables métier vivent exclusivement dans core_event_registry', async () => {
      const tables = await context.database.query<{ table_schema: string; n: string }>(
        `SELECT table_schema, count(*)::text AS n FROM information_schema.tables
          WHERE table_name IN ('event_definition','event_schema_version','event_producer_registration',
                               'event_consumer_registration','technical_outbox_event','technical_idempotency_record')
          GROUP BY table_schema ORDER BY table_schema`);
      expect(tables.rows).toEqual([{ table_schema: 'core_event_registry', n: '6' }]);
    });

    it('le rôle applicatif n’a aucun privilège hors de son schéma', async () => {
      const cross = await context.database.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM information_schema.table_privileges
          WHERE grantee LIKE 'core_evt_01%' AND table_schema <> 'core_event_registry'`);
      expect(Number(cross.rows[0]!.n)).toBe(0);
    });

    it('le rôle applicatif ne peut pas supprimer une version (aucun DELETE métier)', async () => {
      const privileges = await context.database.query<{ privilege_type: string }>(
        `SELECT privilege_type FROM information_schema.table_privileges
          WHERE grantee LIKE 'core_evt_01%' AND table_name='event_schema_version' ORDER BY privilege_type`);
      const types = privileges.rows.map((row) => row.privilege_type);
      expect(types).not.toContain('DELETE');
      expect(types).toEqual(expect.arrayContaining(['SELECT', 'INSERT', 'UPDATE']));
    });

    it('recherche_path est épinglé sur le seul schéma du service', async () => {
      const result = await context.database.query<{ setting: string }>(
        `SELECT current_setting('search_path') AS setting`);
      expect(result.rows[0]!.setting).toContain('core_event_registry');
      expect(result.rows[0]!.setting).not.toContain('public,');
    });
  });

  describe('Atomicité de l’Outbox', () => {
    it('tout événement Outbox référence un agrégat existant (aucune ligne orpheline)', async () => {
      const orphans = await context.database.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM core_event_registry.technical_outbox_event o
          WHERE (o.event_type LIKE 'event.schema_version.%'
                 AND NOT EXISTS (SELECT 1 FROM core_event_registry.event_schema_version v WHERE v.id = o.aggregate_id))
             OR (o.event_type LIKE 'event.definition.%'
                 AND NOT EXISTS (SELECT 1 FROM core_event_registry.event_definition d WHERE d.id = o.aggregate_id))`);
      expect(Number(orphans.rows[0]!.n)).toBe(0);
    });

    it('chaque événement porte corrélation, cause et schéma d’enveloppe v1', async () => {
      const rows = await context.database.query<{
        n: string; corr: string; schema_version: string; payload: string;
      }>(
        `SELECT count(*)::text AS n,
                count(*) FILTER (WHERE correlation_id IS NULL)::text AS corr,
                count(DISTINCT schema_version)::text AS schema_version,
                min(payload::text) AS payload
           FROM core_event_registry.technical_outbox_event`);
      expect(Number(rows.rows[0]!.corr)).toBe(0);
      expect(Number(rows.rows[0]!.schema_version)).toBe(1);
      expect(rows.rows[0]!.payload).toContain('eventDefinitionId');
    });

    it('une écriture refusée ne laisse AUCUNE trace (ni ligne métier, ni Outbox)', async () => {
      const before = await context.database.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM core_event_registry.technical_outbox_event`);
      const refusal = await context.http
        .post('/api/v1/event-definitions')
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('atomic'))
        .send({ eventCode: 'Code.Invalide', eventName: 'x', owningService: 'CORE-EVT-01' }); // 400
      expect(refusal.status).toBe(400);
      const after = await context.database.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM core_event_registry.technical_outbox_event`);
      expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
    });

    it('un conflit de code dupliqué ne produit pas d’événement (rollback complet)', async () => {
      const code = uniqueEventCode('rollback', 'created');
      const first = await context.http
        .post('/api/v1/event-definitions')
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('rb1'))
        .send({ eventCode: code, eventName: 'Original', owningService: 'CORE-EVT-01' });
      expect(first.status).toBe(201);
      const before = await context.database.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM core_event_registry.technical_outbox_event WHERE aggregate_id=$1`, [first.body.id]);
      const dup = await context.http
        .post('/api/v1/event-definitions')
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('rb2'))
        .send({ eventCode: code, eventName: 'Doublon', owningService: 'CORE-EVT-01' });
      expect(dup.status).toBe(409);
      const after = await context.database.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM core_event_registry.technical_outbox_event WHERE aggregate_id=$1`, [first.body.id]);
      expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
      expect(Number(after.rows[0]!.n)).toBe(1); // uniquement definition.created
    });
  });

  describe('Sondes de santé et métriques du service', () => {
    it('/health/live et /health/ready reflètent l’état réel des dépendances', async () => {
      const live = await context.http.get('/health/live');
      expect(live.status).toBe(200);
      const ready = await context.http.get('/health/ready');
      expect([200, 503]).toContain(ready.status);
      expect(ready.body).toHaveProperty('checks');
      expect(Object.keys(ready.body.checks ?? {})).toEqual(
        expect.arrayContaining(['postgresql', 'vault', 'redis'])
      );
    });

    it('/metrics expose les compteurs Prometheus du registre', async () => {
      const response = await context.http.get('/metrics');
      expect(response.status).toBe(200);
      expect(response.text).toMatch(/core_http_requests_total|core_evt_01_|process_cpu/);
    }, 60000);
  });
});
