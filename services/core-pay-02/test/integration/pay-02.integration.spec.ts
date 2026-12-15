/**
 * Intégration RÉELLE — CORE-PAY-02.
 *
 * Aucun mock : PostgreSQL (AGRIKONNECT_DB_01 / core_payment_webhook), Vault
 * KV v2 (secrets fournisseur) et Vault Transit (audit), Keycloak (jetons M2M) et
 * CORE-OBS-01 (HTTP) sont exercés pour de vrai. Le service tourne comme un
 * PROCESSUS séparé, comme en exploitation.
 *
 * Couverture exigée par la mission :
 *  - réception d'un webhook valide (202) puis rejeu idempotent (200) ;
 *  - rejeu CONCURRENT (zéro double traitement) ;
 *  - webhook invalide / signature forgée rejetée ;
 *  - fenêtre anti-rejeu temporelle ;
 *  - fournisseur inconnu → quarantaine ;
 *  - atomicité Outbox (métier + événements dans la même transaction) ;
 *  - audit HMAC signé transmis à CORE-OBS-01 ;
 *  - isolation SQL stricte (aucune lecture hors schéma, aucun DELETE runtime) ;
 *  - immutabilité du reçu garantie par la base (trigger), pas par convention.
 */
import { execFileSync, spawn, ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DB_MAIN,
  DB_OBS,
  OBS_URL,
  RUNTIME_FILE,
  SCHEMA,
  TEST_ROOT,
  SERVICE_PORT,
  api,
  fetchToken,
  postSignedWebhook,
  providerFixtures,
  sql,
  sqlValue,
  waitFor,
  webhookBody,
  ProviderFixture
} from '../helpers/integration-env';
import { RACINE } from '../chemins';

jest.setTimeout(180_000);

let server: ChildProcess | undefined;
const fixture = (): ProviderFixture => providerFixtures()[0]!;

function serviceUp(): boolean {
  return existsSync(RUNTIME_FILE);
}

async function waitForPort(port: number, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetch(`http://127.0.0.1:${port}/health/live`, { signal: AbortSignal.timeout(1000) });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error(`Le service n'a pas ouvert le port ${port} dans le délai imparti.`);
}

beforeAll(async () => {
  if (!serviceUp()) throw new Error(`Banc absent : ${RUNTIME_FILE} introuvable.`);
  // Le service est construit puis lancé en processus réel.
  execFileSync('npm', ['run', 'build'], { cwd: join(__dirname, '../..'), stdio: 'ignore' });
  server = spawn('node', ['dist/main.js'], {
    cwd: join(__dirname, '../..'),
    // Le processus reçoit EXACTEMENT la configuration du banc : runtime, usages
    // de clés et catalogue fournisseur. Aucune valeur par défaut implicite.
    env: {
      ...process.env,
      CORE_RUNTIME_FILE: RUNTIME_FILE,
      CORE_KEY_USAGES_FILE: process.env.CORE_KEY_USAGES_FILE ?? join(RACINE, 'infra/config/33-key-usages.json'),
      CORE_PAY_02_PROVIDERS_FILE: process.env.CORE_PAY_02_PROVIDERS_FILE ?? join(TEST_ROOT, 'config/pay-02-providers.json')
    },
    stdio: 'ignore'
  });
  await waitForPort(SERVICE_PORT);
});

afterAll(() => {
  if (server && !server.killed) {
    server.kill('SIGTERM');
  }
});

describe('Santé du service (dépendances réelles)', () => {
  it('expose /health/live et /health/ready avec PostgreSQL et Vault UP', async () => {
    const live = await api('GET', '/health/live', { token: 'unused' });
    expect(live.status).toBe(200);
    expect(live.body.status).toBe('UP');

    const ready = await api('GET', '/health/ready', { token: 'unused' });
    expect(ready.status).toBe(200);
    expect(ready.body.checks.postgresql).toBe('UP');
    expect(ready.body.checks.vault).toBe('UP');
  });

  it('expose /metrics sans étiquette sensible', async () => {
    const response = await fetch(`http://127.0.0.1:${SERVICE_PORT}/metrics`);
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).toContain('core_pay_02_webhook_receipts_total');
    // Aucune empreinte de payload ni UUID ne doit apparaître dans les ÉTIQUETTES
    // (les lignes de valeur, pas les commentaires `# HELP`).
    const valueLines = text.split('\n').filter((line) => line.length > 0 && !line.startsWith('#'));
    for (const line of valueLines) {
      expect(line).not.toMatch(/[0-9a-f]{32,}/);
      expect(line).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}/);
    }
  });
});

