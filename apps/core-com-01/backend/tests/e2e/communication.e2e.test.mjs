/**
 * E2E IN-PROCESS — application Express RÉELLE + Socket.IO RÉEL sur un port
 * local éphémère, requêtes HTTP réelles (fetch) et protocole Socket.IO brut
 * (Engine.IO v4, long-polling : aucune bibliothèque cliente requise).
 *
 * Ce qui est réel : routage, middlewares (identité, tenant, RBAC, limiteurs,
 * validation), gestion d'erreurs, handshake temps réel, rooms, émission.
 * Ce qui est simulé : Prisma (double en mémoire, aucune base) et le client de
 * stockage (aucun appel réseau). Les parcours qui reposent sur du SQL brut
 * (messages, idempotence transactionnelle, appels) exigent une vraie base :
 * voir AUDIT-COMM-OFFLINE.md § Preuves et limites.
 */
const UUID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UUID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const UUID_INCONNU = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const UUID_NON_VERIFIE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ORG = 'org_e2e_1';
const UUID_INDEPENDANT = '11111111-1111-4111-8111-111111111111';
const UUID_INDEPENDANT_2 = '22222222-2222-4222-8222-222222222222';
const UUID_BLOQUE = '33333333-3333-4333-8333-333333333333';

process.env.NODE_ENV = 'test';
process.env.DEV_OPEN_ACCESS = 'true';
process.env.DEV_USER_ID = UUID_A;
process.env.REALTIME_ENABLED = 'true';
// Appels AUDIO actifs (LiveKit factice : `.invalid`, aucune salle réellement créée).
process.env.CALLS_ENABLED = 'true';
process.env.LIVEKIT_URL = 'wss://livekit.test.invalid';
process.env.LIVEKIT_API_KEY = 'APIcleDeTestE2E';
process.env.LIVEKIT_API_SECRET = 'secret-e2e-uniquement-pour-les-recettes-0123456789';
process.env.JOBS_ENABLED = 'false';
process.env.SUPABASE_URL = 'http://127.0.0.1:9';
// Base injoignable par construction : un modèle non simulé ne peut JAMAIS atteindre une vraie base.
process.env.DATABASE_URL = 'postgresql://e2e:e2e@127.0.0.1:9/e2e';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'cle-service-de-test';
await import('../helpers/pinTestEnv.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';

const { prisma } = await import('../../src/config/prisma.js');
const { supabaseAdmin } = await import('../../src/config/supabase.js');
const { createApp } = await import('../../src/app.js');
const { attachRealtime } = await import('../../src/realtime/index.js');
const { notify } = await import('../../src/shared/events.js');
const { withFakePrisma } = await import('../helpers/fakePrisma.mjs');

// Stockage : double local (aucun appel réseau).
Object.defineProperty(supabaseAdmin, 'storage', {
  configurable: true,
  value: { from: (bucket) => ({ createSignedUploadUrl: async (cle) => ({ data: { signedUrl: `https://stockage.test.invalid/${bucket}/${cle}` }, error: null }) }) },
});

// Identités : ANNUAIRE DE COMMUNICATION uniquement (aucune table V1 simulée —
// le double refuse d'ailleurs tout modèle absent du schéma de communication).
const SYNCHRO = new Date('2026-01-01T00:00:00Z');
const personne = (userId, champs) => ({ userId, phone: null, phoneVerifiedAt: null, avatarUrl: null, locale: 'fr', source: 'dev', syncedAt: SYNCHRO, ...champs });
const { fake, restore } = await withFakePrisma(prisma, {
  commDirectoryUser: [
    personne(UUID_A, { firstName: 'Awa', lastName: 'Kabila', status: 'ACTIVE', emailVerified: true }),
    personne(UUID_NON_VERIFIE, { firstName: 'Nina', lastName: 'Attente', status: 'ACTIVE', emailVerified: false }),
    personne(UUID_B, { firstName: 'Bo', lastName: 'Suspendu', status: 'SUSPENDED', emailVerified: true }),
    // MSG-01 levée : indépendants (AUCUNE organisation) et une personne bloquée par Awa.
    personne(UUID_INDEPENDANT, { firstName: 'Ibra', lastName: 'Indépendant', status: 'ACTIVE', emailVerified: true }),
    personne(UUID_INDEPENDANT_2, { firstName: 'Ines', lastName: 'Indépendante', status: 'ACTIVE', emailVerified: true }),
    personne(UUID_BLOQUE, { firstName: 'Zoé', lastName: 'Bloquée', status: 'ACTIVE', emailVerified: true }),
  ],
  userBlock: [{ id: '99999999-9999-4999-8999-999999999999', blockerId: UUID_A, blockedId: UUID_BLOQUE, createdAt: SYNCHRO }],
  commDirectoryMembership: [
    { userId: UUID_A, organizationId: ORG, roles: ['FARMER'], permissions: [], status: 'ACTIVE', joinedAt: SYNCHRO, syncedAt: SYNCHRO },
    { userId: UUID_NON_VERIFIE, organizationId: ORG, roles: ['FARMER'], permissions: [], status: 'ACTIVE', joinedAt: SYNCHRO, syncedAt: SYNCHRO },
  ],
  commDirectoryOrganization: [{ id: ORG, type: 'FARM', name: 'Ferme E2E', slug: 'ferme-e2e', countryCode: 'CD', publicProfile: true, active: true, source: 'dev', syncedAt: SYNCHRO }],
});

const app = createApp();
const serveur = createServer(app);
const io = attachRealtime(serveur, { intervalleFiletMs: 60_000 });
await new Promise((ok) => serveur.listen(0, '127.0.0.1', ok));
const BASE = `http://127.0.0.1:${serveur.address().port}`;
const API = `${BASE}/api/v1`;

test.after(async () => {
  io.close();
  await new Promise((ok) => serveur.close(ok));
  restore();
});

const json = async (chemin, options = {}) => {
  const reponse = await fetch(`${API}${chemin}`, options);
  const corps = await reponse.json().catch(() => null);
  return { statut: reponse.status, corps };
};

// ─── Socket.IO brut (Engine.IO v4, long-polling) ─────────────────────────────

const SEPARATEUR = '\x1e';
const ouvrirSocket = async ({ auth = {}, headers = {} } = {}) => {
  const url = (sid) => `${BASE}/realtime/?EIO=4&transport=polling${sid ? `&sid=${sid}` : ''}`;
  const ouverture = await (await fetch(url(), { headers })).text();
  assert.match(ouverture, /^0\{/, `ouverture Engine.IO : ${ouverture.slice(0, 80)}`);
  const { sid } = JSON.parse(ouverture.slice(1));
  await fetch(url(sid), { method: 'POST', headers: { ...headers, 'content-type': 'text/plain;charset=UTF-8' }, body: `40${JSON.stringify(auth)}` });
  const lire = async () => (await (await fetch(url(sid), { headers })).text()).split(SEPARATEUR);
  return { sid, lire };
};

// ─── Santé et contrat ────────────────────────────────────────────────────────

test('E2E : GET /health répond 200 sans identité', async () => {
  const { statut, corps } = await json('/health');
  assert.equal(statut, 200);
  assert.equal(corps.success, true);
});

test('E2E : routes des modules V1 retirés non montées (404)', async () => {
  for (const chemin of ['/farms', '/plots', '/auth/login', '/cooperatives/current', '/media/upload-url', '/admin/users', '/public/farms']) {
    const { statut } = await json(chemin, { headers: { 'x-forwarded-for': '203.0.113.1' } });
    assert.equal(statut, 404, chemin);
  }
});

// ─── Identité SANS écran de connexion ────────────────────────────────────────

test('E2E : GET /me en boucle locale sans jeton ⇒ profil de développement DEV_USER_ID', async () => {
  const { statut, corps } = await json('/comm/me');
  assert.equal(statut, 200);
  assert.equal(corps.data.user.id, UUID_A);
  assert.equal(corps.data.devOpenAccess, true);
  assert.equal(corps.data.activeOrganizationId, ORG);
  // MSG-01 levée : l'espace personnel suit les organisations réelles (jamais l'organisation par défaut d'un membre).
  assert.deepEqual(corps.data.user.organizations.map((o) => o.id), [ORG, `perso-${UUID_A}`]);
  for (const p of ['messages.read', 'messages.write', 'calls.start', 'notifications.read']) {
    assert.ok(corps.data.permissions.includes(p), p);
  }
  assert.equal(corps.data.user.status, undefined, 'aucun statut interne projeté');
});

test('E2E : organisation mémorisée PÉRIMÉE — /me retombe sur l’organisation réelle ; les autres routes restent en 404', async () => {
  const perimee = { 'x-organization-id': 'org_ancienne_v1' };
  const moi = await json('/comm/me', { headers: perimee });
  assert.equal(moi.statut, 200, 'le client doit pouvoir découvrir son contexte');
  assert.equal(moi.corps.data.activeOrganizationId, ORG);
  assert.equal(moi.corps.data.requestedOrganizationIgnored, true);
  assert.equal((await json('/comm/me')).corps.data.requestedOrganizationIgnored, false);
  assert.equal((await json('/messaging/conversations', { headers: perimee })).statut, 404, 'isolation tenant inchangée');
});

test('E2E : requête relayée (X-Forwarded-For / Forwarded) ⇒ 401, jamais le profil de dev', async () => {
  for (const headers of [{ 'x-forwarded-for': '203.0.113.7' }, { forwarded: 'for=203.0.113.7' }]) {
    const { statut } = await json('/comm/me', { headers });
    assert.equal(statut, 401, JSON.stringify(headers));
  }
});

test('E2E : X-Dev-User-Id inconnu ⇒ 401 ; profil suspendu ⇒ 403 ; aucun compte créé', async () => {
  assert.equal((await json('/comm/me', { headers: { 'x-dev-user-id': UUID_INCONNU } })).statut, 401);
  assert.equal((await json('/comm/me', { headers: { 'x-dev-user-id': UUID_B } })).statut, 403);
  assert.equal(fake._store.commDirectoryUser.length, 6, 'aucune personne créée (6 fiches de départ)');
});

test('E2E : jeton Bearer invalide ⇒ 401 (vérifié normalement, pas de repli dev)', async () => {
  const { statut } = await json('/comm/me', { headers: { authorization: 'Bearer jeton-invalide' } });
  assert.equal(statut, 401);
});

// ─── Pièces jointes ──────────────────────────────────────────────────────────

test('E2E : POST /messaging/attachments/upload-url — vidéo refusée (422), note vocale acceptée', async () => {
  const poster = (corps) => json('/messaging/attachments/upload-url', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(corps),
  });
  const video = await poster({ filename: 'v.mp4', mimeType: 'video/mp4', sizeBytes: 1000 });
  assert.equal(video.statut, 422);

  const inconnu = await poster({ mimeType: 'audio/webm', sizeBytes: 1000, champInconnu: true });
  assert.equal(inconnu.statut, 422, 'schéma strict');

  const note = await poster({ filename: 'note.webm', mimeType: 'audio/webm', sizeBytes: 42_000, kind: 'AUDIO' });
  assert.ok([200, 201].includes(note.statut), `statut ${note.statut} ${JSON.stringify(note.corps)}`);
  assert.match(note.corps.data.media.storageKey, new RegExp(ORG));
  assert.match(note.corps.data.uploadUrl, /^https:\/\/stockage\.test\.invalid\//);
});

test('E2E : écriture refusée (403 accountNotVerified) pour un profil de dev NON vérifié — règle V1 conservée', async () => {
  const { statut, corps } = await json('/messaging/attachments/upload-url', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-dev-user-id': UUID_NON_VERIFIE },
    body: JSON.stringify({ mimeType: 'audio/webm', sizeBytes: 1000 }),
  });
  assert.equal(statut, 403);
  assert.equal(corps.details?.accountNotVerified, true);
  // La LECTURE reste ouverte.
  assert.equal((await json('/comm/me', { headers: { 'x-dev-user-id': UUID_NON_VERIFIE } })).statut, 200);
});

// ─── Temps réel ──────────────────────────────────────────────────────────────

test('E2E : Socket.IO /realtime — handshake de dev accepté, notification reçue en temps réel', async () => {
  const socket = await ouvrirSocket({ auth: { devUserId: UUID_A } });
  const accuse = (await socket.lire()).find((p) => p.startsWith('4'));
  assert.match(accuse ?? '', /^40\{"sid":/, `connexion acceptée : ${accuse}`);

  await notify({ userId: UUID_A, type: 'message.received', title: 'Nouveau message', channels: ['IN_APP'] });
  const paquets = await socket.lire();
  const evenement = paquets.find((p) => p.startsWith('42'));
  assert.ok(evenement, `événement attendu, reçu : ${paquets.join(' | ').slice(0, 200)}`);
  const [nom, charge] = JSON.parse(evenement.slice(2));
  assert.equal(nom, 'notification:new');
  assert.equal(charge.type, 'message.received');
});

test('E2E : Socket.IO /realtime — handshake relayé par un proxy ⇒ refusé (UNAUTHORIZED)', async () => {
  const socket = await ouvrirSocket({ auth: { devUserId: UUID_A }, headers: { 'x-forwarded-for': '203.0.113.9' } });
  const reponse = (await socket.lire()).find((p) => p.startsWith('4'));
  assert.match(reponse ?? '', /^44.*UNAUTHORIZED/, `refus attendu : ${reponse}`);
});

test('E2E : Socket.IO /realtime — profil inconnu ⇒ refusé', async () => {
  const socket = await ouvrirSocket({ auth: { devUserId: UUID_INCONNU } });
  const reponse = (await socket.lire()).find((p) => p.startsWith('4'));
  assert.match(reponse ?? '', /^44/, `refus attendu : ${reponse}`);
});

// ─── Contrat service-à-service V1→V10 (/api/v1/integration) ──────────────────

const JETON_V2 = 'jeton-de-service-v2-marketplace-0123456789abcdef';
const JETON_V9 = 'jeton-de-service-v9-gouvernance-0123456789abcdef';
const ORG_2 = 'org_e2e_2';

test('E2E intégration : sans jeton de service ⇒ 401 ; jeton utilisateur jamais accepté', async () => {
  process.env.INTEGRATION_SERVICE_TOKENS = `v2-marketplace:${JETON_V2},v9-gouv:${JETON_V9}`;
  process.env.INTEGRATION_SERVICE_SCOPES = 'v2-marketplace:conversations|notifications,v9-gouv:conversations';
  assert.equal((await json('/integration/notifications', { method: 'POST' })).statut, 401);
  const faux = await json('/integration/notifications', { method: 'POST', headers: { authorization: 'Bearer jeton-utilisateur-quelconque-0123456789abcdef' } });
  assert.equal(faux.statut, 401);
  // Et l'inverse : un jeton de service n'ouvre aucune route utilisateur.
  assert.equal((await json('/comm/me', { headers: { authorization: `Bearer ${JETON_V2}`, 'x-forwarded-for': '203.0.113.1' } })).statut, 401);
});

test('E2E intégration : portée refusée ⇒ 403 ; Idempotency-Key obligatoire', async () => {
  const entetes = (jeton, cle) => ({ authorization: `Bearer ${jeton}`, 'content-type': 'application/json', ...(cle ? { 'idempotency-key': cle } : {}) });
  const corps = JSON.stringify({ userIds: [UUID_A], type: 'v9.alerte', title: 'Alerte' });
  assert.equal((await json('/integration/notifications', { method: 'POST', headers: entetes(JETON_V9, 'cle-v9-000001'), body: corps })).statut, 403);
  assert.equal((await json('/integration/notifications', { method: 'POST', headers: entetes(JETON_V2), body: corps })).statut, 422);
});

test('E2E intégration : V2 notifie (in-app) puis rejoue la même clé sans doublon', async () => {
  const avant = fake._store.notification.length;
  const options = {
    method: 'POST',
    headers: { authorization: `Bearer ${JETON_V2}`, 'content-type': 'application/json', 'idempotency-key': 'cle-v2-notif-0001' },
    body: JSON.stringify({ userIds: [UUID_A], type: 'v2.order_status', title: 'Commande expédiée', link: '/app/messages', channels: ['IN_APP'] }),
  };
  const premier = await json('/integration/notifications', options);
  assert.equal(premier.statut, 201, JSON.stringify(premier.corps));
  assert.equal(premier.corps.data.created, 1);
  const rejeu = await json('/integration/notifications', options);
  assert.equal(rejeu.statut, 201);
  assert.equal(fake._store.notification.length, avant + 1, 'rejeu : aucune seconde notification');
  const evt = fake._store.commOutboxEvent.find((e) => e.type === 'comm.notification.requested.v1');
  assert.ok(evt, 'événement comm.notification.requested.v1 publié (Outbox propre comm_outbox_events)');
  assert.equal(evt.envelope.payload.requestedBy, 'v2-marketplace');
});

test('E2E intégration : V2 ouvre une conversation inter-organisations sur un sujet V2.ORDER', async () => {
  const options = (cle) => ({
    method: 'POST',
    headers: { authorization: `Bearer ${JETON_V2}`, 'content-type': 'application/json', 'idempotency-key': cle },
    body: JSON.stringify({ subjectType: 'V2.ORDER', subjectId: 'ORD-42', participantOrgIds: [ORG, ORG_2] }),
  });
  const ouverte = await json('/integration/conversations', options('cle-v2-conv-0001'));
  assert.equal(ouverte.statut, 201, JSON.stringify(ouverte.corps));
  assert.equal(ouverte.corps.data.created, true);
  const encore = await json('/integration/conversations', options('cle-v2-conv-0002'));
  assert.equal(encore.statut, 200, 'même sujet : conversation existante réutilisée');
  assert.equal(encore.corps.data.conversationId, ouverte.corps.data.conversationId);
  const invalide = await json('/integration/conversations', { ...options('cle-v2-conv-0003'), body: JSON.stringify({ subjectType: 'ORDER', subjectId: 'x', participantOrgIds: [ORG, ORG_2] }) });
  assert.equal(invalide.statut, 422, 'sujet non préfixé par sa version : refusé');
});

// ─── Annuaire de communication (identité SANS lecture des tables V1) ────────

const JETON_V1 = 'jeton-de-service-v1-identite-0123456789abcdef';
const UUID_IMPORTE = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

test('E2E annuaire : seule la portée `directory` pousse des fiches ; V1 importe, rejeu idempotent', async () => {
  process.env.INTEGRATION_SERVICE_TOKENS = `v2-marketplace:${JETON_V2},v9-gouv:${JETON_V9},v1-identite:${JETON_V1}`;
  process.env.INTEGRATION_SERVICE_SCOPES = 'v2-marketplace:conversations|notifications,v9-gouv:conversations,v1-identite:directory';
  const fiches = {
    organizations: [{ id: ORG_2, name: 'Coopérative E2E', type: 'COOPERATIVE', countryCode: 'cd', publicProfile: true }],
    users: [{ id: UUID_IMPORTE, firstName: 'Iris', lastName: 'Importée', phone: '+243810000077', phoneVerified: true, emailVerified: true, locale: 'en', memberships: [{ organizationId: ORG_2, roles: ['COOPERATIVE_ADMIN'] }] }],
  };
  const options = (jeton, cle, corps = fiches) => ({
    method: 'POST',
    headers: { authorization: `Bearer ${jeton}`, 'content-type': 'application/json', 'idempotency-key': cle },
    body: JSON.stringify(corps),
  });
  assert.equal((await json('/integration/directory', options(JETON_V2, 'cle-v2-annuaire-01'))).statut, 403, 'V2 n’alimente pas l’identité');
  assert.equal((await json('/integration/directory', options(JETON_V1, 'cle-v1-annuaire-00', { users: [{ id: 'pas-un-uuid' }] }))).statut, 422);
  assert.equal((await json('/integration/directory', options(JETON_V1, 'cle-v1-annuaire-02', { users: [], organizations: [] }))).statut, 422, 'au moins une fiche');

  const premier = await json('/integration/directory', options(JETON_V1, 'cle-v1-annuaire-01'));
  assert.equal(premier.statut, 200, JSON.stringify(premier.corps));
  assert.deepEqual(premier.corps.data.imported, { organizations: 1, users: 1 });
  const rejeu = await json('/integration/directory', options(JETON_V1, 'cle-v1-annuaire-01'));
  assert.equal(rejeu.statut, 200);
  assert.equal(fake._store.commDirectoryUser.filter((u) => u.userId === UUID_IMPORTE).length, 1, 'aucun doublon');
  const org = fake._store.commDirectoryOrganization.find((o) => o.id === ORG_2);
  assert.equal(org.countryCode, 'CD');
  assert.equal(org.source, 'integration');
});

test('E2E annuaire : une personne importée par V1 obtient son contexte de communication (accès ouvert local)', async () => {
  const { statut, corps } = await json('/comm/me', { headers: { 'x-dev-user-id': UUID_IMPORTE } });
  assert.equal(statut, 200, JSON.stringify(corps));
  assert.equal(corps.data.user.id, UUID_IMPORTE);
  assert.equal(corps.data.activeOrganizationId, ORG_2);
  assert.ok(corps.data.permissions.includes('calls.start'));
});

test('E2E annuaire : GET /messaging/contacts liste aussi les PERSONNES joignables (nouvelle conversation)', async () => {
  const { statut, corps } = await json('/messaging/contacts');
  assert.equal(statut, 200, JSON.stringify(corps));
  assert.ok(Array.isArray(corps.data.items), 'contrat historique (organisations) conservé');
  const users = corps.data.users;
  const iris = users.find((u) => u.userId === UUID_IMPORTE);
  assert.equal(iris?.displayName, 'Iris Importée');
  assert.equal(iris.organizationId, ORG_2, 'organisation affichée de la personne');
  assert.equal(iris.organizationName, 'Coopérative E2E');
  const declaree = users.find((u) => u.userId === '44444444-4444-4444-8444-444444444444');
  assert.equal(declaree?.organizationId, 'org_dev_fichier', 'identité déclarée en local_dev projetée sans requête préalable');
  assert.ok(!users.some((u) => u.userId === UUID_A), 'jamais soi-même');
  // MSG-01 levée : les membres de sa propre organisation sont désormais joignables.
  assert.ok(users.some((u) => u.userId === UUID_NON_VERIFIE), 'membre de la même organisation proposé');
  assert.ok(!users.some((u) => u.userId === UUID_B), 'compte non actif exclu');
});

test('E2E annuaire : identité DÉCLARÉE en développement (fichier) ⇒ contexte, puis projetée dans l’annuaire', async () => {
  const UUID_FICHIER = '44444444-4444-4444-8444-444444444444'; // tests/fixtures/identites-dev.test.json
  const { statut, corps } = await json('/comm/me', { headers: { 'x-dev-user-id': UUID_FICHIER } });
  assert.equal(statut, 200, JSON.stringify(corps));
  assert.equal(corps.data.activeOrganizationId, 'org_dev_fichier');
  assert.deepEqual([...corps.data.permissions].sort(), ['messages.read', 'messages.write'], 'permissions de l’IdentityContext appliquées telles quelles');
  const projetee = fake._store.commDirectoryUser.find((u) => u.userId === UUID_FICHIER);
  assert.equal(projetee?.source, 'dev');
});

// ─── MSG-01 LEVÉE (décision métier du 2026-12-09) ────────────────────────────
// DIRECT et appel audio entre deux utilisateurs actifs quelconques :
// indépendant ↔ indépendant, indépendant ↔ membre, même organisation,
// organisations différentes. Aucun X-Organization-Id requis pour un indépendant.

const perso = (userId) => `perso-${userId}`;
const enTant = (userId, options = {}) => ({ ...options, headers: { 'x-dev-user-id': userId, ...(options.headers ?? {}) } });
const demarrer = (userId, cible, extra = {}) => json('/messaging/conversations', enTant(userId, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ subjectType: 'DIRECT', subjectId: cible, targetUserId: cible, ...extra }),
}));

