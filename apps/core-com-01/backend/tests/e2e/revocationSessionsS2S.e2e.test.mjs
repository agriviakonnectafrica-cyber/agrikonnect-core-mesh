/**
 * E2E IN-PROCESS — Q16-A : révocation de sessions V1 → COMP-05
 * (`POST /api/v1/integration/sessions/revoke`).
 *
 * Application et Socket.IO RÉELS (WebSocket), Prisma simulé en mémoire, et un
 * FAUX V1 qui sert `GET /api/v1/me` (adaptateur d'identité `v1_http` réel, avec
 * son cache de 30 s). Les jetons portent un `session_id` comme ceux de GoTrue.
 *
 * RS-1 — ALL : sans l'appel, un jeton révoqué par V1 reste accepté 30 s (cache) ;
 *        après l'appel, cache vidé, sockets coupés, jeton PRÉ-RÉVOCATION refusé
 *        en REST (401) et à la reconnexion Socket.IO ;
 * RS-2 — OTHERS : seule la session conservée survit (REST et socket) ;
 * RS-3 — contrat : OTHERS sans sessionId → 400, ALL avec sessionId → 422,
 *        origine absente/incohérente → 400, X-Correlation-Id absent → 400,
 *        portée non accordée → 403, jeton de service invalide → 401 ;
 * RS-4 — audit en panne : 503 AUDIT_UNAVAILABLE (refus par défaut), coupure
 *        appliquée quand même, journal ERROR sans identifiant ; rejeu avec la
 *        MÊME clé après réparation → 200 et acte d'audit écrit ;
 * RS-5 — idempotence : même clé → même réponse, rejouée.
 */
const UUID_U = '11111111-1111-4111-8111-111111111111';
const UUID_W = '22222222-2222-4222-8222-222222222222';
const SESSION = (n) => `5e55105e-0000-4000-8000-00000000000${n}`;
const ORG = 'org_rs_1';
const JETON_SERVICE_V1 = 'jeton-de-service-v1-de-recette-0123456789abcdef';
process.env.NODE_ENV = 'test';
process.env.DEV_OPEN_ACCESS = 'false';
process.env.REALTIME_ENABLED = 'true';
process.env.JOBS_ENABLED = 'false';
process.env.SUPABASE_URL = 'http://127.0.0.1:9';
process.env.DATABASE_URL = 'postgresql://e2e:e2e@127.0.0.1:9/e2e';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'cle-service-de-test';
// Jetons FACTICES de recette (sans valeur hors de ce test), en constantes : jamais
// d'en-tête `Bearer <valeur>` écrit en clair (scanner anti-secret sans exemption).
const JETON_SERVICE_V2 = 'jeton-de-service-v2-de-recette-0123456789abcdef';
const JETON_INCONNU = 'faux-jeton-de-service-0123456789abcdefghij';
process.env.INTEGRATION_SERVICE_TOKENS = `v1:${JETON_SERVICE_V1},v2:${JETON_SERVICE_V2}`;
process.env.INTEGRATION_SERVICE_SCOPES = 'v1:sessions,v2:notifications';
await import('../helpers/pinTestEnv.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';

const { prisma } = await import('../../src/config/prisma.js');
const { createApp } = await import('../../src/app.js');
const { attachRealtime } = await import('../../src/realtime/index.js');
const { withFakePrisma } = await import('../helpers/fakePrisma.mjs');
const { creerAdaptateurHttp, definirPortIdentite } = await import('../../src/ports/identityPort.js');

/* ── Faux V1 : jetons → { userId, sessionId }, sessions révoquées ── */
const jetons = new Map();
const sessionsRevoquees = new Set();
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** Jeton au format JWT (en-tête.charge.signature) portant `session_id`, comme GoTrue. */
const emettre = (userId, sessionId) => {
  const jeton = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: userId, session_id: sessionId, n: randomUUID() })}.signature-de-recette`;
  jetons.set(jeton, { userId, sessionId });
  return jeton;
};
let appelsMe = 0;
const fauxV1 = createServer((req, res) => {
  appelsMe += 1;
  const jeton = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
  const entree = jetons.get(jeton);
  if (!entree || sessionsRevoquees.has(entree.sessionId)) {
    res.writeHead(401, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ success: false }));
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  return res.end(JSON.stringify({ data: { user: {
    id: entree.userId, email: null, firstName: 'Rs', lastName: 'Recette', emailVerified: true,
    organizations: [{ id: ORG, name: 'Ferme RS', slug: ORG, type: 'FARM', countryCode: 'CD', roles: ['FARMER'] }],
  } } }));
});
await new Promise((ok) => fauxV1.listen(0, '127.0.0.1', ok));
definirPortIdentite(creerAdaptateurHttp({
  nom: 'v1_http', baseUrl: `http://127.0.0.1:${fauxV1.address().port}`, chemin: '/api/v1/me', ttlCacheMs: 30_000, delaiMs: 2000,
}));