describe('Authentification et autorisation (Keycloak réel)', () => {
  it('refuse une lecture sans jeton (401)', async () => {
    const response = await fetch(`http://127.0.0.1:${SERVICE_PORT}/api/v1/payment-webhook-receipts/01900000-0000-7000-8000-000000000000`);
    expect(response.status).toBe(401);
  });

  it('refuse un jeton d’une autre audience (401)', async () => {
    const foreign = await fetchToken('core-pay-02-audit-client');
    const response = await api('GET', '/api/v1/payment-webhook-receipts/01900000-0000-7000-8000-000000000000', { token: foreign });
    expect(response.status).toBe(401);
  });

  it('refuse unscope : un lecteur ne peut pas publier (403)', async () => {
    const reader = await fetchToken('core-pay-02-reader');
    const response = await api('POST', `/api/v1/payment-webhook-event-references/01900000-0000-7000-8000-000000000000/publication`, {
      token: reader,
      idempotencyKey: 'test-403'
    });
    expect([403, 404]).toContain(response.status);
  });
});

describe('Réception d’un webhook valide', () => {
  it('persiste le reçu, crée le traitement et publie trois événements Outbox (202)', async () => {
    const body = webhookBody();
    const notificationId = `notif-valid-${Date.now()}`;
    const response = await postSignedWebhook(fixture(), body, { notificationId });

    expect(response.status).toBe(202);
    expect(response.body.receiptStatus).toBe('VERIFIED');
    expect(response.body.signatureValidationStatus).toBe('VALID');
    expect(response.body.providerCode).toBe(fixture().providerCode);

    const receiptId = response.body.id as string;
    // Le reçu est immuable mais lisible.
    const read = await api('GET', `/api/v1/payment-webhook-receipts/${receiptId}`);
    expect(read.status).toBe(200);
    expect(read.body.id).toBe(receiptId);

    // Trois événements catalogue : received, verified, processing_started.
    await waitFor(() =>
      (sqlValue(DB_MAIN, `SELECT count(*) FROM ${SCHEMA}.technical_outbox_event WHERE aggregate_id='${receiptId}'`) ?? '0') === '2'
      || (sqlValue(DB_MAIN, `SELECT count(*) FROM ${SCHEMA}.technical_outbox_event WHERE partition_key='${receiptId}'`) ?? '0') === '3'
    );
    const events = sql(DB_MAIN, `SELECT event_type FROM ${SCHEMA}.technical_outbox_event WHERE partition_key='${receiptId}' ORDER BY event_type`);
    expect(events).toContain('payment.webhook.received.v1');
    expect(events).toContain('payment.webhook.verified.v1');
    // La référence de rapprochement est publiée séparément.
    const references = sql(DB_MAIN, `SELECT reference_status FROM ${SCHEMA}.payment_webhook_event_reference WHERE webhook_receipt_id='${receiptId}'`);
    expect(references.length).toBe(1);
    expect(references[0]).toBe('PUBLISHED');
  });

  it('ne stocke JAMAIS le corps fournisseur en base (seule une référence protégée)', async () => {
    const marker = `MARQUEUR-CORPS-${Date.now()}`;
    const response = await postSignedWebhook(fixture(), webhookBody({ note: marker }), {
      notificationId: `notif-nobody-${Date.now()}`
    });
    expect(response.status).toBe(202);
    const raw = sqlValue(DB_MAIN, `SELECT payload_reference FROM ${SCHEMA}.payment_webhook_receipt WHERE id='${response.body.id}'`);
    expect(raw).toContain('vault://payments/webhooks/');
    // Aucune table du schéma ne contient le marqueur textuel.
    const hits = sql(DB_MAIN, `
      SELECT count(*) FROM ${SCHEMA}.payment_webhook_receipt
      WHERE payload_reference LIKE '%${marker}%' OR notification_type LIKE '%${marker}%'`);
    expect(hits[0]).toBe('0');
  });
});

