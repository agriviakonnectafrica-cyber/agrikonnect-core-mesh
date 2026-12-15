/**
 * Preuve d'audit CORE-EVT-01 → CORE-OBS-01 (sans passer par ts-jest).
 *
 * 1. émet un jeton M2M réel pour `core-evt-01-audit-client` (Keycloak) ;
 * 2. poste un enregistrement d'audit sur CORE-OBS-01 avec ce jeton ;
 * 3. relit l'enregistrement par l'API de consultation et vérifie son contenu ;
 * 4. vérifie la contrainte d'idempotence (même clé => un seul enregistrement).
 *
 * Usage : node evidence/tests/evt01-audit-proof.mjs
 */
const TEST_ROOT = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
const OBS = process.env.OBS_ENDPOINT ?? 'http://127.0.0.1:13001';
const KC = process.env.KC_ENDPOINT ?? 'http://127.0.0.1:18080';

const fs = await import('node:fs');
// Deux jeux de clients : ceux d'EVT-01 (audit) et ceux d'OBS (consultation).
const secrets = {
  ...JSON.parse(fs.readFileSync(`${TEST_ROOT}/secrets/m2m-clients.json`, 'utf8')),
  ...JSON.parse(fs.readFileSync(`${TEST_ROOT}/secrets/evt-01-m2m-clients.json`, 'utf8'))
};

async function token(clientId) {
  const response = await fetch(`${KC}/realms/agrikonnect-test/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials', client_id: clientId, client_secret: secrets[clientId]
    })
  });
  if (!response.ok) throw new Error(`Jeton refusé pour ${clientId} : ${response.status}`);
  return (await response.json()).access_token;
}

const checks = [];
function check(label, condition, detail = '') {
  checks.push({ label, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
}

const auditToken = await token('core-evt-01-audit-client');
check('Jeton M2M émis pour core-evt-01-audit-client', auditToken.split('.').length === 3);

const reference = `proof-${Date.now().toString(36)}`;
const idempotencyKey = `evt01-audit-proof-${reference}`;
const body = {
  auditEventCode: 'core.evt.event_registry.action',
  eventVersion: '1.0.0',
  sourceServiceCode: 'CORE-EVT-01',
  sourceSystemCode: 'CORE-EVT-01',
  actorType: 'TECHNICAL',
  actorReference: 'preuve-directe',
  actionCode: 'EVENT_SCHEMA_VERSION_PUBLISHED',
  resourceType: 'EVENT_SCHEMA_VERSION',
  resourceReference: reference,
  result: 'SUCCESS',
  correlationId: '01920000-0000-7000-8000-00000000c0de',
  causationId: null,
  eventData: { version: '1.0.0', compatibilityMode: 'BACKWARD' },
  occurredAt: new Date().toISOString()
};

const post = async () => fetch(`${OBS}/api/v1/audit-records`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    authorization: `Bearer ${auditToken}`,
    'idempotency-key': idempotencyKey
  },
  body: JSON.stringify(body)
});

const first = await post();
check('Ingestion d’audit acceptée par CORE-OBS-01', [200, 201].includes(first.status), `HTTP ${first.status}`);
const firstBody = await first.json().catch(() => ({}));
if (first.status >= 300) console.log('  réponse:', JSON.stringify(firstBody).slice(0, 300));

const replay = await post();
check('Rejeu avec la même clé accepté sans duplication', [200, 201, 409].includes(replay.status), `HTTP ${replay.status}`);

// La lecture se fait avec un jeton `reader` (scope de consultation).
// La consultation exige le scope `core_obs_01.read`, détenu par le client reader d'OBS.
const readerToken = await token('core-obs-01-reader');
const list = await fetch(`${OBS}/api/v1/audit-records?limit=200`, {
  headers: { authorization: `Bearer ${readerToken}` }
});
check('Consultation de l’audit autorisée', list.status === 200, `HTTP ${list.status}`);
const page = await list.json().catch(() => ({ items: [] }));
const matching = (page.items ?? []).filter((item) => item.resourceReference === reference);
check('Enregistrement retrouvé côté OBS', matching.length >= 1, `${matching.length} ligne(s)`);
if (matching[0]) {
  check('sourceServiceCode = CORE-EVT-01', matching[0].sourceServiceCode === 'CORE-EVT-01');
  check('actionCode conservé', matching[0].actionCode === body.actionCode);
  check('correlationId propagé', matching[0].correlationId === body.correlationId);
  check('Chaîne d’intégrité présente (HMAC)', Boolean(matching[0].integrityHash ?? matching[0].recordHash ?? matching[0].hash));
}
check('Pas de doublon après rejeu', matching.length <= 1, `${matching.length} ligne(s)`);

const failed = checks.filter((entry) => !entry.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} vérifications OK`);
process.exit(failed.length === 0 ? 0 : 1);
