import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createTestContext, TestContext, uniqueCode } from '../helpers/test-runtime';

/**
 * Workflow réel de bout en bout contre PostgreSQL `core_reference_data`,
 * Keycloak et Vault : brouillon → validation → publication → dépréciation,
 * avec des clients M2M DISTINCTS (soD), et vérification de l'Outbox.
 */
describe('CORE-MDM-01 — cycle de vie complet (intégration réelle)', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext();
  });

  afterAll(async () => {
    if (ctx) await ctx.close();
  });

  function json(token: string) {
    return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  }

  it('exécute brouillon → validation → publication → dépréciation avec des acteurs distincts', async () => {
    const domainCode = uniqueCode('CYCLE');
    const created = await ctx.http.post('/api/v1/reference-domains')
      .set(json(ctx.tokens.editor))
      .set('idempotency-key', `dom-${domainCode}`)
      .send({ domainCode, domainName: 'Cycle de vie', description: 'Domaine de test intégration' })
      .expect(201);
    expect(created.body).toMatchObject({ domainCode, domainName: 'Cycle de vie', status: 'ACTIVE' });
    const domainId: string = created.body.id;

    const version = await ctx.http.post(`/api/v1/reference-domains/${domainId}/versions`)
      .set(json(ctx.tokens.editor))
      .set('idempotency-key', `ver-${domainId}`)
      .send({ effectiveFrom: '2026-01-01', effectiveUntil: '2026-06-30' })
      .expect(201);
    expect(version.body).toMatchObject({ domainId, versionNumber: 1, versionStatus: 'DRAFT' });
    const versionId: string = version.body.id;

    const item = await ctx.http.post(`/api/v1/reference-versions/${versionId}/items`)
      .set(json(ctx.tokens.editor))
      .set('idempotency-key', `item-${versionId}`)
      .send({ itemCode: 'MAIS', itemLabel: 'Maïs', attributes: { categorie: 'cereale', ordre: 1 } })
      .expect(201);
    expect(item.body).toMatchObject({ itemCode: 'MAIS', status: 'ACTIVE', referenceVersionId: versionId });

    const validated = await ctx.http.post(`/api/v1/reference-versions/${versionId}/transition`)
      .set(json(ctx.tokens.validator))
      .set('idempotency-key', `val-${versionId}`)
      .send({ targetStatus: 'VALIDATED', reason: 'Contenu vérifié' })
      .expect(200);
    expect(validated.body.versionStatus).toBe('VALIDATED');

    const published = await ctx.http.post(`/api/v1/reference-versions/${versionId}/transition`)
      .set(json(ctx.tokens.publisher))
      .set('idempotency-key', `pub-${versionId}`)
      .send({ targetStatus: 'PUBLISHED', reason: 'Mise en service' })
      .expect(200);
    expect(published.body.versionStatus).toBe('PUBLISHED');
    expect(published.body.publishedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);

    const deprecated = await ctx.http.post(`/api/v1/reference-versions/${versionId}/transition`)
      .set(json(ctx.tokens.publisher))
      .set('idempotency-key', `dep-${versionId}`)
      .send({ targetStatus: 'DEPRECATED', reason: 'Remplacée' })
      .expect(200);
    expect(deprecated.body.versionStatus).toBe('DEPRECATED');

    // Outbox : un événement par franchissement, écrit dans la même transaction.
    const outbox = await ctx.database.query<{ event_type: string; publication_status: string; idempotency_key: string }>(
      `SELECT event_type, publication_status, idempotency_key FROM technical_outbox_event WHERE aggregate_id=$1 ORDER BY created_at, event_type`,
      [versionId]
    );
    expect(outbox.rows.map((row) => row.event_type).sort()).toEqual([
      'reference.version.created.v1',
      'reference.version.deprecated.v1',
      'reference.version.published.v1',
      'reference.version.validated.v1'
    ]);
    expect(outbox.rows.every((row) => row.publication_status === 'PENDING')).toBe(true);
    expect(outbox.rows.find((row) => row.event_type === 'reference.version.published.v1')?.idempotency_key)
      .toBe(`${versionId}:PUBLISHED`);

    // Historique immuable exposé (sans previousValue / newValue).
    const history = await ctx.http.get('/api/v1/reference-change-history')
      .query({ referenceVersionId: versionId })
      .set(json(ctx.tokens.reader))
      .expect(200);
    expect(history.body.items.length).toBeGreaterThanOrEqual(4);
    const changeTypes = history.body.items.map((entry: { changeType: string }) => entry.changeType);
    expect(changeTypes).toEqual(expect.arrayContaining(['VERSION_CREATED', 'VERSION_VALIDATED', 'VERSION_PUBLISHED', 'VERSION_DEPRECATED']));
    for (const entry of history.body.items) {
      expect(entry).not.toHaveProperty('previousValue');
      expect(entry).not.toHaveProperty('newValue');
    }

    // Lecture d'une version publiée : servie depuis le cache avec la même valeur.
    const read = await ctx.http.get(`/api/v1/reference-versions/${versionId}`).set(json(ctx.tokens.reader)).expect(200);
    expect(read.body.versionStatus).toBe('DEPRECATED');
  });

  it('refuse la mutation d\'un item sur une version publiée (immuabilité MDM-01-D03)', async () => {
    const domainCode = uniqueCode('IMMU');
    const domain = await ctx.http.post('/api/v1/reference-domains').set(json(ctx.tokens.editor))
      .set('idempotency-key', `dom-${domainCode}`).send({ domainCode, domainName: 'Immuabilité' }).expect(201);
    const version = await ctx.http.post(`/api/v1/reference-domains/${domain.body.id}/versions`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `ver-${domainCode}`)
      .send({ effectiveFrom: '2027-01-01' }).expect(201);
    const item = await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/items`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `item-${domainCode}`)
      .send({ itemCode: 'BLE', itemLabel: 'Blé', attributes: {} }).expect(201);

    await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`)
      .set(json(ctx.tokens.validator)).set('idempotency-key', `val-${domainCode}`)
      .send({ targetStatus: 'VALIDATED' }).expect(200);
    await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`)
      .set(json(ctx.tokens.publisher)).set('idempotency-key', `pub-${domainCode}`)
      .send({ targetStatus: 'PUBLISHED' }).expect(200);

    const forbidden = await ctx.http.patch(`/api/v1/reference-items/${item.body.id}`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `upd-${domainCode}`)
      .send({ itemLabel: 'Blé dur' }).expect(409);
    expect(forbidden.body).toMatchObject({ code: 'VERSION_IMMUTABLE' });
    expect(forbidden.body.correlationId).toEqual(expect.any(String));

    // Le trigger PostgreSQL refuse également l'écriture directe (défense en profondeur).
    await expect(ctx.database.query(
      `UPDATE reference_item SET item_label='Blé dur' WHERE id=$1`, [item.body.id]
    )).rejects.toMatchObject({ code: '55000' });
  });

  it('refuse la validation par l\'auteur du contenu, même avec le scope validate (SoD RES-14)', async () => {
    const domainCode = uniqueCode('SOD');
    const domain = await ctx.http.post('/api/v1/reference-domains').set(json(ctx.tokens.editor))
      .set('idempotency-key', `dom-${domainCode}`).send({ domainCode, domainName: 'SoD' }).expect(201);
    const version = await ctx.http.post(`/api/v1/reference-domains/${domain.body.id}/versions`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `ver-${domainCode}`)
      .send({ effectiveFrom: '2028-01-01' }).expect(201);
    // Le MÊME acteur (client à double habilitation) rédige le contenu.
    await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/items`)
      .set(json(ctx.tokens.editorValidator)).set('idempotency-key', `item-${domainCode}`)
      .send({ itemCode: 'SORGHO', itemLabel: 'Sorgho', attributes: {} }).expect(201);

    // 1) Sans le scope validate : refus d'habilitation (403) avant la logique métier.
    const noScope = await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `val-editor-${domainCode}`)
      .send({ targetStatus: 'VALIDATED' }).expect(403);
    expect(noScope.body).toMatchObject({ code: 'FORBIDDEN' });

    // 2) Avec le scope validate mais AUTEUR du contenu : la règle SoD refuse (409).
    const sameActor = await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`)
      .set(json(ctx.tokens.editorValidator)).set('idempotency-key', `val-self-${domainCode}`)
      .send({ targetStatus: 'VALIDATED' }).expect(409);
    expect(sameActor.body.code).toBe('SOD_VIOLATION');
    expect(sameActor.body.message).toContain('Séparation des tâches');

    // 3) Un validateur distinct valide (preuve que le refus venait bien de la SoD).
    const other = await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`)
      .set(json(ctx.tokens.validator)).set('idempotency-key', `val-other-${domainCode}`)
      .send({ targetStatus: 'VALIDATED' }).expect(200);
    expect(other.body.versionStatus).toBe('VALIDATED');

    // 4) Un Publisher distinct publie une version validée par un autre acteur.
    const published = await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`)
      .set(json(ctx.tokens.publisher)).set('idempotency-key', `pub-${domainCode}`)
      .send({ targetStatus: 'PUBLISHED' }).expect(200);
    expect(published.body.versionStatus).toBe('PUBLISHED');

    // 5) Retrait logique possible par le Publisher (aucune contrainte d'auteur).
    const retiredSequence = await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`)
      .set(json(ctx.tokens.publisher)).set('idempotency-key', `dep2-${domainCode}`)
      .send({ targetStatus: 'DEPRECATED', reason: 'Fin de vie' }).expect(200);
    expect(retiredSequence.body.versionStatus).toBe('DEPRECATED');
  });

  it('refuse un cycle de hiérarchie et un parent d\'une autre version', async () => {
    const domainCode = uniqueCode('HIER');
    const domain = await ctx.http.post('/api/v1/reference-domains').set(json(ctx.tokens.editor))
      .set('idempotency-key', `dom-${domainCode}`).send({ domainCode, domainName: 'Hiérarchie' }).expect(201);
    const v1 = await ctx.http.post(`/api/v1/reference-domains/${domain.body.id}/versions`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `v1-${domainCode}`).send({ effectiveFrom: '2029-01-01' }).expect(201);
    const v2 = await ctx.http.post(`/api/v1/reference-domains/${domain.body.id}/versions`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `v2-${domainCode}`).send({ effectiveFrom: '2030-01-01' }).expect(201);

    const parent = await ctx.http.post(`/api/v1/reference-versions/${v1.body.id}/items`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `p-${domainCode}`)
      .send({ itemCode: 'PARENT', itemLabel: 'Parent', attributes: {} }).expect(201);
    const child = await ctx.http.post(`/api/v1/reference-versions/${v1.body.id}/items`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `c-${domainCode}`)
      .send({ itemCode: 'ENFANT', itemLabel: 'Enfant', attributes: {}, parentItemId: parent.body.id }).expect(201);
    expect(child.body.parentItemId).toBe(parent.body.id);

    // Cycle : le parent devient l'enfant de son propre enfant.
    const cycle = await ctx.http.patch(`/api/v1/reference-items/${parent.body.id}`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `cyc-${domainCode}`)
      .send({ parentItemId: child.body.id }).expect(422);
    expect(cycle.body.code).toBe('HIERARCHY_CYCLE');

    // Parent d'une autre version : refusé.
    const crossVersion = await ctx.http.post(`/api/v1/reference-versions/${v2.body.id}/items`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `cv-${domainCode}`)
      .send({ itemCode: 'ORPHELIN', itemLabel: 'Orphelin', attributes: {}, parentItemId: parent.body.id }).expect(422);
    expect(crossVersion.body.code).toBe('HIERARCHY_PARENT_INVALID');
  });

  it('rejette un chevauchement temporel, puis l\'accepte en dérogation HISTORISÉE', async () => {
    const domainCode = uniqueCode('TEMP');
    const domain = await ctx.http.post('/api/v1/reference-domains').set(json(ctx.tokens.editor))
      .set('idempotency-key', `dom-${domainCode}`).send({ domainCode, domainName: 'Temporalité' }).expect(201);
    const v1 = await ctx.http.post(`/api/v1/reference-domains/${domain.body.id}/versions`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `t1-${domainCode}`)
      .send({ effectiveFrom: '2031-01-01', effectiveUntil: '2031-12-31' }).expect(201);
    await ctx.http.post(`/api/v1/reference-versions/${v1.body.id}/items`).set(json(ctx.tokens.editor))
      .set('idempotency-key', `ti1-${domainCode}`).send({ itemCode: 'A', itemLabel: 'A', attributes: {} }).expect(201);
    await ctx.http.post(`/api/v1/reference-versions/${v1.body.id}/transition`).set(json(ctx.tokens.validator))
      .set('idempotency-key', `tv1-${domainCode}`).send({ targetStatus: 'VALIDATED' }).expect(200);
    await ctx.http.post(`/api/v1/reference-versions/${v1.body.id}/transition`).set(json(ctx.tokens.publisher))
      .set('idempotency-key', `tp1-${domainCode}`).send({ targetStatus: 'PUBLISHED' }).expect(200);

    const v2 = await ctx.http.post(`/api/v1/reference-domains/${domain.body.id}/versions`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `t2-${domainCode}`)
      .send({ effectiveFrom: '2031-06-01', effectiveUntil: '2032-06-01' }).expect(201);
    await ctx.http.post(`/api/v1/reference-versions/${v2.body.id}/items`).set(json(ctx.tokens.editor))
      .set('idempotency-key', `ti2-${domainCode}`).send({ itemCode: 'B', itemLabel: 'B', attributes: {} }).expect(201);
    await ctx.http.post(`/api/v1/reference-versions/${v2.body.id}/transition`).set(json(ctx.tokens.validator))
      .set('idempotency-key', `tv2-${domainCode}`).send({ targetStatus: 'VALIDATED' }).expect(200);

    const overlap = await ctx.http.post(`/api/v1/reference-versions/${v2.body.id}/transition`)
      .set(json(ctx.tokens.publisher)).set('idempotency-key', `tp2-${domainCode}`)
      .send({ targetStatus: 'PUBLISHED' }).expect(409);
    expect(overlap.body.code).toBe('TEMPORAL_OVERLAP');

    const overridden = await ctx.http.post(`/api/v1/reference-versions/${v2.body.id}/transition`)
      .set(json(ctx.tokens.publisher)).set('idempotency-key', `tp2o-${domainCode}`)
      .set('x-overlap-override-reason', 'Règle métier documentée : période de transition agricole')
      .send({ targetStatus: 'PUBLISHED', reason: 'Dérogation approuvée' }).expect(200);
    expect(overridden.body.versionStatus).toBe('PUBLISHED');

    const overrides = await ctx.database.query<{ change_type: string; new_value: { reason: string } }>(
      `SELECT change_type, new_value FROM reference_change_history WHERE reference_version_id=$1 AND change_type='VERSION_TEMPORAL_OVERRIDE'`,
      [v2.body.id]
    );
    expect(overrides.rows).toHaveLength(1);
    expect(overrides.rows[0]!.new_value.reason).toContain('Règle métier documentée');
  });

  it('rejoue la même requête idempotente sans double écriture', async () => {
    const domainCode = uniqueCode('IDEM');
    const key = `idem-${domainCode}`;
    const first = await ctx.http.post('/api/v1/reference-domains').set(json(ctx.tokens.editor))
      .set('idempotency-key', key).send({ domainCode, domainName: 'Idempotence' }).expect(201);
    const replay = await ctx.http.post('/api/v1/reference-domains').set(json(ctx.tokens.editor))
      .set('idempotency-key', key).send({ domainCode, domainName: 'Idempotence' });
    expect([200, 201]).toContain(replay.status);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body.id).toBe(first.body.id);

    const count = await ctx.database.query<{ count: string }>(
      'SELECT count(*) AS count FROM reference_domain WHERE domain_code=$1', [domainCode]
    );
    expect(Number(count.rows[0]!.count)).toBe(1);

    // Réutilisation de la clé avec un corps différent : conflit explicite.
    const conflict = await ctx.http.post('/api/v1/reference-domains').set(json(ctx.tokens.editor))
      .set('idempotency-key', key).send({ domainCode: `${domainCode}_BIS`, domainName: 'Autre' }).expect(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('déduit le domaine : toute transition saute une étape est refusée', async () => {
    const domainCode = uniqueCode('JUMP');
    const domain = await ctx.http.post('/api/v1/reference-domains').set(json(ctx.tokens.editor))
      .set('idempotency-key', `dom-${domainCode}`).send({ domainCode, domainName: 'Sauts' }).expect(201);
    const version = await ctx.http.post(`/api/v1/reference-domains/${domain.body.id}/versions`)
      .set(json(ctx.tokens.editor)).set('idempotency-key', `ver-${domainCode}`).send({ effectiveFrom: '2033-01-01' }).expect(201);

    const jump = await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`)
      .set(json(ctx.tokens.publisher)).set('idempotency-key', `jump-${domainCode}`)
      .send({ targetStatus: 'PUBLISHED' }).expect(409);
    expect(jump.body.code).toBe('INVALID_VERSION_TRANSITION');

    const empty = await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`)
      .set(json(ctx.tokens.validator)).set('idempotency-key', `empty-${domainCode}`)
      .send({ targetStatus: 'VALIDATED' }).expect(422);
    expect(empty.body.code).toBe('VERSION_EMPTY');
  });

  it('isole les domaines : un identifiant inconnu renvoie NOT_FOUND sans fuite', async () => {
    const unknown = '018f0000-0000-7000-8000-000000000abc';
    const response = await ctx.http.get(`/api/v1/reference-domains/${unknown}`).set(json(ctx.tokens.reader)).expect(404);
    expect(response.body.code).toBe('NOT_FOUND');
    const badId = await ctx.http.get('/api/v1/reference-domains/not-a-uuid').set(json(ctx.tokens.reader)).expect(400);
    expect(badId.body.code).toBe('VALIDATION_FAILED');
  });
});