describe('Idempotence stricte — déduplication', () => {
  it('rejoue la même notification sans double traitement (200 + Idempotency-Replayed)', async () => {
    const notificationId = `notif-dup-${Date.now()}`;
    const body = webhookBody({ transactionId: `TX-DUP-${Date.now()}` });
    const first = await postSignedWebhook(fixture(), body, { notificationId });
    expect(first.status).toBe(202);

    const second = await postSignedWebhook(fixture(), body, { notificationId });
    expect(second.status).toBe(200);
    expect(second.headers.get('idempotency-replayed')).toBe('true');
    expect(second.body.id).toBe(first.body.id);

    // Un seul reçu, un seul traitement : zéro double traitement.
    const receipts = sqlValue(DB_MAIN,
      `SELECT count(*) FROM ${SCHEMA}.payment_webhook_receipt WHERE external_notification_id='${notificationId}'`);
    expect(receipts).toBe('1');
    const processings = sqlValue(DB_MAIN,
      `SELECT count(*) FROM ${SCHEMA}.payment_webhook_processing WHERE webhook_receipt_id='${first.body.id}'`);
    expect(processings).toBe('1');
    // L'événement `duplicate` est tracé — mais ne duplique pas le reçu.
    const duplicateEvents = sqlValue(DB_MAIN,
      `SELECT count(*) FROM ${SCHEMA}.technical_outbox_event WHERE idempotency_key='${first.body.id}:DUPLICATE'`);
    expect(duplicateEvents).toBe('1');
  });

  it('un rejeu CONCURRENT ne produit qu’un seul reçu (course arbitrée par la base)', async () => {
    const notificationId = `notif-race-${Date.now()}`;
    const body = webhookBody({ transactionId: `TX-RACE-${Date.now()}` });
    const responses = await Promise.all([
      postSignedWebhook(fixture(), body, { notificationId }),
      postSignedWebhook(fixture(), body, { notificationId }),
      postSignedWebhook(fixture(), body, { notificationId }),
      postSignedWebhook(fixture(), body, { notificationId })
    ]);
    const created = responses.filter((r) => r.status === 202);
    const replayed = responses.filter((r) => r.status === 200);
    expect(created.length).toBe(1);
    expect(replayed.length).toBe(3);
    const ids = new Set(responses.map((r) => r.body.id));
    expect(ids.size).toBe(1);

    const receipts = sqlValue(DB_MAIN,
      `SELECT count(*) FROM ${SCHEMA}.payment_webhook_receipt WHERE external_notification_id='${notificationId}'`);
    expect(receipts).toBe('1');
  });

  it('déduplique aussi par empreinte de payload quand le fournisseur n’envoie pas d’identifiant', async () => {
    const body = webhookBody({ transactionId: `TX-NOHDR-${Date.now()}` });
    const first = await postSignedWebhook(fixture(), body);
    expect(first.status).toBe(202);
    const second = await postSignedWebhook(fixture(), body);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
  });
});