test('MSG-01 levée : un INDÉPENDANT (aucune organisation) a un contexte de communication sans X-Organization-Id', async () => {
  const { statut, corps } = await json('/comm/me', enTant(UUID_INDEPENDANT));
  assert.equal(statut, 200, JSON.stringify(corps));
  assert.equal(corps.data.activeOrganizationId, perso(UUID_INDEPENDANT), 'espace personnel par défaut');
  for (const p of ['messages.read', 'messages.write', 'calls.start', 'calls.join']) assert.ok(corps.data.permissions.includes(p), p);
  assert.ok(!corps.data.permissions.includes('messages.moderate'), 'aucun droit de modération');
  assert.ok(!corps.data.permissions.includes('sms.send'), 'aucun envoi SMS manuel');
});

test('MSG-01 levée : GET /messaging/contacts liste TOUTES les personnes actives (avec ou sans organisation), sauf soi, bloqués et inactifs', async () => {
  const { statut, corps } = await json('/messaging/contacts', enTant(UUID_INDEPENDANT));
  assert.equal(statut, 200, JSON.stringify(corps));
  const ids = corps.data.users.map((u) => u.userId);
  assert.ok(ids.includes(UUID_A), 'membre d’une organisation');
  assert.ok(ids.includes(UUID_NON_VERIFIE), 'autre membre');
  assert.ok(ids.includes(UUID_INDEPENDANT_2), 'autre indépendant');
  assert.ok(ids.includes('44444444-4444-4444-8444-444444444444'), 'identité déclarée (dev/identites.local.json)');
  assert.ok(!ids.includes(UUID_INDEPENDANT), 'jamais soi-même');
  assert.ok(!ids.includes(UUID_B), 'compte suspendu exclu');
  const ibra2 = corps.data.users.find((u) => u.userId === UUID_INDEPENDANT_2);
  assert.equal(ibra2.organizationId, null, 'indépendant : aucune organisation');
  assert.equal(ibra2.independent, true);
  assert.equal(ibra2.personalSpaceId, perso(UUID_INDEPENDANT_2));
  assert.ok(!corps.data.items.some((o) => o.id.startsWith('perso-')), 'les espaces personnels ne sont jamais listés comme organisations');

  // Vu par Awa (membre de ORG) : les membres de SA propriété organisation sont désormais proposés ; le bloqué non.
  const parAwa = await json('/messaging/contacts');
  const idsAwa = parAwa.corps.data.users.map((u) => u.userId);
  assert.ok(idsAwa.includes(UUID_NON_VERIFIE), 'membre de la même organisation proposé');
  assert.ok(idsAwa.includes(UUID_INDEPENDANT), 'indépendant proposé');
  assert.ok(!idsAwa.includes(UUID_BLOQUE), 'relation bloquée exclue');
  assert.ok(!idsAwa.includes(UUID_A), 'jamais soi-même');
});

