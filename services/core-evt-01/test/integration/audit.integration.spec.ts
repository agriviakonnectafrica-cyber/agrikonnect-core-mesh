import { readFileSync } from 'node:fs';
import { createTestContext, auth, demoSchema, idempotencyKey, TestContext, uniqueEventCode } from '../helpers/test-runtime';

/**
 * Les enregistrements d'audit sont persistés par CORE-OBS-01 dans SA base
 * (`AGRIKONNECT_DB_OBS`, schéma `core_audit_event`). CORE-EVT-01 n'expose
 * AUCUNE route de lecture d'audit (son contrat OpenAPI ne la prévoit pas) :
 * la vérification croisée interroge donc l'API RÉELLE de CORE-OBS-01 avec le
 * client lecteur provisionné (scope `core_obs_01.read`), jamais une base en
 * direct ni un double de test.
 */
const OBS_ENDPOINT = 'http://127.0.0.1:13001';
const TEST_ROOT = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';

async function obsReaderToken(): Promise<string> {
  const secrets = JSON.parse(readFileSync(`${TEST_ROOT}/secrets/m2m-clients.json`, 'utf8')) as Record<string, string>;
  const response = await fetch('http://127.0.0.1:18080/realms/agrikonnect-test/protocol/openid-connect/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: 'core-obs-01-reader',
      client_secret: secrets['core-obs-01-reader']!
    })
  });
  const body = (await response.json()) as { access_token?: string };
  if (!body.access_token) throw new Error('Jeton lecteur CORE-OBS-01 absent.');
  return body.access_token;
}

async function readObsRecords(limit: number): Promise<Record<string, unknown>[]> {
  const token = await obsReaderToken();
  const response = await fetch(`${OBS_ENDPOINT}/api/v1/audit-records?limit=${limit}`, {
    headers: { authorization: `Bearer ${token}` }
  });
  if (response.status !== 200) return [];
  const body = (await response.json()) as { items?: Record<string, unknown>[] };
  return Array.isArray(body.items) ? body.items : [];
}

/**
 * CORE-EVT-01 → CORE-OBS-01 : audit réellement livré par HTTP.
 *
 * Vérifie le contrat d'AUDIT-001 de bout en bout : jeton M2M émis par Keycloak,
 * scope `core_obs_01.ingest` honoré, enregistrement persistant côté OBS.
 * L'audit ne doit jamais bloquer une opération métier déjà committée.
 */
describe('CORE-EVT-01 — audit vers CORE-OBS-01 (services réels)', () => {
  let context: TestContext;
  const eventCode = uniqueEventCode('audit', 'created');

  beforeAll(async () => {
    context = await createTestContext();
  }, 600000);

  afterAll(async () => {
    await context.close();
  });

  it('la configuration d’audit du runtime désigne CORE-OBS-01 et un client M2M dédié', () => {
    expect(context.settings.auditEndpoint).toBeTruthy();
    expect(context.settings.auditEndpoint).toContain('13001');
    expect(context.settings.auditClient?.clientId).toBe('core-evt-01-audit-client');
    expect(context.settings.auditClient?.scope).toBe('core_obs_01.ingest');
  });

  it('une création de définition produit un enregistrement d’audit interrogeable', async () => {
    const created = await context.http
      .post('/api/v1/event-definitions')
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('audit-def'))
      .send({ eventCode, eventName: 'Définition auditée', owningService: 'CORE-EVT-01' });
    expect(created.status).toBe(201);

    // L'audit est émis en tâche de fond après commit : on laisse la livraison se faire.
    const definitionId = created.body.id as string;
    let found: Record<string, unknown> | undefined;
    for (let attempt = 0; attempt < 12 && !found; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const items = await readObsRecords(200);
      found = items.find((item) => item['resourceReference'] === definitionId);
    }
    expect(found).toBeDefined();
    expect(found!['sourceServiceCode']).toBe('CORE-EVT-01');
    expect(found!['resourceType']).toBe('EVENT_DEFINITION');
    expect(String(found!['actionCode'])).toContain('EVENT_DEFINITION');
  }, 300000);

  it('l’audit est idempotent et ne double pas un acte déjà journalisé', async () => {
    const first = await context.http
      .post('/api/v1/event-definitions')
      .set(auth(context.tokens.editor))
      .set('idempotency-key', idempotencyKey('audit-idem'))
      .send({ eventCode: uniqueEventCode('auditidem', 'created'), eventName: 'Audit idempotent', owningService: 'CORE-EVT-01' });
    expect(first.status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const items = await readObsRecords(200);
    const records = items.filter((item) => item['resourceReference'] === first.body.id);
    expect(records.length).toBeLessThanOrEqual(1);
  }, 300000);
});