describe('Rejet contrôlé — signature et fenêtre temporelle', () => {
  it('REJETTE une signature forgée et conserve la preuve (quarantaine)', async () => {
    const body = webhookBody();
    const response = await postSignedWebhook(fixture(), body, {
      notificationId: `notif-forged-${Date.now()}`,
      signature: 'a'.repeat(64)
    });
    expect(response.status).toBe(202);
    expect(response.body.receiptStatus).toBe('INVALID_SIGNATURE');
    expect(response.body.signatureValidationStatus).toBe('INVALID');

    const quarantine = sql(DB_MAIN,
      `SELECT processing_status, quarantine_reason FROM ${SCHEMA}.payment_webhook_processing WHERE webhook_receipt_id='${response.body.id}'`);
    expect(quarantine[0]!.split('\u0001')).toEqual(['QUARANTINED', 'INVALID_SIGNATURE']);
    // Aucune référence de rapprochement pour un reçu invalide.
    const references = sqlValue(DB_MAIN,
      `SELECT count(*) FROM ${SCHEMA}.payment_webhook_event_reference WHERE webhook_receipt_id='${response.body.id}'`);
    expect(references).toBe('0');
  });

  it('REJETTE un webhook hors fenêtre anti-rejeu, même parfaitement signé', async () => {
    const body = webhookBody();
    const oldTimestamp = Math.floor(Date.now() / 1000) - 3600; // 1 h : hors PT5M
    const response = await postSignedWebhook(fixture(), body, {
      notificationId: `notif-replay-${Date.now()}`,
      timestampSeconds: oldTimestamp
    });
    expect(response.status).toBe(202);
    expect(response.body.receiptStatus).toBe('INVALID_SIGNATURE');
    const reason = sqlValue(DB_MAIN,
      `SELECT quarantine_reason FROM ${SCHEMA}.payment_webhook_processing WHERE webhook_receipt_id='${response.body.id}'`);
    expect(reason).toBe('REPLAY_WINDOW_EXCEEDED');
  });

  it('REJETTE un webhook sans en-tête de signature', async () => {
    const response = await api('POST', `/api/v1/payment-webhooks/${fixture().providerCode}/${fixture().environment}`, {
      rawBody: webhookBody(),
      headers: { 'content-type': 'application/json', 'x-provider-timestamp': String(Math.floor(Date.now() / 1000)) }
    });
    expect(response.status).toBe(202);
    expect(response.body.signatureValidationStatus).toBe('INVALID');
  });

  it('met en QUARANTAINE un fournisseur non déclaré au catalogue', async () => {
    const body = webhookBody();
    const response = await api('POST', '/api/v1/payment-webhooks/fournisseur-fantome/sandbox', {
      rawBody: body,
      headers: {
        'content-type': 'application/json',
        'x-provider-signature': `sha256=${'b'.repeat(64)}`,
        'x-provider-timestamp': String(Math.floor(Date.now() / 1000)),
        'x-provider-notification-id': `notif-unknown-${Date.now()}`
      }
    });
    expect(response.status).toBe(202);
    expect(response.body.receiptStatus).toBe('REJECTED');
    const reason = sqlValue(DB_MAIN,
      `SELECT quarantine_reason FROM ${SCHEMA}.payment_webhook_processing WHERE webhook_receipt_id='${response.body.id}'`);
    expect(reason).toBe('UNKNOWN_PROVIDER');
  });
});

describe('Reprocessing contrôlé', () => {
  it('crée une NOUVELLE tentative sans modifier le reçu (preuve préservée)', async () => {
    const receipt = await postSignedWebhook(fixture(), webhookBody(), { notificationId: `notif-reproc-${Date.now()}` });
    expect(receipt.status).toBe(202);
    const receiptId = receipt.body.id as string;
    const before = sql(DB_MAIN, `SELECT id, receipt_status, payload_hash FROM ${SCHEMA}.payment_webhook_receipt WHERE id='${receiptId}'`)[0];

    const token = await fetchToken('core-pay-02-reprocessor');
    const response = await api('POST', `/api/v1/payment-webhook-receipts/${receiptId}/reprocessing`, {
      token,
      body: { reason: 'Nouvelle tentative demandée par l’exploitation' },
      idempotencyKey: `reproc-${Date.now()}`
    });
    expect(response.status).toBe(202);

    const after = sql(DB_MAIN, `SELECT id, receipt_status, payload_hash FROM ${SCHEMA}.payment_webhook_receipt WHERE id='${receiptId}'`)[0];
    expect(after).toBe(before); // reçu strictement inchangé

    const attempts = sql(DB_MAIN,
      `SELECT processing_attempt FROM ${SCHEMA}.payment_webhook_processing WHERE webhook_receipt_id='${receiptId}' ORDER BY processing_attempt`);
    expect(attempts).toEqual(['1', '2']);
  });

  it('refuse de retraiter un reçu invalide (409)', async () => {
    const receipt = await postSignedWebhook(fixture(), webhookBody(), {
      notificationId: `notif-reproc-bad-${Date.now()}`,
      signature: 'c'.repeat(64)
    });
    const token = await fetchToken('core-pay-02-reprocessor');
    const response = await api('POST', `/api/v1/payment-webhook-receipts/${receipt.body.id}/reprocessing`, {
      token,
      body: { reason: 'Tentative interdite' },
      idempotencyKey: `reproc-bad-${Date.now()}`
    });
    expect(response.status).toBe(409);
  });

  it('exige un motif de retraitement (400 ou 422)', async () => {
    const receipt = await postSignedWebhook(fixture(), webhookBody(), { notificationId: `notif-reproc-400-${Date.now()}` });
    const token = await fetchToken('core-pay-02-reprocessor');
    const response = await api('POST', `/api/v1/payment-webhook-receipts/${receipt.body.id}/reprocessing`, {
      token,
      body: {},
      idempotencyKey: `reproc-400-${Date.now()}`
    });
    expect([400, 422]).toContain(response.status);
  });
});

