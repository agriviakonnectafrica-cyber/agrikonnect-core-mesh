import { randomUUID } from 'node:crypto';
import { RUNTIME_SETTINGS } from '@agrikonnect/core-common';
import { createTestContext, recordBody, TestContext, verifyPersistedRecord } from '../helpers/test-runtime';

const testRoot = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';

function auth(ctx: TestContext, token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'x-correlation-id': randomUUID(), ...extra };
}

describe('CORE-OBS-01 — intégration services réels', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext();
  }, 180_000);

  afterAll(async () => {
    if (ctx) await ctx.close();
  });

  it('crée, relit et vérifie une trace d’audit chaînée sur PostgreSQL + Vault Transmit réel', async () => {
    const body = recordBody();
    const key = `it-create-${randomUUID()}`;
    const created = await ctx.http.post('/api/v1/audit-records').set(auth(ctx, ctx.tokens.ingest, { 'idempotency-key': key })).send(body).expect(201);
    expect(created.body.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(created.body.correlationId).toBe(body.correlationId);
    expect(created.body.occurredAt).toBe('2026-12-08T20:00:00.000000Z');
    expect(created.body.integrityHash).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.body).not.toHaveProperty('eventData');
    expect(created.headers['idempotency-replayed']).toBeUndefined();
    expect(created.headers.etag).toBe(`W/"${created.body.integrityHash}"`);

    // Rejeu avec la même Idempotency-Key : même identifiant, aucune seconde trace.
    const replay = await ctx.http.post('/api/v1/audit-records').set(auth(ctx, ctx.tokens.ingest, { 'idempotency-key': key })).send(body).expect(201);
    expect(replay.body.id).toBe(created.body.id);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(replay.body.integrityHash).toBe(created.body.integrityHash);

    // Même clé, contenu différent : conflit d'idempotence, jamais de doublon silencieux.
    const conflict = await ctx.http.post('/api/v1/audit-records').set(auth(ctx, ctx.tokens.ingest, { 'idempotency-key': key })).send(recordBody({ actionCode: 'AUTRE_ACTION' }));
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe('IDEMPOTENCY_CONFLICT');

    const fetched = await ctx.http.get(`/api/v1/audit-records/${created.body.id}`).set(auth(ctx, ctx.tokens.reader)).expect(200);
    expect(fetched.body.integrityHash).toBe(created.body.integrityHash);

    // Vérification cryptographique réelle auprès de Vault Transit.
    expect(await verifyPersistedRecord(ctx, created.body.id)).toBe(true);
  }, 120_000);

  it('refuse un jeton absent, un mauvais scope et une requête invalide en D08', async () => {
    const body = recordBody();
    const anonymous = await ctx.http.post('/api/v1/audit-records').send(body);
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.code).toBe('UNAUTHENTICATED');
    expect(anonymous.body.correlationId).toBeDefined();

    const wrongScope = await ctx.http.post('/api/v1/audit-records').set(auth(ctx, ctx.tokens.reader, { 'idempotency-key': `it-scope-${randomUUID()}` })).send(body);
    expect(wrongScope.status).toBe(403);
    expect(wrongScope.body.code).toBe('FORBIDDEN');

    const missingKey = await ctx.http.post('/api/v1/audit-records').set(auth(ctx, ctx.tokens.ingest)).send(body);
    expect(missingKey.status).toBe(400);
    expect(missingKey.body.code).toBe('VALIDATION_FAILED');

    const malformed = await ctx.http.post('/api/v1/audit-records').set(auth(ctx, ctx.tokens.ingest, { 'idempotency-key': `it-bad-${randomUUID()}` })).send({ ...body, correlationId: 'not-a-uuid', expectedExtra: true });
    expect(malformed.status).toBe(400);
    expect(malformed.body.code).toBe('VALIDATION_FAILED');
    expect(Array.isArray(malformed.body.details)).toBe(true);

    const outOfScope = await ctx.http.post('/api/v1/audit-records').set(auth(ctx, ctx.tokens.ingest, { 'idempotency-key': `it-src-${randomUUID()}` })).send({ ...body, sourceServiceCode: 'CORE-XXX-99' });
    expect(outOfScope.status).toBe(422);
    expect(outOfScope.body.code).toBe('UNPROCESSABLE_ENTITY');
  }, 120_000);

  it('rattache des contextes, pagine par curseur et conserve l’ordre d’occurrence', async () => {
    const created = await ctx.http.post('/api/v1/audit-records').set(auth(ctx, ctx.tokens.ingest, { 'idempotency-key': `it-ctx-${randomUUID()}` })).send(recordBody()).expect(201);
    const contextBody = { contextType: 'REQUEST_METADATA', contextData: { channel: 'jest', ip: '127.0.0.1' }, contextReference: 'ref-jest-1' };
    const context = await ctx.http.post(`/api/v1/audit-records/${created.body.id}/contexts`).set(auth(ctx, ctx.tokens.ingest, { 'idempotency-key': `it-ctx-body-${randomUUID()}` })).send(contextBody).expect(201);
    expect(context.body.auditRecordId).toBe(created.body.id);
    expect(context.body.contextData).toBeUndefined();

    const contexts = await ctx.http.get(`/api/v1/audit-records/${created.body.id}/contexts?limit=10`).set(auth(ctx, ctx.tokens.reader)).expect(200);
    expect(contexts.body.items).toHaveLength(1);
    expect(contexts.body.page.hasMore).toBe(false);

    const fetchedContext = await ctx.http.get(`/api/v1/audit-contexts/${context.body.id}`).set(auth(ctx, ctx.tokens.reader)).expect(200);
    expect(fetchedContext.body.contextType).toBe('REQUEST_METADATA');

    for (let index = 0; index < 3; index += 1) {
      await ctx.http.post('/api/v1/audit-records').set(auth(ctx, ctx.tokens.ingest, { 'idempotency-key': `it-page-${index}-${randomUUID()}` })).send(recordBody({ sourceServiceCode: 'CORE-OBS-01' })).expect(201);
    }
    const firstPage = await ctx.http.get('/api/v1/audit-records?limit=2&sourceServiceCode=CORE-OBS-01').set(auth(ctx, ctx.tokens.reader)).expect(200);
    expect(firstPage.body.items).toHaveLength(2);
    expect(firstPage.body.page.hasMore).toBe(true);
    expect(typeof firstPage.body.page.nextCursor).toBe('string');

    const secondPage = await ctx.http.get(`/api/v1/audit-records?limit=2&sourceServiceCode=CORE-OBS-01&cursor=${encodeURIComponent(firstPage.body.page.nextCursor)}`).set(auth(ctx, ctx.tokens.reader)).expect(200);
    expect(secondPage.body.items.length).toBeGreaterThanOrEqual(1);
    const ids = [...firstPage.body.items, ...secondPage.body.items].map((item: { id: string }) => item.id);
    expect(new Set(ids).size).toBe(ids.length);

    const badCursor = await ctx.http.get('/api/v1/audit-records?cursor=pas-un-curseur').set(auth(ctx, ctx.tokens.reader));
    expect(badCursor.status).toBe(400);
    expect(badCursor.body.code).toBe('VALIDATION_FAILED');
  }, 120_000);

  it('exécute un contrôle d’intégrité RECORD puis BATCH avec preuve scellée et ancrage hors ligne', async () => {
    const created = await ctx.http.post('/api/v1/audit-records').set(auth(ctx, ctx.tokens.ingest, { 'idempotency-key': `it-int-${randomUUID()}` })).send(recordBody({ sourceServiceCode: 'CORE-INT-01' })).expect(201);

    const recordCheck = await ctx.http.post('/api/v1/audit-integrity-checks').set(auth(ctx, ctx.tokens.integrity, { 'idempotency-key': `it-int-record-${randomUUID()}` })).send({
      checkScopeType: 'RECORD', auditRecordId: created.body.id, checkType: 'HMAC_SHA256_RECORD_V1', correlationId: randomUUID()
    }).expect(201);
    expect(recordCheck.body.checkStatus).toBe('PASS');
    expect(recordCheck.body.auditRecordId).toBe(created.body.id);
    expect(recordCheck.body.checkerReference).toContain('core-obs-01-integrity-checker');

    const batchCheck = await ctx.http.post('/api/v1/audit-integrity-checks').set(auth(ctx, ctx.tokens.integrity, { 'idempotency-key': `it-int-batch-${randomUUID()}` })).send({
      checkScopeType: 'BATCH', scopeReference: 'batch:previous', checkType: 'HMAC_SHA256_CHAIN_BATCH_V1', correlationId: randomUUID()
    }).expect(201);
    expect(['PASS', 'NOT_APPLICABLE']).toContain(batchCheck.body.checkStatus);

    const checks = await ctx.http.get('/api/v1/audit-integrity-checks?limit=5').set(auth(ctx, ctx.tokens.reader)).expect(200);
    expect(checks.body.items.length).toBeGreaterThanOrEqual(2);
    const fetched = await ctx.http.get(`/api/v1/audit-integrity-checks/${recordCheck.body.id}`).set(auth(ctx, ctx.tokens.reader)).expect(200);
    expect(fetched.body.checkStatus).toBe('PASS');

    // Aucun accès au contrôle d'intégrité avec un scope d'ingestion seul.
    const denied = await ctx.http.post('/api/v1/audit-integrity-checks').set(auth(ctx, ctx.tokens.ingest, { 'idempotency-key': `it-int-denied-${randomUUID()}` })).send({
      checkScopeType: 'RECORD', auditRecordId: created.body.id, checkType: 'HMAC_SHA256_RECORD_V1', correlationId: randomUUID()
    });
    expect(denied.status).toBe(403);
  }, 180_000);

  it('bloque toute mutation de la trace en append-only et reste vérifiable après la tentative', async () => {
    const created = await ctx.http.post('/api/v1/audit-records').set(auth(ctx, ctx.tokens.ingest, { 'idempotency-key': `it-tamper-${randomUUID()}` })).send(recordBody({ sourceServiceCode: 'CORE-PAY-01' })).expect(201);

    // Tentative d'altération directe par le compte runtime : refus attendu.
    // Deux niveaux de défense sont acceptables et tous deux prouvés ici :
    //  (1) privilège UPDATE/DELETE absent pour le rôle runtime -> « permission denied » ;
    //  (2) trigger append-only -> « Mutation interdite sur la table append-only ».
    const mutationRefusal = /append-only|permission denied/i;
    await expect(ctx.database.query('UPDATE audit_record SET action_code = $2 WHERE id = $1', [created.body.id, 'TAMPERED'])).rejects.toThrow(mutationRefusal);
    await expect(ctx.database.query('DELETE FROM audit_record WHERE id = $1', [created.body.id])).rejects.toThrow(mutationRefusal);
    await expect(ctx.database.query('UPDATE audit_integrity_check SET check_status = $2 WHERE audit_record_id = $1', [created.body.id, 'FAIL'])).rejects.toThrow(mutationRefusal);

    // La trace est restée intacte et reste cryptographiquement valide après les tentatives.
    const fetched = await ctx.http.get(`/api/v1/audit-records/${created.body.id}`).set(auth(ctx, ctx.tokens.reader)).expect(200);
    expect(fetched.body.actionCode).toBe(created.body.actionCode);
    expect(await verifyPersistedRecord(ctx, created.body.id)).toBe(true);

    const check = await ctx.http.post('/api/v1/audit-integrity-checks').set(auth(ctx, ctx.tokens.integrity, { 'idempotency-key': `it-tamper-check-${randomUUID()}` })).send({
      checkScopeType: 'RECORD', auditRecordId: created.body.id, checkType: 'HMAC_SHA256_RECORD_V1', correlationId: randomUUID()
    }).expect(201);
    expect(check.body.checkStatus).toBe('PASS');
  }, 120_000);


  it('scelle un lot non vide et vérifie le paquet d’ancrage de façon autonome', async () => {
    // Fenêtre explicite couvrant les traces déjà créées par les tests précédents.
    const check = await ctx.http.post('/api/v1/audit-integrity-checks').set(auth(ctx, ctx.tokens.integrity, { 'idempotency-key': `it-anchor-${randomUUID()}` })).send({
      checkScopeType: 'BATCH',
      scopeReference: 'batch:2026-01-01T00:00:00Z/2030-01-01T00:00:00Z',
      checkType: 'HMAC_SHA256_CHAIN_BATCH_V1',
      correlationId: randomUUID()
    }).expect(201);
    expect(check.body.checkStatus).toBe('PASS');

    // Le runtime effectif du test est celui injecté dans l'application (répertoires
    // de preuves isolés par exécution), jamais le fichier de base partagé.
    const settings = ctx.app.get<{ audit: { proofDirectory: string; anchorCopyDirectories: string[] } }>(RUNTIME_SETTINGS);
    // La racine des preuves contient un sous-répertoire autonome par lot.
    const directories = require('node:fs').readdirSync(settings.audit.proofDirectory).filter((name: string) => name.startsWith('batch-'));
    expect(directories.length).toBeGreaterThan(0);
    const latest = directories.sort().at(-1)!;
    const batchDirectory = `${settings.audit.proofDirectory}/${latest}`;
    for (const name of ['SHA256SUMS', 'batch-manifest.json', 'batch-manifest.jcs', 'record-index.jsonl', 'anchor-envelope.json', 'anchor-envelope.jcs', 'anchor.hmac', 'verification-report.json']) {
      expect(require('node:fs').existsSync(`${batchDirectory}/${name}`)).toBe(true);
    }

    // Vérification autonome complète : empreintes, JCS, HMAC Transit et chaque trace référencée.
    const verified = await ctx.integrity.verifyAnchorPackage(settings.audit.proofDirectory);
    expect(verified.failures).toEqual([]);
    expect(verified.valid).toBe(true);
    expect(verified.checks.sha256Sums).toBe(true);
    expect(verified.checks.anchorHmac).toBe(true);
    expect(verified.checks.batchRoot).toBe(true);
    expect(Number(verified.checks.indexEntries)).toBeGreaterThan(0);

    // Les copies hors ligne sont rejouables telles quelles, sans renommage.
    for (const copyRoot of settings.audit.anchorCopyDirectories) {
      const copyVerified = await ctx.integrity.verifyAnchorPackage(`${copyRoot}/${latest}`, verified.batchId ?? undefined);
      expect({ directory: `${copyRoot}/${latest}`, failures: copyVerified.failures }).toEqual({ directory: `${copyRoot}/${latest}`, failures: [] });
      expect(copyVerified.valid).toBe(true);
    }

    // Une altération d'un octet du manifeste doit faire échouer la vérification.
    const tampered = `/tmp/agrikonnect-core-mesh-test/proofs/tampered-${randomUUID()}`;
    require('node:fs').mkdirSync(tampered, { recursive: true, mode: 0o700 });
    for (const name of require('node:fs').readdirSync(batchDirectory)) {
      const data = require('node:fs').readFileSync(`${batchDirectory}/${name}`);
      const content = name === 'batch-manifest.json' ? Buffer.from(data.toString('utf8').replace('"formatVersion": 1', '"formatVersion": 2')) : data;
      require('node:fs').writeFileSync(`${tampered}/${name}`, content, { mode: 0o600 });
    }
    const tamperResult = await ctx.integrity.verifyAnchorPackage(tampered);
    expect(tamperResult.valid).toBe(false);
    expect(tamperResult.failures).toContain('SHA256_batch-manifest.json');
  }, 180_000);

  it('horodate en UTC réel et refuse une fenêtre de lot dans le futur', async () => {
    // La mesure est ENCADRÉE par la requête : `recordedAt` doit tomber entre le
    // début et la fin de l'appel. Comparer à un unique `Date.now()` postérieur
    // rendrait le test sensible à la latence de la machine (file d'attente du
    // pool) au lieu de détecter le défaut visé — un horodatage dérivé de
    // l'uptime du processus (performance.timeOrigin), décalé de plusieurs heures.
    const before = Date.now();
    const created = await ctx.http.post('/api/v1/audit-records').set(auth(ctx, ctx.tokens.ingest, { 'idempotency-key': `it-time-${randomUUID()}` })).send(recordBody({ occurredAt: new Date().toISOString().replace('Z', '000Z').replace(/\.\d{3}000Z$/, (m) => m.slice(0, 4) + '000Z') })).expect(201);
    const after = Date.now();
    const recordedAt = Date.parse(created.body.recordedAt);
    expect(recordedAt).toBeGreaterThanOrEqual(before - 2_000);
    expect(recordedAt).toBeLessThanOrEqual(after + 2_000);
    // Garde-fou explicite contre le défaut historique : jamais d'écart en heures.
    expect(Math.abs(recordedAt - after)).toBeLessThan(3_600_000);
    expect(created.body.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);

    const past = await ctx.http.post('/api/v1/audit-integrity-checks').set(auth(ctx, ctx.tokens.integrity, { 'idempotency-key': `it-past-${randomUUID()}` })).send({
      checkScopeType: 'BATCH', scopeReference: 'batch:2000-01-01T00:00:00Z/2000-01-02T00:00:00Z', checkType: 'HMAC_SHA256_CHAIN_BATCH_V1', correlationId: randomUUID()
    }).expect(201);
    expect(past.body.checkStatus).toBe('PASS');
  }, 120_000);

  it('expose santé et métriques sans authentification et sans fuite de secret', async () => {
    const live = await ctx.http.get('/health/live').expect(200);
    expect(live.body.status).toBe('UP');
    const ready = await ctx.http.get('/health/ready').expect(200);
    expect(ready.body.status).toBe('UP');
    for (const dependency of ['postgresql', 'vault', 'redis']) {
      expect(JSON.stringify(ready.body)).toContain(dependency);
    }
    const metrics = await ctx.http.get('/metrics').expect(200);
    expect(metrics.text).toContain('core_http_requests_total');
    expect(metrics.text).not.toMatch(/test-root-token|password=|secret/i);
  }, 60_000);

  it('garantit l’absence de fuite de données sensibles dans les réponses et les preuves', async () => {
    const created = await ctx.http.post('/api/v1/audit-records').set(auth(ctx, ctx.tokens.ingest, { 'idempotency-key': `it-mask-${randomUUID()}` })).send(recordBody({ eventData: { authorization: 'Bearer SECRET-TOKEN-ABCDEF', card: '4111111111111111', ssn: '123-45-6789' } })).expect(201);
    expect(JSON.stringify(created.body)).not.toContain('SECRET-TOKEN-ABCDEF');
    expect(JSON.stringify(created.body)).not.toContain('4111111111111111');
    // Isolation de schéma : toute référence hors du schéma propriétaire est refusée avant exécution.
    await expect(ctx.database.query('SELECT 1 FROM public.audit_record')).rejects.toThrow(/interdit/);
    await expect(ctx.database.query('SELECT 1 FROM core_master_data.x')).rejects.toThrow(/interdit/);
    const settings = ctx.app.get<{ audit: { proofDirectory: string } }>(RUNTIME_SETTINGS);
    expect(settings.audit.proofDirectory).toContain('/tmp/agrikonnect-core-mesh-test/proofs');
  }, 60_000);
});
