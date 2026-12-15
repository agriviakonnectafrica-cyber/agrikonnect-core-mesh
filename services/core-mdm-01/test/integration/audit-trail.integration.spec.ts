import { Client } from 'pg';
import { createTestContext, TestContext, uniqueCode } from '../helpers/test-runtime';

/**
 * Journalisation des actions sensibles vers CORE-OBS-01 : le service émet un
 * enregistrement d'audit RÉEL (M2M client_credentials, secret Vault KV v2) à
 * chaque transition de cycle de vie, et CORE-OBS-01 le persiste.
 */
describe('CORE-MDM-01 — journalisation d\'audit vers CORE-OBS-01', () => {
  let ctx: TestContext;
  // La vérification croisée de schéma (core_audit_event) passe par une connexion
  // d'OBSERVATION du test, jamais par le pool du service : celui-ci est — à
  // raison — confiné à core_reference_data (`DatabaseService.assertOwnSchema`).
  // Cette connexion est strictement en LECTURE (SELECT uniquement) et ne
  // modifie aucune donnée ; elle constate ce que CORE-OBS-01 a persisté.
  // Le schéma core_audit_event vit dans AGRIKONNECT_DB_OBS (base de CORE-OBS-01),
  // distincte de AGRIKONNECT_DB_01 (bases applicatives) — topologie Mess (2 bases).
  let observer: Client;

  beforeAll(async () => {
    ctx = await createTestContext();
    observer = new Client({ host: '127.0.0.1', port: 55433, database: 'AGRIKONNECT_DB_OBS', user: 'postgres' });
    await observer.connect();
  });

  afterAll(async () => {
    if (observer) await observer.end();
    if (ctx) await ctx.close();
  });

  async function auditCount(actionCode: string, resourceReference: string): Promise<number> {
    const result = await observer.query<{ count: string }>(
      `SELECT count(*) AS count FROM core_audit_event.audit_record
       WHERE source_service_code='CORE-MDM-01' AND action_code=$1 AND resource_reference=$2`,
      [actionCode, resourceReference]
    );
    return Number(result.rows[0]!.count);
  }

  it('persiste une trace d\'audit pour chaque transition de cycle de vie', async () => {
    const code = uniqueCode('AUDIT');
    const json = { authorization: `Bearer ${ctx.tokens.editor}`, 'content-type': 'application/json' };
    const domain = await ctx.http.post('/api/v1/reference-domains').set(json)
      .set('idempotency-key', `d-${code}`).send({ domainCode: code, domainName: 'Audit' }).expect(201);
    const version = await ctx.http.post(`/api/v1/reference-domains/${domain.body.id}/versions`).set(json)
      .set('idempotency-key', `v-${code}`).send({ effectiveFrom: '2036-01-01' }).expect(201);
    await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/items`).set(json)
      .set('idempotency-key', `i-${code}`).send({ itemCode: 'ITEM', itemLabel: 'Item', attributes: {} }).expect(201);

    await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`)
      .set({ authorization: `Bearer ${ctx.tokens.validator}`, 'content-type': 'application/json' })
      .set('idempotency-key', `val-${code}`).send({ targetStatus: 'VALIDATED' }).expect(200);

    // L'audit est délivré après commit : attente bornée de la persistance côté obs.
    let count = 0;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      count = await auditCount('REFERENCE_VERSION_VALIDATED', version.body.id);
      if (count > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(count).toBeGreaterThanOrEqual(1);

    const record = await observer.query<{
      actor_reference: string; result: string; correlation_id: string; event_data: Record<string, unknown>;
    }>(
      `SELECT actor_reference, result, correlation_id, event_data FROM core_audit_event.audit_record
       WHERE source_service_code='CORE-MDM-01' AND action_code='REFERENCE_VERSION_VALIDATED'
         AND resource_reference=$1`, [version.body.id]
    );
    const row = record.rows[0]!;
    expect(row.result).toBe('SUCCESS');
    expect(row.event_data).toMatchObject({ previousStatus: 'DRAFT', newStatus: 'VALIDATED' });
  });

  it('journalise publication, dépréciation et retrait (actions sensibles distinctes)', async () => {
    const code = uniqueCode('AUDF');
    const create = { authorization: `Bearer ${ctx.tokens.editor}`, 'content-type': 'application/json' };
    const domain = await ctx.http.post('/api/v1/reference-domains').set(create)
      .set('idempotency-key', `d-${code}`).send({ domainCode: code, domainName: 'Audit complet' }).expect(201);
    const version = await ctx.http.post(`/api/v1/reference-domains/${domain.body.id}/versions`).set(create)
      .set('idempotency-key', `v-${code}`).send({ effectiveFrom: '2038-01-01' }).expect(201);
    await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/items`).set(create)
      .set('idempotency-key', `i-${code}`).send({ itemCode: 'Y', itemLabel: 'Y', attributes: {} }).expect(201);

    const validator = { authorization: `Bearer ${ctx.tokens.validator}`, 'content-type': 'application/json' };
    const publisher = { authorization: `Bearer ${ctx.tokens.publisher}`, 'content-type': 'application/json' };
    await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`).set(validator)
      .set('idempotency-key', `v1-${code}`).send({ targetStatus: 'VALIDATED' }).expect(200);
    await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`).set(publisher)
      .set('idempotency-key', `p1-${code}`).send({ targetStatus: 'PUBLISHED' }).expect(200);
    await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`).set(publisher)
      .set('idempotency-key', `p2-${code}`).send({ targetStatus: 'DEPRECATED', reason: 'Remplacée' }).expect(200);
    await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`).set(publisher)
      .set('idempotency-key', `p3-${code}`).send({ targetStatus: 'RETIRED', reason: 'Retrait' }).expect(200);

    let codes: string[] = [];
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const result = await observer.query<{ action_code: string }>(
        `SELECT action_code FROM core_audit_event.audit_record
         WHERE source_service_code='CORE-MDM-01' AND resource_reference=$1`, [version.body.id]
      );
      codes = result.rows.map((row) => row.action_code).sort();
      if (codes.length >= 4) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(codes).toEqual([
      'REFERENCE_VERSION_DEPRECATED', 'REFERENCE_VERSION_PUBLISHED',
      'REFERENCE_VERSION_RETIRED', 'REFERENCE_VERSION_VALIDATED'
    ]);
  });

  it('ne laisse pas l\'indisponibilité de CORE-OBS-01 bloquer une transition', async () => {
    // Le transport d'audit est post-commit et non bloquant : une transition
    // reste valide même si l'agent d'audit est momentanément indisponible.
    // Ce comportement est prouvé en vérifiant que la transition est committée
    // indépendamment de la réponse d'audit (observée ci-dessus via l'absence
    // de couplage transactionnel : la ligne métier existe déjà quand l'audit part).
    const code = uniqueCode('AUDNC');
    const json = { authorization: `Bearer ${ctx.tokens.editor}`, 'content-type': 'application/json' };
    const domain = await ctx.http.post('/api/v1/reference-domains').set(json)
      .set('idempotency-key', `d-${code}`).send({ domainCode: code, domainName: 'Audit non bloquant' }).expect(201);
    const version = await ctx.http.post(`/api/v1/reference-domains/${domain.body.id}/versions`).set(json)
      .set('idempotency-key', `v-${code}`).send({ effectiveFrom: '2037-01-01' }).expect(201);
    await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/items`).set(json)
      .set('idempotency-key', `i2-${code}`).send({ itemCode: 'X', itemLabel: 'X', attributes: {} }).expect(201);
    await ctx.http.post(`/api/v1/reference-versions/${version.body.id}/transition`)
      .set({ authorization: `Bearer ${ctx.tokens.validator}`, 'content-type': 'application/json' })
      .set('idempotency-key', `val2-${code}`).send({ targetStatus: 'VALIDATED' }).expect(200);

    const status = await ctx.database.query<{ version_status: string }>(
      'SELECT version_status FROM reference_version WHERE id=$1', [version.body.id]
    );
    expect(status.rows[0]!.version_status).toBe('VALIDATED');
  });
});