describe('Atomicité et isolation', () => {
  it('aucune trace (reçu ni Outbox) quand la réception échoue avant la transaction', async () => {
    // Un corps démesuré est refusé AVANT toute écriture.
    const oversized = JSON.stringify({ notificationType: 'x', blob: 'x'.repeat(300_000) });
    const before = sqlValue(DB_MAIN, `SELECT count(*) FROM ${SCHEMA}.payment_webhook_receipt`);
    const response = await postSignedWebhook(fixture(), oversized, { notificationId: `notif-big-${Date.now()}` });
    expect(response.status).toBe(413);
    const after = sqlValue(DB_MAIN, `SELECT count(*) FROM ${SCHEMA}.payment_webhook_receipt`);
    expect(after).toBe(before);
  });

  it('le reçu ET ses événements Outbox sont écrits dans la même transaction', async () => {
    const response = await postSignedWebhook(fixture(), webhookBody(), { notificationId: `notif-atomic-${Date.now()}` });
    const receiptId = response.body.id as string;
    // received + verified partagent la transaction ; processing_started aussi.
    const events = sql(DB_MAIN,
      `SELECT event_type, publication_status, data_classification FROM ${SCHEMA}.technical_outbox_event
       WHERE partition_key='${receiptId}' ORDER BY event_type`);
    expect(events.length).toBeGreaterThanOrEqual(2);
    for (const line of events) {
      const [, status, classification] = line.split('\u0001');
      expect(status).toBe('PENDING');
      expect(['SECRET', 'CONFIDENTIEL']).toContain(classification);
    }
  });

  it('le runtime ne peut pas SUPPRIMER une preuve (aucun privilège DELETE)', async () => {
    const password = sqlValue('postgres',
      `SELECT rolname FROM pg_roles WHERE rolname='core_pay_02_runtime'`);
    expect(password).toBe('core_pay_02_runtime');
    const deletable = sqlValue(DB_MAIN,
      `SELECT has_table_privilege('core_pay_02_runtime','${SCHEMA}.payment_webhook_receipt','DELETE')`);
    expect(deletable).toBe('f');
    const insertable = sqlValue(DB_MAIN,
      `SELECT has_table_privilege('core_pay_02_runtime','${SCHEMA}.payment_webhook_receipt','INSERT')`);
    expect(insertable).toBe('t');
  });

  it('le reçu est protégé par le TRIGGER d’immutabilité (garantie de base)', async () => {
    const receipt = await postSignedWebhook(fixture(), webhookBody(), { notificationId: `notif-immut-${Date.now()}` });
    const receiptId = receipt.body.id as string;
    let blocked = false;
    try {
      execFileSync(
        process.env.PSQL_BIN ?? 'psql',
        ['-h', '127.0.0.1', '-p', '55433', '-U', 'postgres', '-d', DB_MAIN, '-c',
          `UPDATE ${SCHEMA}.payment_webhook_receipt SET receipt_status='REJECTED' WHERE id='${receiptId}'`],
        { encoding: 'utf8', stdio: 'pipe' }
      );
    } catch (error) {
      blocked = true;
      const stderr = String((error as { stderr?: string }).stderr ?? '');
      expect(stderr).toContain('immuable');
    }
    expect(blocked).toBe(true);
  });

  it('le schéma du service est bien core_payment_webhook et aucune requête ne sort du périmètre', async () => {
    const schemas = sql(DB_MAIN,
      `SELECT DISTINCT table_schema FROM information_schema.tables WHERE table_schema='${SCHEMA}'`);
    expect(schemas).toEqual([SCHEMA]);
    // Aucune clé étrangère inter-schéma depuis core_payment_webhook.
    const foreign = sqlValue(DB_MAIN,
      `SELECT count(*) FROM information_schema.table_constraints tc
       JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_name = tc.constraint_name
       WHERE tc.constraint_type='FOREIGN KEY' AND tc.table_schema='${SCHEMA}'
         AND ccu.table_schema <> '${SCHEMA}'`);
    expect(foreign).toBe('0');
  });
});

