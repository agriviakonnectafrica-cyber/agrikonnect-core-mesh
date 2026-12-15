/**
 * Preuve d'intégration CORE-EVT-01 — cycle de vie, SoD et gouvernance, en HTTP réel.
 *
 * Contourne volontairement Jest (compilation ts-jest impossible sur un hôte
 * limité à 2 Go) mais ne mocke RIEN : le service sous test est le binaire réel
 * sur :13004, adossé à AGRIKONNECT_DB_02, Vault KV v2, Redis et Keycloak.
 *
 * Usage : node evidence/tests/evt01-lifecycle-proof.mjs
 */
const TEST_ROOT = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
const BASE = process.env.EVT_BASE ?? 'http://127.0.0.1:13004';
const KC = process.env.KC_ENDPOINT ?? 'http://127.0.0.1:18080';

const fs = await import('node:fs');
const { execFileSync } = await import('node:child_process');

const secrets = JSON.parse(fs.readFileSync(`${TEST_ROOT}/secrets/evt-01-m2m-clients.json`, 'utf8'));
const cache = new Map();

async function token(clientId) {
  const hit = cache.get(clientId);
  if (hit && hit.exp - 60_000 > Date.now()) return hit.value;
  try {
    const probe = await fetch(`${KC}/realms/master`, { signal: AbortSignal.timeout(4000) });
    if (probe.status >= 500) throw new Error('KC 5xx');
  } catch {
    execFileSync('/home/user/AGRIKONNECT/CORE-MESH/infra/scripts/ensure-keycloak.sh', [], { stdio: 'inherit' });
  }
  const response = await fetch(`${KC}/realms/agrikonnect-test/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials', client_id: clientId, client_secret: secrets[clientId]
    })
  });
  if (!response.ok) throw new Error(`Jeton refusé pour ${clientId} : ${response.status}`);
  const body = await response.json();
  cache.set(clientId, { value: body.access_token, exp: Date.now() + (body.expires_in ?? 300) * 1000 });
  return body.access_token;
}

const checks = [];
function check(label, ok, detail = '') {
  checks.push({ label, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
}

const stamp = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`.toLowerCase();
let seq = 0;
const idem = (p) => `${p}-${stamp}-${++seq}`;

async function api(method, path, tokenValue, body, extraHeaders = {}) {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${tokenValue}`,
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...extraHeaders
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  const text = await response.text();
  let parsed;
  try { parsed = text ? JSON.parse(text) : undefined; } catch { parsed = text; }
  return { status: response.status, body: parsed, headers: response.headers };
}

// `editor-publisher` détient write ET publish : c'est lui qui crée le contenu,
// ce qui rend la preuve SoD possible (il ne doit PAS pouvoir publier).
const editorPublisher = await token('core-evt-01-editor-publisher');
const validator = await token('core-evt-01-validator');
const publisher = await token('core-evt-01-publisher');
const admin = await token('core-evt-01-admin');

const schema = (extra = {}) => ({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  additionalProperties: false,
  required: ['entityId'],
  properties: { entityId: { type: 'string', format: 'uuid' }, label: { type: 'string' }, ...extra }
});

// ------------------------------------------------------------- Définitions
const eventCode = `proof.lifecycle${stamp}.created.v1`;
const definition = await api('POST', '/api/v1/event-definitions', editorPublisher,
  { eventCode, eventName: 'Preuve cycle de vie', owningService: 'CORE-EVT-01' },
  { 'idempotency-key': idem('def') });
check('Définition créée en DRAFT (201)', definition.status === 201 && definition.body?.status === 'DRAFT', `HTTP ${definition.status}`);
check('Identifiant UUIDv7', /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab]/.test(definition.body?.id ?? ''));
check('ETag exposé', Boolean(definition.headers.get('etag')));

const definitionId = definition.body.id;
const badService = await api('POST', '/api/v1/event-definitions', editorPublisher,
  { eventCode: `proof.bad${stamp}.created.v1`, eventName: 'x', owningService: 'CORE-INCONNU' },
  { 'idempotency-key': idem('bad') });
check('Service inconnu refusé (422 OWNING_SERVICE_UNKNOWN)',
  badService.status === 422 && badService.body?.code === 'OWNING_SERVICE_UNKNOWN', `HTTP ${badService.status}`);

const duplicate = await api('POST', '/api/v1/event-definitions', editorPublisher,
  { eventCode, eventName: 'Doublon', owningService: 'CORE-EVT-01' }, { 'idempotency-key': idem('dup') });
check('Code dupliqué refusé (409 EVENT_CODE_ALREADY_EXISTS)',
  duplicate.status === 409 && duplicate.body?.code === 'EVENT_CODE_ALREADY_EXISTS', `HTTP ${duplicate.status}`);

// ------------------------------------------------------------- Versions
const v1 = await api('POST', `/api/v1/event-definitions/${definitionId}/schema-versions`, editorPublisher,
  { version: '1.0.0', schemaFormat: 'JSON_SCHEMA_2020_12', schemaDefinition: schema() },
  { 'idempotency-key': idem('v1') });
check('v1.0.0 créée en DRAFT', v1.status === 201 && v1.body?.versionStatus === 'DRAFT', `HTTP ${v1.status}`);

const v11 = await api('POST', `/api/v1/event-definitions/${definitionId}/schema-versions`, editorPublisher,
  { version: '1.1.0', schemaFormat: 'JSON_SCHEMA_2020_12', schemaDefinition: schema({ tenantId: { type: 'string' } }) },
  { 'idempotency-key': idem('v11') });
check('v1.1.0 (champ OPTIONNEL ajouté) ACCEPTÉE — BACKWARD', v11.status === 201, `HTTP ${v11.status}`);

const brokenProps = { entityId: { type: 'string', format: 'uuid' } };
const v12 = await api('POST', `/api/v1/event-definitions/${definitionId}/schema-versions`, editorPublisher,
  { version: '1.2.0', schemaFormat: 'JSON_SCHEMA_2020_12', schemaDefinition: { ...schema({}), properties: brokenProps } },
  { 'idempotency-key': idem('v12') });
check('v1.2.0 CASSANTE REFUSÉE (422 SCHEMA_INCOMPATIBLE)',
  v12.status === 422 && v12.body?.code === 'SCHEMA_INCOMPATIBLE', `HTTP ${v12.status}`);

const v13 = await api('POST', `/api/v1/event-definitions/${definitionId}/schema-versions`, editorPublisher,
  { version: '1.3.0', schemaFormat: 'JSON_SCHEMA_2020_12',
    schemaDefinition: { $schema: 'http://json-schema.org/draft-07/schema#', type: 'object' } },
  { 'idempotency-key': idem('v13') });
check('Dialecte non 2020-12 refusé (422 SCHEMA_DIALECT_UNSUPPORTED)',
  v13.status === 422 && v13.body?.code === 'SCHEMA_DIALECT_UNSUPPORTED', `HTTP ${v13.status}`);

// ------------------------------------------------------------- SoD / cycle
const versionId = v1.body.id;

const sodValidate = await api('POST', `/api/v1/event-schema-versions/${versionId}/transition`, editorPublisher,
  { target: 'VALIDATED' }, { 'idempotency-key': idem('sodv') });
check('SoD : le CRÉATEUR ne peut pas VALIDER (403)', sodValidate.status === 403,
  `HTTP ${sodValidate.status} ${sodValidate.body?.code ?? ''}`);

const validated = await api('POST', `/api/v1/event-schema-versions/${versionId}/transition`, validator,
  { target: 'VALIDATED', reason: 'Revue de conformité' }, { 'idempotency-key': idem('val') });
check('Un tiers VALIDE (DRAFT → VALIDATED)', validated.status === 200 && validated.body?.versionStatus === 'VALIDATED',
  `HTTP ${validated.status}`);

const sodPublish = await api('POST', `/api/v1/event-schema-versions/${versionId}/publication`, editorPublisher,
  { reason: 'auto-publication' }, { 'idempotency-key': idem('sodp') });
check('SoD : le CRÉATEUR ne peut pas PUBLIER (403 SOD_VIOLATION)',
  sodPublish.status === 403 && sodPublish.body?.code === 'SOD_VIOLATION', `HTTP ${sodPublish.status}`);

const published = await api('POST', `/api/v1/event-schema-versions/${versionId}/publication`, publisher,
  { reason: 'Contrat approuvé' }, { 'idempotency-key': idem('pub') });
check('Un tiers PUBLIE (VALIDATED → PUBLISHED)', published.status === 200 && published.body?.versionStatus === 'PUBLISHED',
  `HTTP ${published.status}`);
check('La version publiée devient ACTIVE', published.body?.isActive === true);

const illegal = await api('POST', `/api/v1/event-schema-versions/${versionId}/transition`, validator,
  { target: 'VALIDATED' }, { 'idempotency-key': idem('ill') });
check('Transition illégale refusée (409 SCHEMA_ILLEGAL_TRANSITION)',
  illegal.status === 409 && illegal.body?.code === 'SCHEMA_ILLEGAL_TRANSITION', `HTTP ${illegal.status}`);

// ------------------------------------------------------------- Gouvernance
const producerOk = await api('POST', `/api/v1/event-definitions/${definitionId}/producer-registrations`, editorPublisher,
  { producerService: 'CORE-EVT-01' }, { 'idempotency-key': idem('prod') });
check('Producteur propriétaire inscrit (ACTIVE)', producerOk.status === 201 && producerOk.body?.status === 'ACTIVE',
  `HTTP ${producerOk.status}`);

const producerBad = await api('POST', `/api/v1/event-definitions/${definitionId}/producer-registrations`, editorPublisher,
  { producerService: 'CORE-PAY-01' }, { 'idempotency-key': idem('prodb') });
check('Producteur non propriétaire refusé (422 PRODUCER_NOT_OWNER)',
  producerBad.status === 422 && producerBad.body?.code === 'PRODUCER_NOT_OWNER', `HTTP ${producerBad.status}`);

const consumer = await api('POST', `/api/v1/event-definitions/${definitionId}/consumer-registrations`, editorPublisher,
  { consumerService: 'CORE-EVT-02', subscriptionMode: 'STREAM' }, { 'idempotency-key': idem('cons') });
check('Consommateur inscrit en STREAM', consumer.status === 201 && consumer.body?.subscriptionMode === 'STREAM',
  `HTTP ${consumer.status}`);

const revoked = await api('POST', `/api/v1/event-consumer-registrations/${consumer.body.id}/revocation`, admin,
  { reason: 'Fin de période d’essai' }, { 'idempotency-key': idem('rev') });
check('Révocation historisée (REVOKED + revokedAt)',
  revoked.status === 200 && revoked.body?.status === 'REVOKED' && Boolean(revoked.body?.revokedAt),
  `HTTP ${revoked.status}`);

const revokedAgain = await api('POST', `/api/v1/event-consumer-registrations/${consumer.body.id}/revocation`, admin,
  { reason: 'Seconde tentative' }, { 'idempotency-key': idem('rev2') });
check('Double révocation refusée (409 REGISTRATION_ALREADY_REVOKED)',
  revokedAgain.status === 409 && revokedAgain.body?.code === 'REGISTRATION_ALREADY_REVOKED', `HTTP ${revokedAgain.status}`);

// ------------------------------------------------------------- Fin de vie
const deprecated = await api('POST', `/api/v1/event-schema-versions/${versionId}/transition`, publisher,
  { target: 'DEPRECATED', reason: 'Remplacé' }, { 'idempotency-key': idem('dep') });
check('PUBLISHED → DEPRECATED', deprecated.status === 200 && deprecated.body?.versionStatus === 'DEPRECATED',
  `HTTP ${deprecated.status}`);

const retired = await api('POST', `/api/v1/event-schema-versions/${versionId}/transition`, publisher,
  { target: 'RETIRED', reason: 'Retiré du catalogue' }, { 'idempotency-key': idem('ret') });
check('DEPRECATED → RETIRED', retired.status === 200 && retired.body?.versionStatus === 'RETIRED',
  `HTTP ${retired.status}`);

const afterRetired = await api('POST', `/api/v1/event-definitions/${definitionId}/schema-versions`, editorPublisher,
  { version: '1.4.0', schemaFormat: 'JSON_SCHEMA_2020_12', schemaDefinition: schema({ autre: { type: 'string' } }) },
  { 'idempotency-key': idem('v14') });
check('Définition RETIRED : nouvelle version refusée (409)', afterRetired.status === 409, `HTTP ${afterRetired.status}`);

// ------------------------------------------------------------- Idempotence
const idemKey = idem('idem');
const idemBody = { eventCode: `proof.idem${stamp}.created.v1`, eventName: 'Idempotent', owningService: 'CORE-EVT-01' };
const firstCall = await api('POST', '/api/v1/event-definitions', editorPublisher, idemBody, { 'idempotency-key': idemKey });
const replay = await api('POST', '/api/v1/event-definitions', editorPublisher, idemBody, { 'idempotency-key': idemKey });
check('Rejeu idempotent : même identifiant', replay.body?.id === firstCall.body?.id);
check('En-tête Idempotency-Replayed: true', replay.headers.get('idempotency-replayed') === 'true',
  String(replay.headers.get('idempotency-replayed')));
const conflict = await api('POST', '/api/v1/event-definitions', editorPublisher,
  { ...idemBody, eventName: 'Contenu différent' }, { 'idempotency-key': idemKey });
check('Clé réutilisée avec un autre contenu refusée (409 IDEMPOTENCY_CONFLICT)',
  conflict.status === 409 && conflict.body?.code === 'IDEMPOTENCY_CONFLICT', `HTTP ${conflict.status}`);

// ------------------------------------------------------------- Sondes
const live = await api('GET', '/health/live', validator);
const ready = await api('GET', '/health/ready', validator);
check('Sonde live UP', live.status === 200);
check('Sonde ready UP (postgresql + vault + redis)',
  ready.status === 200 && ready.body?.status === 'UP'
  && ['postgresql', 'vault', 'redis'].every((k) => ready.body?.checks?.[k]?.status === 'UP'));

const metrics = await fetch(`${BASE}/metrics`);
const metricsText = await metrics.text();
check('/metrics expose les compteurs du service', /core_http_requests_total|core_evt_01_/.test(metricsText),
  `${(metricsText.match(/^core_/gm) ?? []).length} métriques core_*`);

const failed = checks.filter((entry) => !entry.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} vérifications OK`);
if (failed.length) console.log('Échecs :', failed.map((f) => f.label).join(' | '));
process.exit(failed.length === 0 ? 0 : 1);