test('MSG-01 levée : recherche instantanée ?q= par prénom, nom ou identifiant', async () => {
  const parNom = await json(`/messaging/contacts?q=${encodeURIComponent('indép')}`);
  assert.equal(parNom.statut, 200);
  assert.deepEqual(parNom.corps.data.users.map((u) => u.userId).sort(), [UUID_INDEPENDANT, UUID_INDEPENDANT_2].sort());
  const parPrenom = await json('/messaging/contacts?q=nina');
  assert.deepEqual(parPrenom.corps.data.users.map((u) => u.userId), [UUID_NON_VERIFIE]);
  const parId = await json(`/messaging/contacts?q=${UUID_INDEPENDANT_2}`);
  assert.deepEqual(parId.corps.data.users.map((u) => u.userId), [UUID_INDEPENDANT_2]);
});

test('MSG-01 levée : indépendant ↔ indépendant — DIRECT ouvert, réutilisé, visible des deux, message envoyé', async () => {
  const ouverture = await demarrer(UUID_INDEPENDANT, UUID_INDEPENDANT_2);
  assert.equal(ouverture.statut, 201, JSON.stringify(ouverture.corps));
  const conv = ouverture.corps.data;
  assert.deepEqual([...conv.participantOrgIds].sort(), [perso(UUID_INDEPENDANT), perso(UUID_INDEPENDANT_2)].sort());
  assert.equal(conv.initiatorUserId, UUID_INDEPENDANT);
  assert.equal(conv.targetUserId, UUID_INDEPENDANT_2);

  const rejeu = await demarrer(UUID_INDEPENDANT_2, UUID_INDEPENDANT);
  assert.equal(rejeu.statut, 200, 'même paire (sens inverse) ⇒ conversation existante réutilisée');
  assert.equal(rejeu.corps.data.id, conv.id);

  const liste = await json('/messaging/conversations', enTant(UUID_INDEPENDANT_2));
  assert.equal(liste.statut, 200, JSON.stringify(liste.corps));
  const vue = liste.corps.data.items.find((c) => c.id === conv.id);
  assert.ok(vue, 'la cible voit la conversation');
  assert.equal(vue.title, 'Ibra Indépendant', 'titre = nom de l’interlocuteur');

  const envoi = await json(`/messaging/conversations/${conv.id}/messages`, enTant(UUID_INDEPENDANT, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: 'Bonjour' }),
  }));
  assert.equal(envoi.statut, 201, JSON.stringify(envoi.corps));
  assert.equal(envoi.corps.data.senderOrgId, perso(UUID_INDEPENDANT), 'expédié depuis l’espace personnel');

  const tiers = await json(`/messaging/conversations/${conv.id}/messages`);
  assert.equal(tiers.statut, 404, 'un tiers (Awa) n’y accède pas');
});

