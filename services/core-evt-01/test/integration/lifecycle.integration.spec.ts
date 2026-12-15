import { createTestContext, auth, demoSchema, idempotencyKey, TestContext, uniqueEventCode } from '../helpers/test-runtime';

/**
 * CORE-EVT-01 — cycle de vie, séparation des tâches et gouvernance réels.
 *
 * Scénario complet exigé par le Lot 4 :
 *   DRAFT → VALIDATED (par un tiers) → PUBLISHED (par le publicateur) →
 *   DEPRECATED → RETIRED, avec :
 *   - refus SoD 403 quand l'auteur valide ou publie son propre schéma ;
 *   - refus du validateur qui publie ;
 *   - immuabilité du contenu après publication ;
 *   - enregistrement producteur/consommateur sur un contrat PUBLIÉ ;
 *   - révocation historisée ;
 *   - une ligne Outbox par transition.
 */
describe('CORE-EVT-01 — cycle de vie et SoD (services réels)', () => {
  let context: TestContext;
  let definitionId: string;
  let versionId: string;

  beforeAll(async () => {
    context = await createTestContext();
    // Définition de travail + v1.0.0 en DRAFT, créée par `editor`.
    // Contenu créé par `editor-publisher` : ce client détient write ET publish,
    // il est donc le seul à pouvoir tenter de publier SON PROPRE contenu (preuve SoD).
    const definition = await context.http
      .post('/api/v1/event-definitions')
      .set(auth(context.tokens.editorPublisher))
      .set('idempotency-key', idempotencyKey('lc-def'))
      .send({ eventCode: uniqueEventCode('lifecycle', 'created'), eventName: 'Cycle de vie', owningService: 'CORE-EVT-01' });
    definitionId = definition.body.id;
    const version = await context.http
      .post(`/api/v1/event-definitions/${definitionId}/schema-versions`)
      .set(auth(context.tokens.editorPublisher))
      .set('idempotency-key', idempotencyKey('lc-v1'))
      .send({ version: '1.0.0', schemaFormat: 'JSON_SCHEMA_2020_12', schemaDefinition: demoSchema() });
    versionId = version.body.id;
  }, 600000);

  afterAll(async () => {
    await context.close();
  });

  it('SoD : le VALIDATEUR ne peut pas publier (scope) et la base interdit l’auto-publication', async () => {
    const attempt = await context.http
      .post(`/api/v1/event-schema-versions/${versionId}/publication`)
      .set(auth(context.tokens.validator)) // possède validate, PAS publish
      .set('idempotency-key', idempotencyKey('lc-sod-scope'))
      .send({ reason: 'tentative hors habilitation' });
    expect(attempt.status).toBe(403);
  }, 300000);

  it('un acteur distinct valide (DRAFT → VALIDATED) et l’événement est émis', async () => {
    const response = await context.http
      .post(`/api/v1/event-schema-versions/${versionId}/transition`)
      .set(auth(context.tokens.validator))
      .set('idempotency-key', idempotencyKey('lc-validate'))
      .send({ target: 'VALIDATED', reason: 'Revue de conformité 2020-12' });
    expect(response.status).toBe(200);
    expect(response.body.versionStatus).toBe('VALIDATED');

    const outbox = await context.database.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM core_event_registry.technical_outbox_event
        WHERE event_type='event.schema_version.validated.v1' AND aggregate_id=$1`, [versionId]);
    expect(Number(outbox.rows[0]!.n)).toBe(1);

    // Le statut agrégé de la définition progresse aussi.
    const definition = await context.http.get(`/api/v1/event-definitions/${definitionId}`).set(auth(context.tokens.reader));
    expect(definition.body.status).toBe('VALIDATED');
  }, 300000);

  it('SoD : le CRÉATEUR du contenu ne peut pas le publier lui-même (403 SOD_VIOLATION)', async () => {
    const response = await context.http
      .post(`/api/v1/event-schema-versions/${versionId}/publication`)
      .set(auth(context.tokens.editorPublisher)) // auteur du contenu, ET détenteur de publish
      .set('idempotency-key', idempotencyKey('lc-sod-pub'))
      .send({ reason: 'auto-publication' });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('SOD_VIOLATION');

    const still = await context.database.query<{ version_status: string }>(
      `SELECT version_status FROM core_event_registry.event_schema_version WHERE id=$1`, [versionId]);
    expect(still.rows[0]!.version_status).toBe('VALIDATED');
  }, 300000);

  it('le publicateur publie (VALIDATED → PUBLISHED) : version active + Outbox', async () => {
    const response = await context.http
      .post(`/api/v1/event-schema-versions/${versionId}/publication`)
      .set(auth(context.tokens.publisher))
      .set('idempotency-key', idempotencyKey('lc-publish'))
      .send({ reason: 'Contrat approuvé' });
    expect(response.status).toBe(200);
    expect(response.body.versionStatus).toBe('PUBLISHED');
    expect(response.body.publishedAt).toBeTruthy();
    expect(response.body.isActive).toBe(true);

    const published = await context.database.query<{ n: string; published_at: string | null }>(
      `SELECT count(*)::text AS n, max(published_at::text) AS published_at
         FROM core_event_registry.event_schema_version WHERE id=$1 AND version_status='PUBLISHED'`, [versionId]);
    expect(Number(published.rows[0]!.n)).toBe(1);
    expect(published.rows[0]!.published_at).toBeTruthy();

    const outbox = await context.database.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM core_event_registry.technical_outbox_event
        WHERE event_type='event.schema_version.published.v1' AND aggregate_id=$1`, [versionId]);
    expect(Number(outbox.rows[0]!.n)).toBe(1);
  }, 300000);

  it('les contrôles de paternité sont bien portés par la BASE (V005)', async () => {
    const constraints = await context.database.query<{ conname: string; definition: string }>(
      `SELECT conname, pg_get_constraintdef(oid) AS definition
         FROM pg_constraint
        WHERE conrelid = 'core_event_registry.event_schema_version'::regclass
          AND conname IN ('ck_event_schema_version_sod_validate','ck_event_schema_version_sod_publish')
        ORDER BY conname`);
    expect(constraints.rows.map((row) => row.conname)).toEqual([
      'ck_event_schema_version_sod_publish', 'ck_event_schema_version_sod_validate'
    ]);
    for (const row of constraints.rows) {
      expect(row.definition).toMatch(/validated_by|published_by/);
      expect(row.definition).toMatch(/created_by/);
    }
  }, 300000);

  it('la base refuse un validateur et un publicateur identiques (CHECK V005, 23514)', async () => {
    // La contrainte porte sur des colonnes de CYCLE : on l'éprouve sur une version
    // NEUVE (DRAFT), car sur une version PUBLISHED le trigger d'immuabilité (V001)
    // rejette toute réécriture avant d'atteindre les CHECK.
    const definition = await context.http
      .post('/api/v1/event-definitions')
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('sod-def'))
      .send({ eventCode: uniqueEventCode('sod', 'created'), eventName: 'Contrôles de séparation', owningService: 'CORE-EVT-01' });
    const version = await context.http
      .post(`/api/v1/event-definitions/${definition.body.id}/schema-versions`)
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('sod-v'))
      .send({ version: '1.0.0', schemaFormat: 'JSON_SCHEMA_2020_12', schemaDefinition: demoSchema() });
    const id = version.body.id as string;

    const actor = (await context.database.query<{ created_by: string }>(
      `SELECT created_by FROM core_event_registry.event_schema_version WHERE id=$1`, [id])).rows[0]!.created_by;

    // 1. validated_by = created_by → CHECK de validation (23514).
    await expect(context.database.query(
      `UPDATE core_event_registry.event_schema_version SET validated_by = created_by WHERE id=$1`, [id]
    )).rejects.toThrow(/ck_event_schema_version_sod_validate|23514/i);

    // 2. validated_by distinct → accepté (colonnes de cycle, version encore DRAFT).
    const other = '01920000-0000-7000-8000-000000000002';
    await context.database.query(
      `UPDATE core_event_registry.event_schema_version SET validated_by = $2::uuid WHERE id=$1`, [id, other]
    );

    // 3. published_by = validated_by → CHECK de publication (23514).
    await expect(context.database.query(
      `UPDATE core_event_registry.event_schema_version SET published_by = validated_by WHERE id=$1`, [id]
    )).rejects.toThrow(/ck_event_schema_version_sod_publish|23514/i);

    // 4. published_by = created_by (l'auteur publie) → également refusé.
    await expect(context.database.query(
      `UPDATE core_event_registry.event_schema_version SET published_by = $2::uuid WHERE id=$1`, [id, actor]
    )).rejects.toThrow(/ck_event_schema_version_sod_publish|23514/i);
  }, 300000);

  it('IMMUABILITÉ : le contenu publié est refusé par le moteur (trigger Étape D)', async () => {
    // Tentative de réécriture directe du JSONB : le trigger doit lever (55000).
    await expect(context.database.query(
      `UPDATE core_event_registry.event_schema_version SET schema_definition = '{"type":"string"}'::jsonb WHERE id=$1`,
      [versionId]
    )).rejects.toThrow(/immuable|55000/);
  }, 300000);

  it('refuse une transition illégale (PUBLISHED → VALIDATED : 409)', async () => {
    const response = await context.http
      .post(`/api/v1/event-schema-versions/${versionId}/transition`)
      .set(auth(context.tokens.validator))
      .set('idempotency-key', idempotencyKey('lc-illegal'))
      .send({ target: 'VALIDATED' });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('SCHEMA_ILLEGAL_TRANSITION');
  }, 300000);

  it('enregistre le producteur (propriétaire du type) et refuse un autre service (422)', async () => {
    const ok = await context.http
      .post(`/api/v1/event-definitions/${definitionId}/producer-registrations`)
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('lc-prod'))
      .send({ producerService: 'CORE-EVT-01' });
    expect(ok.status).toBe(201);
    expect(ok.body.status).toBe('ACTIVE');

    const wrong = await context.http
      .post(`/api/v1/event-definitions/${definitionId}/producer-registrations`)
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('lc-prod-bad'))
      .send({ producerService: 'CORE-PAY-01' });
    expect(wrong.status).toBe(422);
    expect(wrong.body.code).toBe('PRODUCER_NOT_OWNER');
  }, 300000);

  it('refuse un doublon de producteur ACTIF (409) — index partiel Étape D', async () => {
    const response = await context.http
      .post(`/api/v1/event-definitions/${definitionId}/producer-registrations`)
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('lc-prod-dup'))
      .send({ producerService: 'CORE-EVT-01' });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('PRODUCER_ALREADY_REGISTERED');
  }, 300000);

  it('enregistre un consommateur, refuse un mode inconnu (400/422) et révoque avec motif', async () => {
    const consumer = await context.http
      .post(`/api/v1/event-definitions/${definitionId}/consumer-registrations`)
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('lc-cons'))
      .send({ consumerService: 'CORE-EVT-02', subscriptionMode: 'STREAM' });
    expect(consumer.status).toBe(201);
    expect(consumer.body.subscriptionMode).toBe('STREAM');

    const invalidMode = await context.http
      .post(`/api/v1/event-definitions/${definitionId}/consumer-registrations`)
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('lc-cons-bad'))
      .send({ consumerService: 'CORE-OBS-01', subscriptionMode: 'CARRIER_PIGEON' });
    expect([400, 422]).toContain(invalidMode.status);

    const revocation = await context.http
      .post(`/api/v1/event-consumer-registrations/${consumer.body.id}/revocation`)
      .set(auth(context.tokens.admin))
      .set('idempotency-key', idempotencyKey('lc-cons-rev'))
      .send({ reason: 'Fin de la période d’essai' });
    expect(revocation.status).toBe(200);
    expect(revocation.body.status).toBe('REVOKED');
    expect(revocation.body.revokedAt).toBeTruthy();

    const replay = await context.http
      .post(`/api/v1/event-consumer-registrations/${consumer.body.id}/revocation`)
      .set(auth(context.tokens.admin))
      .set('idempotency-key', idempotencyKey('lc-cons-rev2'))
      .send({ reason: 'Seconde tentative' });
    expect(replay.status).toBe(409);

    const events = await context.database.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM core_event_registry.technical_outbox_event
        WHERE aggregate_id=$1 AND event_type LIKE 'event.consumer_registration.%'`, [consumer.body.id]);
    expect(Number(events.rows[0]!.n)).toBe(2); // registered + revoked
  }, 300000);

  it('DÉPRÉCIE puis RETIRE la version publiée (PUBLISHED → DEPRECATED → RETIRED)', async () => {
    const deprecated = await context.http
      .post(`/api/v1/event-schema-versions/${versionId}/transition`)
      .set(auth(context.tokens.publisher))
      .set('idempotency-key', idempotencyKey('lc-deprecate'))
      .send({ target: 'DEPRECATED', reason: 'Remplacé par v2 du type' });
    expect(deprecated.status).toBe(200);
    expect(deprecated.body.versionStatus).toBe('DEPRECATED');

    const retired = await context.http
      .post(`/api/v1/event-schema-versions/${versionId}/transition`)
      .set(auth(context.tokens.publisher))
      .set('idempotency-key', idempotencyKey('lc-retire'))
      .send({ target: 'RETIRED', reason: 'Contrat retiré du catalogue' });
    expect(retired.status).toBe(200);
    expect(retired.body.versionStatus).toBe('RETIRED');

    const outbox = await context.database.query<{ event_type: string }>(
      `SELECT event_type FROM core_event_registry.technical_outbox_event
        WHERE aggregate_id=$1 ORDER BY occurred_at`, [versionId]);
    const types = outbox.rows.map((row) => row.event_type);
    expect(types).toEqual(expect.arrayContaining([
      'event.schema_version.created.v1',
      'event.schema_version.validated.v1',
      'event.schema_version.published.v1',
      'event.schema_version.deprecated.v1',
      'event.schema_version.retired.v1'
    ]));
  }, 300000);

  it('une définition RETIRED n’accepte plus de version ni de modification (409)', async () => {
    const definition = await context.http.get(`/api/v1/event-definitions/${definitionId}`).set(auth(context.tokens.reader));
    expect(definition.body.status).toBe('RETIRED');

    const newVersion = await context.http
      .post(`/api/v1/event-definitions/${definitionId}/schema-versions`)
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('lc-after'))
      .send({ version: '1.1.0', schemaFormat: 'JSON_SCHEMA_2020_12', schemaDefinition: demoSchema({ extra: { type: 'string' } }) });
    expect(newVersion.status).toBe(409);
  }, 300000);
});