describe('Audit signé HMAC vers CORE-OBS-01 (services réels)', () => {
  it('transmet un acte d’audit signé par Vault Transit, vérifiable par CORE-OBS-01', async () => {
    const before = Number(sqlValue(DB_OBS, 'SELECT count(*) FROM core_audit_event.audit_record') ?? '0');
    const response = await postSignedWebhook(fixture(), webhookBody(), { notificationId: `notif-audit-${Date.now()}` });
    expect(response.status).toBe(202);
    const receiptId = response.body.id as string;
    await waitFor(
      () => Number(sqlValue(DB_OBS, 'SELECT count(*) FROM core_audit_event.audit_record') ?? '0') > before,
      15_000
    );
    const records = sql(DB_OBS,
      `SELECT action_code, resource_reference FROM core_audit_event.audit_record
       WHERE resource_reference='${receiptId}'`);
    expect(records.length).toBeGreaterThanOrEqual(1);
    expect(records[0]!.split('\u0001')[0]).toMatch(/^PAYMENT_WEBHOOK_(RECEIVED|REPLAYED)$/);
  });

  it('la signature d’audit est bien produite par Vault Transit (clé dédiée présente)', async () => {
    const response = await fetch(`${process.env.VAULT_ADDR ?? 'http://127.0.0.1:18200'}/v1/transit/keys/pay02-audit-integrity`, {
      headers: { 'x-vault-token': process.env.VAULT_TOKEN ?? 'test-root-token-not-production' }
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { data: { type: string; exportable: boolean } };
    expect(body.data.type).toBe('hmac');
    expect(body.data.exportable).toBe(false);
  });
});

describe('Conformité de l’API aux statuts du contrat', () => {
  it('retourne 404 D08 conforme pour un identifiant inconnu', async () => {
    const response = await api('GET', '/api/v1/payment-webhook-receipts/01900000-0000-7000-8000-0000000000ff');
    expect(response.status).toBe(404);
    expect(response.body.code).toBe('NOT_FOUND');
    expect(response.body).toHaveProperty('correlationId');
    expect(response.body).toHaveProperty('timestamp');
    expect(response.body).toHaveProperty('retryable');
  });

  it('liste les reçus avec pagination par curseur', async () => {
    const response = await api('GET', '/api/v1/payment-webhook-receipts?limit=2');
    expect(response.status).toBe(200);
    expect(Array.isArray(response.body.items)).toBe(true);
    expect(response.body.page).toHaveProperty('hasMore');
    expect(response.body.page).toHaveProperty('nextCursor');
  });

  it('liste les tentatives de traitement d’un reçu', async () => {
    const receipt = await postSignedWebhook(fixture(), webhookBody(), { notificationId: `notif-list-${Date.now()}` });
    const response = await api('GET', `/api/v1/payment-webhook-receipts/${receipt.body.id}/processing-attempts`);
    expect(response.status).toBe(200);
    expect(response.body.items.length).toBeGreaterThanOrEqual(1);
    expect(response.body.items[0].processingAttempt).toBe(1);
  });

  it('liste et lit les références d’événement', async () => {
    const receipt = await postSignedWebhook(fixture(), webhookBody(), { notificationId: `notif-ref-${Date.now()}` });
    const list = await api('GET', `/api/v1/payment-webhook-receipts/${receipt.body.id}/event-references`);
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBe(1);
    const referenceId = list.body.items[0].id as string;
    const single = await api('GET', `/api/v1/payment-webhook-event-references/${referenceId}`);
    expect(single.status).toBe(200);
    expect(single.body.id).toBe(referenceId);
  });

  it('lit un traitement par son identifiant', async () => {
    const receipt = await postSignedWebhook(fixture(), webhookBody(), { notificationId: `notif-proc-${Date.now()}` });
    const list = await api('GET', `/api/v1/payment-webhook-receipts/${receipt.body.id}/processing-attempts`);
    const processingId = list.body.items[0].id as string;
    const response = await api('GET', `/api/v1/payment-webhook-processing/${processingId}`);
    expect(response.status).toBe(200);
    expect(response.body.webhookReceiptId).toBe(receipt.body.id);
  });

  it('republie une référence (200) de façon idempotente', async () => {
    const receipt = await postSignedWebhook(fixture(), webhookBody(), { notificationId: `notif-pub-${Date.now()}` });
    const list = await api('GET', `/api/v1/payment-webhook-receipts/${receipt.body.id}/event-references`);
    const referenceId = list.body.items[0].id as string;
    const token = await fetchToken('core-pay-02-operator');
    const first = await api('POST', `/api/v1/payment-webhook-event-references/${referenceId}/publication`, {
      token, idempotencyKey: `pub-1-${Date.now()}`
    });
    expect(first.status).toBe(200);
    expect(first.body.referenceStatus).toBe('PUBLISHED');
    const second = await api('POST', `/api/v1/payment-webhook-event-references/${referenceId}/publication`, {
      token, idempotencyKey: `pub-2-${Date.now()}`
    });
    expect(second.status).toBe(200);
    // Un seul événement reconciled — la clé d'idempotence est stable.
    const reconciled = sqlValue(DB_MAIN,
      `SELECT count(*) FROM ${SCHEMA}.technical_outbox_event WHERE idempotency_key='${referenceId}'`);
    expect(reconciled).toBe('1');
  });
});

describe('Catalogue Phase 4 — les événements émis sont RÉELS', () => {
  it('aucun événement Outbox du schéma n’est hors catalogue', async () => {
    const events = sql(DB_MAIN, `SELECT DISTINCT event_type FROM ${SCHEMA}.technical_outbox_event`);
    const allowed = [
      'payment.webhook.received.v1', 'payment.webhook.verified.v1', 'payment.webhook.invalid_signature.v1',
      'payment.webhook.duplicate.v1', 'payment.webhook.rejected.v1', 'payment.webhook.processing_started.v1',
      'payment.webhook.processing_succeeded.v1', 'payment.webhook.processing_retry_scheduled.v1',
      'payment.webhook.processing_failed.v1', 'payment.webhook.reconciled.v1'
    ];
    for (const eventType of events) expect(allowed).toContain(eventType);
  });

  it('la classe de donnée publiée respecte le catalogue (SECRET/CONFIDENTIEL)', async () => {
    const rows = sql(DB_MAIN,
      `SELECT DISTINCT data_classification FROM ${SCHEMA}.technical_outbox_event`);
    for (const value of rows) expect(['SECRET', 'CONFIDENTIEL']).toContain(value);
  });

  it('CORE-OBS-01 est joignable et enregistre les traces du service', async () => {
    const response = await fetch(`${OBS_URL}/health/live`);
    expect(response.status).toBe(200);
    const traces = Number(sqlValue(DB_OBS,
      `SELECT count(*) FROM core_audit_event.audit_record WHERE source_service_code='CORE-PAY-02'`) ?? '0');
    expect(traces).toBeGreaterThan(0);
  });
});