test('MSG-01 levée : indépendant ↔ membre et membres d’une MÊME organisation — DIRECT ouvert', async () => {
  const mixte = await demarrer(UUID_INDEPENDANT, UUID_A);
  assert.equal(mixte.statut, 201, JSON.stringify(mixte.corps));
  const memeOrg = await demarrer(UUID_A, UUID_NON_VERIFIE);
  assert.equal(memeOrg.statut, 201, JSON.stringify(memeOrg.corps));
  assert.deepEqual([...memeOrg.corps.data.participantOrgIds].sort(), [perso(UUID_A), perso(UUID_NON_VERIFIE)].sort());
  // Awa (organisation active ORG) voit ses conversations entre personnes ET celles de son organisation.
  const liste = await json('/messaging/conversations');
  const ids = liste.corps.data.items.map((c) => c.id);
  assert.ok(ids.includes(mixte.corps.data.id) && ids.includes(memeOrg.corps.data.id));
});

test('MSG-01 levée : organisations DIFFÉRENTES — DIRECT ouvert entre personnes', async () => {
  const r = await demarrer(UUID_A, UUID_IMPORTE);
  assert.equal(r.statut, 201, JSON.stringify(r.corps));
});

test('MSG-01 levée : refus — soi-même (422), bloqué / suspendu / inconnu (404 neutre)', async () => {
  assert.equal((await demarrer(UUID_A, UUID_A)).statut, 422);
  assert.equal((await demarrer(UUID_A, UUID_BLOQUE)).statut, 404);
  assert.equal((await demarrer(UUID_A, UUID_B)).statut, 404);
  assert.equal((await demarrer(UUID_A, UUID_INCONNU)).statut, 404);
});

test('MSG-01 levée : appel AUDIO entre deux indépendants (éligibles, création, hôte sur son espace personnel)', async () => {
  const conv = (await demarrer(UUID_INDEPENDANT, UUID_INDEPENDANT_2)).corps.data;
  const eligibles = await json(`/calls/eligible?conversationId=${conv.id}`, enTant(UUID_INDEPENDANT));
  assert.equal(eligibles.statut, 200, JSON.stringify(eligibles.corps));
  assert.deepEqual(eligibles.corps.data.people.map((p) => p.userId), [UUID_INDEPENDANT_2]);

  const appel = await json('/calls', enTant(UUID_INDEPENDANT, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conversationId: conv.id, inviteeUserIds: [UUID_INDEPENDANT_2] }),
  }));
  assert.equal(appel.statut, 201, JSON.stringify(appel.corps));
  const session = fake._store.callSession.find((s) => s.conversationId === conv.id);
  assert.equal(session.callerOrganizationId, perso(UUID_INDEPENDANT));
  const invite = fake._store.callParticipant.find((p) => p.callId === session.id && p.userId === UUID_INDEPENDANT_2);
  assert.equal(invite.organizationId, perso(UUID_INDEPENDANT_2));
});
