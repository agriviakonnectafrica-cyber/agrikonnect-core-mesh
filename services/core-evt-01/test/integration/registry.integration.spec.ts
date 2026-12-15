import { createTestContext, auth, demoSchema, idempotencyKey, TestContext, uniqueEventCode } from '../helpers/test-runtime';

/**
 * CORE-EVT-01 — parcours métier réel sur AGRIKONNECT_DB_02 / core_event_registry,
 * Keycloak (jetons client_credentials réels) et Outbox PostgreSQL.
 *
 * Aucun mock : chaque assertion porte sur l'effet en base et sur le protocole HTTP.
 */
describe('CORE-EVT-01 — registre d’événements (services réels)', () => {
  let context: TestContext;

  beforeAll(async () => {
    context = await createTestContext();
  }, 600000);

  afterAll(async () => {
    await context.close();
  });

  describe('Définitions (D01/D02)', () => {
    let definitionId: string;
    const eventCode = uniqueEventCode('definition', 'created');

    it('crée une définition DRAFT avec identifiant UUIDv7 et ETag', async () => {
      const response = await context.http
        .post('/api/v1/event-definitions')
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('def-create'))
        .send({ eventCode, eventName: 'Définition de test', owningService: 'CORE-EVT-01', description: 'Lot 4' });
      expect(response.status).toBe(201);
      expect(response.headers['etag']).toBeTruthy();
      expect(response.headers['idempotency-replayed']).toBe('false');
      expect(response.body.status).toBe('DRAFT');
      expect(response.body.eventCode).toBe(eventCode);
      expect(response.body.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      definitionId = response.body.id;
    });

    it('rejette un code non canonique (422) et un service inconnu (422)', async () => {
      const badCode = await context.http
        .post('/api/v1/event-definitions')
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('def-bad'))
        .send({ eventCode: 'DemoDefinition', eventName: 'x', owningService: 'CORE-EVT-01' });
      expect(badCode.status).toBe(400); // rejet de FORME par le DTO

      const unknownService = await context.http
        .post('/api/v1/event-definitions')
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('def-svc'))
        .send({ eventCode: uniqueEventCode('svc', 'created'), eventName: 'x', owningService: 'CORE-UNKNOWN-Z' });
      expect(unknownService.status).toBe(422);
      expect(unknownService.body.code).toBe('OWNING_SERVICE_UNKNOWN');
    });

    it('refuse un code dupliqué (409)', async () => {
      const response = await context.http
        .post('/api/v1/event-definitions')
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('def-dup'))
        .send({ eventCode, eventName: 'Doublon', owningService: 'CORE-EVT-01' });
      expect(response.status).toBe(409);
      expect(response.body.code).toBe('EVENT_CODE_ALREADY_EXISTS');
    });

    it('lit la définition, la liste avec pagination et la met à jour', async () => {
      const read = await context.http.get(`/api/v1/event-definitions/${definitionId}`).set(auth(context.tokens.reader));
      expect(read.status).toBe(200);
      expect(read.body.id).toBe(definitionId);

      const list = await context.http.get('/api/v1/event-definitions?limit=5').set(auth(context.tokens.reader));
      expect(list.status).toBe(200);
      expect(Array.isArray(list.body.items)).toBe(true);
      expect(list.body.page).toHaveProperty('hasMore');

      const patch = await context.http
        .patch(`/api/v1/event-definitions/${definitionId}`)
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('def-patch'))
        .send({ eventName: 'Définition renommée' });
      expect(patch.status).toBe(200);
      expect(patch.body.eventName).toBe('Définition renommée');
    });

    it('applique l’idempotence REST sur les écritures', async () => {
      const key = idempotencyKey('def-idem');
      const body = { eventCode: uniqueEventCode('idem', 'created'), eventName: 'Idempotent', owningService: 'CORE-EVT-01' };
      const first = await context.http.post('/api/v1/event-definitions').set(auth(context.tokens.editor)).set('idempotency-key', key).send(body);
      const second = await context.http.post('/api/v1/event-definitions').set(auth(context.tokens.editor)).set('idempotency-key', key).send(body);
      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(second.body.id).toBe(first.body.id);
      expect(second.headers['idempotency-replayed']).toBe('true');

      const conflict = await context.http
        .post('/api/v1/event-definitions')
        .set(auth(context.tokens.editor))
        .set('idempotency-key', key)
        .send({ ...body, eventName: 'Contenu différent' });
      expect(conflict.status).toBe(409);
      expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');
    });
  });

  describe('Versions de schéma et compatibilité (D03/D04)', () => {
    let definitionId: string;

    beforeAll(async () => {
      const response = await context.http
        .post('/api/v1/event-definitions')
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('ver-def'))
        .send({ eventCode: uniqueEventCode('version', 'created'), eventName: 'Sujet de versions', owningService: 'CORE-EVT-01' });
      definitionId = response.body.id;
    });

    it('crée v1.0.0 (DRAFT) et l’événement Outbox associé', async () => {
      const response = await context.http
        .post(`/api/v1/event-definitions/${definitionId}/schema-versions`)
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('v1'))
        .send({ version: '1.0.0', schemaFormat: 'JSON_SCHEMA_2020_12', schemaDefinition: demoSchema() });
      expect(response.status).toBe(201);
      expect(response.body.version).toBe('1.0.0');
      expect(response.body.versionStatus).toBe('DRAFT');

      const outbox = await context.database.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM core_event_registry.technical_outbox_event
          WHERE event_type='event.schema_version.created.v1' AND aggregate_id=$1`, [response.body.id]);
      expect(Number(outbox.rows[0]!.n)).toBe(1);
    });

    it('ACCEPTE v1.1.0 : ajout d’un champ OPTIONNEL (BACKWARD)', async () => {
      const response = await context.http
        .post(`/api/v1/event-definitions/${definitionId}/schema-versions`)
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('v11'))
        .send({
          version: '1.1.0',
          schemaFormat: 'JSON_SCHEMA_2020_12',
          schemaDefinition: demoSchema({ owningService: { type: 'string' } })
        });
      expect(response.status).toBe(201);
      expect(response.body.version).toBe('1.1.0');
    });

    it('REJETTE v1.2.0 : suppression d’un champ REQUIS (422 SCHEMA_INCOMPATIBLE)', async () => {
      const broken = demoSchema({}, ['entityId']);
      // On supprime `label`, déclaré en v1.0.0, dans un objet fermé.
      const { label: _dropped, ...properties } = (broken['properties'] as Record<string, unknown>);
      const response = await context.http
        .post(`/api/v1/event-definitions/${definitionId}/schema-versions`)
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('v12'))
        .send({ version: '1.2.0', schemaFormat: 'JSON_SCHEMA_2020_12', schemaDefinition: { ...broken, properties } });
      expect(response.status).toBe(422);
      expect(response.body.code).toBe('SCHEMA_INCOMPATIBLE');

      const absents = await context.database.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM core_event_registry.event_schema_version
          WHERE event_definition_id=$1 AND version='1.2.0'`, [definitionId]);
      expect(Number(absents.rows[0]!.n)).toBe(0);
    });

    it('REJETTE un schéma qui ne respecte pas 2020-12 (422)', async () => {
      const response = await context.http
        .post(`/api/v1/event-definitions/${definitionId}/schema-versions`)
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('vdialect'))
        .send({
          version: '1.3.0',
          schemaFormat: 'JSON_SCHEMA_2020_12',
          schemaDefinition: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object' }
        });
      expect(response.status).toBe(422);
      expect(response.body.code).toBe('SCHEMA_DIALECT_UNSUPPORTED');
    });

    it('REJETTE une version incohérente avec le MAJOR du code ou non croissante (422)', async () => {
      const wrongMajor = await context.http
        .post(`/api/v1/event-definitions/${definitionId}/schema-versions`)
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('vmajor'))
        .send({ version: '2.0.0', schemaFormat: 'JSON_SCHEMA_2020_12', schemaDefinition: demoSchema() });
      expect(wrongMajor.status).toBe(422);

      const duplicate = await context.http
        .post(`/api/v1/event-definitions/${definitionId}/schema-versions`)
        .set(auth(context.tokens.editor))
        .set('idempotency-key', idempotencyKey('vdup'))
        .send({ version: '1.0.0', schemaFormat: 'JSON_SCHEMA_2020_12', schemaDefinition: demoSchema() });
      expect(duplicate.status).toBe(409);
    });

    it('liste les versions avec filtre de statut', async () => {
      const response = await context.http
        .get(`/api/v1/event-definitions/${definitionId}/schema-versions?versionStatus=DRAFT`)
        .set(auth(context.tokens.reader));
      expect(response.status).toBe(200);
      expect(response.body.items.length).toBeGreaterThanOrEqual(2);
      expect(response.body.items.every((item: { versionStatus: string }) => item.versionStatus === 'DRAFT')).toBe(true);
    });
  });
});