const { fake, restore } = await withFakePrisma(prisma, {
  commDirectoryUser: [], commDirectoryMembership: [], commDirectoryOrganization: [],
  conversation: [], idempotencyKey: [], commAuditEvent: [],
});

const app = createApp();
const serveur = createServer(app);
const io = attachRealtime(serveur, { intervalleFiletMs: 60_000 });
await new Promise((ok) => serveur.listen(0, '127.0.0.1', ok));
const PORT = serveur.address().port;
const BASE = `http://127.0.0.1:${PORT}/api/v1`;

test.after(async () => {
  io.close();
  definirPortIdentite(null);
  await new Promise((ok) => serveur.close(ok));
  await new Promise((ok) => fauxV1.close(ok));
  restore();
});

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Client Socket.IO v4 minimal (WebSocket) avec jeton utilisateur. */
const connecter = (jeton) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/realtime/?EIO=4&transport=websocket`);
  const client = { evenements: [], ferme: false, fermer: () => ws.close() };
  ws.on('message', (data) => {
    const t = data.toString();
    if (t === '2') return ws.send('3');
    if (t[0] === '0') return ws.send(`40${JSON.stringify({ token: jeton })}`);
    if (t.startsWith('44')) return reject(new Error(t));
    if (t.startsWith('42')) {
      const e = JSON.parse(t.slice(2));
      client.evenements.push(e);
      if (e[0] === 'ready') resolve(client);
    }
    return undefined;
  });
  ws.on('close', () => { client.ferme = true; });
  ws.on('error', reject);
});

/** `GET /comm/me` avec le jeton de l'utilisateur : statut HTTP. */
const rest = async (jeton) => (await fetch(`${BASE}/comm/me`, { headers: { authorization: `Bearer ${jeton}` } })).status;

/** Appel S2S de révocation (en-têtes du contrat, surchargeables). */
const revoquer = async (corps, { cle = randomUUID(), entetes = {} } = {}) => {
  const r = await fetch(`${BASE}/integration/sessions/revoke`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${JETON_SERVICE_V1}`,
      'idempotency-key': cle,
      'x-source-bloc': 'BLOC1',
      'x-source-version': 'V1',
      'x-correlation-id': randomUUID(),
      ...entetes,
    },
    body: JSON.stringify(corps),
  });
  return { statut: r.status, corps: await r.json().catch(() => null), rejoue: r.headers.get('idempotent-replayed') };
};

const attendre = async (condition, maxMs = 2000) => {
  const debut = Date.now();
  while (!condition()) {
    if (Date.now() - debut > maxMs) return false;
    await pause(20);
  }
  return true;
};

test('RS-1 — ALL : cache vidé, sockets coupés, jeton pré-révocation refusé en REST (401) et à la reconnexion', async (t) => {
  const t1 = emettre(UUID_U, SESSION(1));
  const t2 = emettre(UUID_U, SESSION(2));
  const s1 = await connecter(t1);
  const s2 = await connecter(t2);
  assert.equal(await rest(t1), 200);

  // V1 révoque les deux sessions… sans prévenir COMP-05 : le cache (30 s) accepte encore T1.
  sessionsRevoquees.add(SESSION(1));
  sessionsRevoquees.add(SESSION(2));
  const sansAppel = await rest(t1);

  const r = await revoquer({ userId: UUID_U, scope: 'ALL', reason: 'SESSIONS_REVOKED' });
  const coupes = await attendre(() => s1.ferme && s2.ferme);
  const apres = await rest(t1);
  let reconnexion = 'acceptée';
  await connecter(t1).then((c) => c.fermer(), (e) => { reconnexion = `refusée (${e.message})`; });
  const motif = s1.evenements.find(([e]) => e === 'session:revoked')?.[1]?.reason;
  t.diagnostic(`RS-1 : sans appel S2S ${sansAppel} (cache) ; S2S ${r.statut} ${JSON.stringify(r.corps?.data)} ; sockets coupés=${coupes} (${motif}) ; REST après ${apres} ; reconnexion ${reconnexion}`);
  assert.equal(sansAppel, 200, 'preuve du trou : sans appel, le cache de 30 s accepte encore le jeton');
  assert.equal(r.statut, 200);
  assert.equal(r.corps.data.sockets, 2);
  assert.ok(r.corps.data.cacheEntries >= 1);
  assert.ok(coupes);
  assert.equal(motif, 'SESSIONS_REVOKED');
  assert.equal(apres, 401);
  assert.match(reconnexion, /^refusée/);
  const acte = fake._store.commAuditEvent.find((a) => a.action === 'comm.session.revoked' && a.resourceId === UUID_U);
  assert.equal(acte.newValue.scope, 'ALL');
  assert.equal(acte.newValue.service, 'v1');
});

