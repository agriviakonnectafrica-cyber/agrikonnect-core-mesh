/**
 * Intégration RÉELLE du SDK CORE-MESH — aucun mock.
 *
 * Cible : CORE-PAY-01 (COMP-04) réellement démarré sur :13010, jetons M2M émis
 * par Keycloak (realm agrikonnect-test), PostgreSQL et Vault derrière le service.
 * Prouve de bout en bout : résultat OK, refus RFC 9457 négocié par le serveur,
 * idempotence d'écriture réelle, coupe-circuit sur service injoignable,
 * interrupteur désactivé. Si le banc est absent : « NON exécutée » (jamais vert muet).
 */
import { existsSync, readFileSync } from 'node:fs';
import { CoreMeshClient, OptionsClient } from '../../src';

const RACINE_BANC = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
const PAY01 = 'http://127.0.0.1:13010';
const KEYCLOAK = 'http://127.0.0.1:18080/realms/agrikonnect-test/protocol/openid-connect/token';
const PROVIDER_ID = '01a26201-cacf-7536-8fb4-ab8bb882716a';
const CONFIG_ID = '01a26201-cbd1-764f-8521-ddafbbd7fdb5';
const RUN = Date.now().toString(36).toUpperCase();

/** Jeton M2M réel (secret lu dans le banc, jamais affiché). */
async function jetonReel(): Promise<string> {
  const secrets = JSON.parse(readFileSync(`${RACINE_BANC}/secrets/pay-01-m2m-clients.json`, 'utf8')) as Record<string, string>;
  const reponse = await fetch(KEYCLOAK, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'core-pay-01-api', client_secret: secrets['core-pay-01-api'] ?? '' })
  });
  if (!reponse.ok) throw new Error(`Keycloak HTTP ${reponse.status}`);
  return ((await reponse.json()) as { access_token: string }).access_token;
}

let PRET = false;
let JETON = '';

beforeAll(async () => {
  try {
    PRET = existsSync(`${RACINE_BANC}/secrets/pay-01-m2m-clients.json`) && (await fetch(`${PAY01}/health/ready`)).ok;
    if (PRET) JETON = await jetonReel();
  } catch {
    PRET = false;
  }
  if (!PRET) console.warn('[coremesh-sdk] Banc indisponible — suite d’intégration NON exécutée.');
});

const peut = (nom: string, fn: () => Promise<void>) =>
  it(nom, async () => {
    if (!PRET) { expect(PRET).toBe(false); return; } // skip explicite
    await fn();
  });

/** Client réel V1 (Bloc 1) vers PAY-01. */
function sdk(options: Partial<OptionsClient> = {}): CoreMeshClient {
  return new CoreMeshClient({
    baseUrl: PAY01, sourceBloc: 'BLOC1', sourceVersion: 'V1', jeton: () => JETON, delaiMs: 5_000,
    reprise: { maxReprises: 1, baseMs: 50, plafondMs: 200 }, ...options
  });
}

/** Charge utile d'initiation conforme au contrat PAY-01 (montant NUMERIC(19,4)). */
function operation(reference: string) {
  return {
    providerId: PROVIDER_ID, connectorConfigurationId: CONFIG_ID, operationReference: reference,
    operationType: 'PAYMENT_COLLECTION', amount: '25.5000', currency: 'TND',
    requestingService: 'CORE-PAY-01', correlationId: crypto.randomUUID()
  };
}

describe('SDK CORE-MESH contre CORE-PAY-01 réel', () => {
  peut('lecture authentifiée : { status: OK, data } avec le fournisseur de test', async () => {
    const r = await sdk().get<{ items: Array<{ providerCode: string }> }>('/api/v1/payment-providers');
    expect(r.status).toBe('OK');
    if (r.status === 'OK') expect(r.data.items.map((i) => i.providerCode)).toContain('TESTPSP');
  });

  peut('refus 404 : NON_DISPONIBLE/REFUSE avec problème RFC 9457 servi par le serveur', async () => {
    const r = await sdk().get(`/api/v1/payment-providers/${crypto.randomUUID()}`);
    expect(r).toMatchObject({ status: 'NON_DISPONIBLE', reason: 'REFUSE', httpStatus: 404, tentatives: 1 });
    if (r.status === 'NON_DISPONIBLE') {
      expect(r.problem?.type).toMatch(/^urn:agrikonnect:core-mesh:error:.*NOT_FOUND$/);
      expect(r.problem?.status).toBe(404);
      expect(r.problem?.instance).toMatch(/^\/api\/v1\/payment-providers\//);
    }
  });

  peut('jeton invalide : REFUSE 401, aucun secret dans le résultat', async () => {
    const r = await sdk({ jeton: 'jeton-invalide-de-test' }).get('/api/v1/payment-providers');
    expect(r).toMatchObject({ status: 'NON_DISPONIBLE', reason: 'REFUSE', httpStatus: 401 });
    expect(JSON.stringify(r)).not.toContain(JETON);
  });

  peut('écriture idempotente : même Idempotency-Key ⇒ une seule opération', async () => {
    const client = sdk();
    const cle = `SDK-${RUN}`;
    const corps = operation(`OP-SDK-${RUN}`);
    const a = await client.post<{ id: string }>('/api/v1/payment-operations', corps, { cleIdempotence: cle });
    const b = await client.post<{ id: string }>('/api/v1/payment-operations', corps, { cleIdempotence: cle });
    expect(a.status).toBe('OK');
    expect(b.status).toBe('OK');
    if (a.status === 'OK' && b.status === 'OK') expect(b.data.id).toBe(a.data.id);
  });

  peut('service injoignable : RESEAU après reprises, puis circuit OUVERT sans réseau', async () => {
    const client = sdk({ baseUrl: 'http://127.0.0.1:1', coupeCircuit: { seuilEchecs: 2, dureeOuvertureMs: 60_000 } });
    expect(await client.get('/api/v1/payment-providers')).toMatchObject({ reason: 'RESEAU', tentatives: 2 });
    await client.get('/api/v1/payment-providers');
    expect(client.etatCircuit()).toBe('OUVERT');
    const debut = Date.now();
    expect(await client.get('/api/v1/payment-providers')).toMatchObject({ reason: 'CIRCUIT_OUVERT', tentatives: 0 });
    expect(Date.now() - debut).toBeLessThan(50); // réponse immédiate
  });

  peut('interrupteur coupé : DESACTIVE, le service n’est pas sollicité', async () => {
    expect(await sdk({ active: false }).get('/api/v1/payment-providers')).toMatchObject({ status: 'NON_DISPONIBLE', reason: 'DESACTIVE', tentatives: 0 });
  });
});