test('RS-2 — OTHERS : seule la session conservée survit (REST et socket)', async (t) => {
  const garde = emettre(UUID_W, SESSION(3));
  const autre = emettre(UUID_W, SESSION(4));
  const sGarde = await connecter(garde);
  const sAutre = await connecter(autre);
  assert.equal(await rest(autre), 200);
  sessionsRevoquees.add(SESSION(4));
  const r = await revoquer({ userId: UUID_W, scope: 'OTHERS', sessionId: SESSION(3), reason: 'PASSWORD_CHANGED' });
  const coupe = await attendre(() => sAutre.ferme);
  await pause(150);
  t.diagnostic(`RS-2 : S2S ${r.statut} ${JSON.stringify(r.corps?.data)} ; autre coupée=${coupe} ; gardée connectée=${!sGarde.ferme}`);
  assert.equal(r.statut, 200);
  assert.equal(r.corps.data.sockets, 1);
  assert.ok(coupe);
  assert.equal(sGarde.ferme, false);
  assert.equal(await rest(garde), 200);
  assert.equal(await rest(autre), 401);
  sGarde.fermer();
});

test('RS-3 — contrat : 400 / 422 / 403 / 401 sans effet', async () => {
  const sansSession = await revoquer({ userId: UUID_U, scope: 'OTHERS', reason: 'PASSWORD_CHANGED' });
  assert.equal(sansSession.statut, 400);
  assert.equal(sansSession.corps.code ?? sansSession.corps.error?.code, 'SESSION_ID_REQUIRED');
  assert.equal((await revoquer({ userId: UUID_U, scope: 'ALL', sessionId: SESSION(1), reason: 'LOGOUT' })).statut, 422);
  assert.equal((await revoquer({ userId: UUID_U, scope: 'ALL', reason: 'LOGOUT' }, { entetes: { 'x-source-bloc': 'BLOC2' } })).statut, 400);
  assert.equal((await revoquer({ userId: UUID_U, scope: 'ALL', reason: 'LOGOUT' }, { entetes: { 'x-source-version': 'V2' } })).statut, 400);
  assert.equal((await revoquer({ userId: UUID_U, scope: 'ALL', reason: 'LOGOUT' }, { entetes: { 'x-correlation-id': 'pas-un-uuid' } })).statut, 400);
  assert.equal((await revoquer({ userId: UUID_U, scope: 'ALL', reason: 'LOGOUT' }, { entetes: { authorization: `Bearer ${JETON_SERVICE_V2}` } })).statut, 403);
  assert.equal((await revoquer({ userId: UUID_U, scope: 'ALL', reason: 'LOGOUT' }, { entetes: { authorization: `Bearer ${JETON_INCONNU}` } })).statut, 401);
});

test('RS-4 — audit en panne : 503 (refus par défaut), coupure appliquée, rejeu même clé → 200 audité', async (t) => {
  const jeton = emettre(UUID_U, SESSION(5));
  const s = await connecter(jeton);
  sessionsRevoquees.add(SESSION(5));
  const cle = randomUUID();
  const original = prisma.commAuditEvent.create;
  prisma.commAuditEvent.create = async () => { throw Object.assign(new Error(`panne écriture ${UUID_U}`), { code: 'P1001' }); };
  const journaux = [];
  const [e, w] = [console.error, console.warn];
  console.error = (...a) => { journaux.push(JSON.stringify(a)); };
  console.warn = (...a) => { journaux.push(JSON.stringify(a)); };
  let panne;
  try {
    panne = await revoquer({ userId: UUID_U, scope: 'ALL', reason: 'SESSIONS_REVOKED' }, { cle });
  } finally {
    console.error = e; console.warn = w;
    prisma.commAuditEvent.create = original;
  }
  const coupe = await attendre(() => s.ferme);
  const avant = fake._store.commAuditEvent.length;
  const rejeu = await revoquer({ userId: UUID_U, scope: 'ALL', reason: 'SESSIONS_REVOKED' }, { cle });
  t.diagnostic(`RS-4 : panne ${panne.statut} ${panne.corps?.code ?? panne.corps?.error?.code} ; socket coupé=${coupe} ; rejeu ${rejeu.statut} ; actes ${avant} → ${fake._store.commAuditEvent.length}`);
  assert.equal(panne.statut, 503);
  assert.ok(coupe, 'la coupure est appliquée même si l’audit échoue');
  const brut = journaux.join('\n');
  assert.match(brut, /integration\.sessions_revoke_echec/);
  assert.equal(brut.includes(UUID_U), false, 'aucun identifiant de compte dans le journal');
  assert.equal(rejeu.statut, 200, 'clé libérée après le 503 : V1 peut rejouer');
  assert.equal(fake._store.commAuditEvent.length, avant + 1);
});

test('RS-5 — idempotence : même clé → même réponse, rejouée', async () => {
  const cle = randomUUID();
  const premier = await revoquer({ userId: UUID_W, scope: 'ALL', reason: 'ACCOUNT_INACTIVE' }, { cle });
  const second = await revoquer({ userId: UUID_W, scope: 'ALL', reason: 'ACCOUNT_INACTIVE' }, { cle });
  assert.equal(premier.statut, 200);
  assert.equal(second.statut, 200);
  assert.equal(second.rejoue, 'true');
  assert.deepEqual(second.corps, premier.corps);
});
