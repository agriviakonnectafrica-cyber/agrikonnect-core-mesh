/**
 * INTÉGRATION SUR POSTGRESQL RÉEL — schéma isolé `comm_offline_test`.
 *
 *   npm run test:db:prepare   (une fois : crée/aligne le schéma de test)
 *   npm run test:db
 *
 * Application Express RÉELLE (identité, tenant, RBAC, validation, idempotence,
 * SQL brut, verrous consultatifs, Outbox) sur un port local éphémère ; base
 * PostgreSQL RÉELLE. Garde-fous, vérifiés AVANT toute écriture :
 *   - URL imposée par `scripts/test-db/schema-isole.mjs` (`schema=comm_offline_test`,
 *     connexion de session) ; jamais affichée ;
 *   - `current_schema()` ET `search_path` doivent valoir `comm_offline_test` :
 *     sinon arrêt immédiat (aucune ligne écrite, rien dans `public`) ;
 *   - données créées par CE passage (suffixe unique), supprimées à la fin.
 * Aucun appel externe : push coupé, aucun SMS (hors COMP-05), LiveKit sur un hôte
 * `.invalid` (le jeton audio est signé localement), stockage Supabase pointé
 * sur une adresse locale fermée (suppression des médias simulée et comptée).
 */
import crypto from 'node:crypto';

const { urlDeTest, SCHEMA_TEST } = await import('../../scripts/test-db/schema-isole.mjs');
const URL_TEST = urlDeTest();
const A = crypto.randomUUID();
const B = crypto.randomUUID();
const C = crypto.randomUUID();
const SUFFIXE = Date.now().toString(36);
const ORG_A = `org_cot_a_${SUFFIXE}`;
const ORG_B = `org_cot_b_${SUFFIXE}`;
const ORG_C = `org_cot_c_${SUFFIXE}`;

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: URL_TEST,
  DIRECT_URL: URL_TEST,
  IDENTITY_PROVIDER: 'local_dev',
  // Stockage : adresse locale fermée — aucune requête vers le Supabase partagé.
  SUPABASE_URL: 'http://127.0.0.1:9',
  EVENT_PUBLISHER: 'outbox',
  DEV_OPEN_ACCESS: 'true',
  DEV_OPEN_ACCESS_SCOPE: 'loopback',
  DEV_USER_ID: A,
  JOBS_ENABLED: 'false',
  REALTIME_ENABLED: 'true',
  RATE_LIMIT_STORE: 'memory',
  PUSH_ENABLED: 'false',
  EMAIL_PROVIDER: 'console',
  CALLS_ENABLED: 'true',
  LIVEKIT_URL: 'wss://livekit.test.invalid',
  LIVEKIT_API_KEY: 'cle-livekit-de-test',
  LIVEKIT_API_SECRET: 'secret-livekit-de-test-0123456789abcdef',
  // Service V1 de TEST : seule la portée `directory` (annuaire de communication).
  INTEGRATION_SERVICE_TOKENS: `v1-test:${'j'.repeat(48)}`,
  INTEGRATION_SERVICE_SCOPES: 'v1-test:directory',
});

const test = (await import('node:test')).default;
const assert = (await import('node:assert/strict')).default;
const { createServer } = await import('node:http');

const { prisma } = await import('../../src/config/prisma.js');

/* ── Garde-fou n°1 : on est DANS le schéma de test, sinon rien ne s'écrit ── */
const [{ schema, chemin }] = await prisma.$queryRaw`SELECT current_schema() AS schema, current_setting('search_path') AS chemin`;
if (schema !== SCHEMA_TEST || !String(chemin).includes(SCHEMA_TEST) || /\bpublic\b/.test(String(chemin))) {
  console.error(`ARRÊT : schéma courant « ${schema} » (search_path « ${chemin} ») — attendu ${SCHEMA_TEST} seul. Aucune écriture.`);
  process.exit(1);
}

const { createApp } = await import('../../src/app.js');
const { attachRealtime } = await import('../../src/realtime/index.js');
const { expirerSonneries } = await import('../../src/modules/calls/calls.service.js');
const { JOBS } = await import('../../src/jobs/index.js');
const { nouvelleCleStockage } = await import('../../src/shared/storageKeys.js');

/* ── Données de ce passage : ANNUAIRE DE COMMUNICATION (aucune table V1) ──
 * Mêmes fiches que celles qu'enverrait V1 par `POST /integration/directory`. */
const { importerFiches } = await import('../../src/ports/directoryPort.js');
const D = crypto.randomUUID();
const TELEPHONE_A = `+24381${String(Date.now()).slice(-7)}`;
await importerFiches({
  organizations: [ORG_A, ORG_B, ORG_C].map((id, i) => ({ id, name: `Ferme ${'ABC'[i]} ${SUFFIXE}`, slug: `ferme-${'abc'[i]}-${SUFFIXE}`, countryCode: 'CD', type: 'INDIVIDUAL', publicProfile: true })),
  users: [
    { id: A, firstName: 'Awa', lastName: 'Test', phone: TELEPHONE_A, phoneVerifiedAt: new Date(), emailVerified: true, memberships: [{ organizationId: ORG_A, roles: ['FARMER'] }] },
    { id: B, firstName: 'Bo', lastName: 'Test', emailVerified: true, memberships: [{ organizationId: ORG_B, roles: ['FARMER'] }] },
    { id: C, firstName: 'Cy', lastName: 'Test', emailVerified: true, memberships: [{ organizationId: ORG_C, roles: ['FARMER'] }] },
  ],
});

const app = createApp();
const serveur = createServer(app);
const io = attachRealtime(serveur, { intervalleFiletMs: 60_000 });
await new Promise((ok) => serveur.listen(0, '127.0.0.1', ok));
const API = `http://127.0.0.1:${serveur.address().port}/api/v1`;

const appeler = async (methode, chemin, { corps, en = A, entetes = {} } = {}) => {
  const reponse = await fetch(`${API}${chemin}`, {
    method: methode,
    headers: { 'x-dev-user-id': en, ...(corps !== undefined ? { 'content-type': 'application/json' } : {}), ...entetes },
    body: corps !== undefined ? JSON.stringify(corps) : undefined,
  });
  return { statut: reponse.status, corps: await reponse.json().catch(() => null) };
};

test.after(async () => {
  io.close();
  await new Promise((ok) => serveur.close(ok));
  // Nettoyage de CE passage, dans le schéma de test uniquement.
  const conv = (await prisma.conversation.findMany({ where: { participantOrgIds: { hasSome: [ORG_A, ORG_B, ORG_C] } }, select: { id: true } })).map((c) => c.id);
  const appels = (await prisma.callSession.findMany({ where: { conversationId: { in: conv } }, select: { id: true } })).map((c) => c.id);
  const etapes = [
    () => prisma.callEvent?.deleteMany({ where: { callId: { in: appels } } }),
    () => prisma.callParticipant.deleteMany({ where: { callId: { in: appels } } }),
    () => prisma.callSession.deleteMany({ where: { id: { in: appels } } }),
    () => prisma.message.deleteMany({ where: { conversationId: { in: conv } } }),
    () => prisma.conversation.deleteMany({ where: { id: { in: conv } } }),
    () => prisma.commOutboxEvent.deleteMany({ where: { OR: [{ actorId: { in: [A, B, C, D] } }, { aggregateId: { in: [...conv, ...appels] } }, { organizationId: { in: [ORG_A, ORG_B, ORG_C] } }] } }),
    () => prisma.commProfile.deleteMany({ where: { userId: { in: [A, B, C] } } }),
    () => prisma.notification.deleteMany({ where: { userId: { in: [A, B, C] } } }),
    () => prisma.notificationPreference.deleteMany({ where: { userId: { in: [A, B, C] } } }),
    () => prisma.pushDevice.deleteMany({ where: { userId: { in: [A, B, C] } } }),
    () => prisma.userBlock.deleteMany({ where: { OR: [{ blockerId: { in: [A, B, C] } }, { blockedId: { in: [A, B, C] } }] } }),
    () => prisma.idempotencyKey.deleteMany({ where: { OR: [{ userId: { in: [A, B, C] } }, { scope: { startsWith: 'comm.integration.v1-test.' } }] } }),
    () => prisma.commAuditEvent.deleteMany({ where: { OR: [{ actorId: { in: [A, B, C, D] } }, { actingFor: { in: [A, B, C, D] } }] } }),
    () => prisma.commDirectoryMembership.deleteMany({ where: { userId: { in: [A, B, C, D] } } }),
    () => prisma.commDirectoryUser.deleteMany({ where: { userId: { in: [A, B, C, D] } } }),
    () => prisma.commDirectoryOrganization.deleteMany({ where: { id: { in: [ORG_A, ORG_B, ORG_C] } } }),
  ];
  for (const etape of etapes) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await etape();
    } catch (erreur) {
      console.warn('nettoyage :', erreur.message.split('\n')[0]);
    }
  }
  await prisma.$disconnect();
});

/** Charge utile d'un JWT (sans vérification : lecture des droits émis). */
const chargeJwt = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
const trouverJwt = (valeur) => {
  if (typeof valeur === 'string' && /^ey[\w-]+\.[\w-]+\.[\w-]+$/.test(valeur)) return valeur;
  if (valeur && typeof valeur === 'object') for (const v of Object.values(valeur)) { const j = trouverJwt(v); if (j) return j; }
  return null;
};

let conversationId;

/* ─────────────── 5. Démarrage réel ─────────────── */

test('DB : /health 200 et /me 200 en accès ouvert local (identité lue dans l’annuaire de communication)', async () => {
  assert.equal((await appeler('GET', '/health')).statut, 200);
  const moi = await appeler('GET', '/comm/me');
  assert.equal(moi.statut, 200, JSON.stringify(moi.corps));
  assert.equal(moi.corps.data.user.id, A);
  assert.equal(moi.corps.data.devOpenAccess, true);
  assert.equal(moi.corps.data.activeOrganizationId, ORG_A);
});

/* ─────────────── 1. Message + rejeu localTempId ─────────────── */

test('DB : conversation directe, message, rejeu du même localTempId sans doublon', async () => {
  const ouverte = await appeler('POST', '/messaging/conversations', { corps: { subjectType: 'DIRECT', subjectId: `dm_${SUFFIXE}_ab`, participantOrgIds: [ORG_B] } });
  assert.ok([200, 201].includes(ouverte.statut), JSON.stringify(ouverte.corps));
  conversationId = ouverte.corps.data.conversation?.id ?? ouverte.corps.data.id;
  assert.ok(conversationId);

  const localTempId = `loc_${crypto.randomUUID().replaceAll('-', '')}`.slice(0, 36);
  const envoi = () => appeler('POST', `/messaging/conversations/${conversationId}/messages`, { corps: { body: 'Bonjour (hors ligne)', localTempId } });
  const premier = await envoi();
  assert.equal(premier.statut, 201, JSON.stringify(premier.corps));
  const second = await envoi();
  assert.ok([200, 201].includes(second.statut), JSON.stringify(second.corps));
  const lignes = await prisma.message.findMany({ where: { conversationId, body: 'Bonjour (hors ligne)' } });
  assert.equal(lignes.length, 1, 'rejeu idempotent : une seule ligne en base');
  assert.equal(lignes[0].id, localTempId, 'identifiant serveur = identifiant local');

  // Outbox : l'événement existe dans la même base, publié dans la transaction.
  const evt = await prisma.commOutboxEvent.findFirst({ where: { type: 'comm.message.sent.v1', aggregateId: localTempId } });
  assert.ok(evt, 'comm.message.sent.v1 dans comm_outbox_events (Outbox PROPRE, jamais domain_events de V1)');
  assert.equal(evt.envelope.payload.viaOfflineSync, true);
  assert.equal(evt.organizationId, ORG_A);
  assert.equal(JSON.stringify(evt.envelope).includes('Bonjour'), false, 'aucun contenu de message dans l’événement');
});

/* ─────────────── 1 bis. D-P5-01 : idempotence de l'envoi par Idempotency-Key ───────────────
 * Arbitrage du fondateur (options A + B) : la route d'envoi honore l'en-tête
 * `Idempotency-Key` (middleware existant, portée `comm.message.post`), y compris
 * SANS `localTempId` (parcours Web historique). Mode d'origine non strict ici
 * (topologie CORE-MESH non chargée) : depuis l'arbitrage du 2026-12-18, corps
 * différent → 409 dans TOUS les modes (IDEM-M2, IDEM-M4), jamais de second
 * message ; l'origine stricte est prouvée par OS-4 et le banc croisé (P5-M3H). */

/** POST d'envoi avec en-têtes de réponse (rejeu signalé par `Idempotent-Replayed`). */
const envoyerAvecCle = async (conversation, corps, cle) => {
  const reponse = await fetch(`${API}/messaging/conversations/${conversation}/messages`, {
    method: 'POST',
    headers: { 'x-dev-user-id': A, 'content-type': 'application/json', 'idempotency-key': cle },
    body: JSON.stringify(corps),
  });
  return { statut: reponse.status, rejoue: reponse.headers.get('idempotent-replayed'), corps: await reponse.json().catch(() => null) };
};
const compterMessages = (texte) => prisma.message.count({ where: { conversationId, body: texte } });

test('DB IDEM-M1 : même Idempotency-Key + même corps (sans localTempId) → rejeu, une seule ligne', async () => {
  const cle = `idem-m1-${crypto.randomUUID()}`;
  const texte = `IDEM-M1 ${SUFFIXE}`;
  const r1 = await envoyerAvecCle(conversationId, { body: texte }, cle);
  const r2 = await envoyerAvecCle(conversationId, { body: texte }, cle);
  assert.equal(r1.statut, 201, JSON.stringify(r1.corps));
  assert.equal(r2.statut, 201, 'le rejeu rend le statut d’origine');
  assert.equal(r2.rejoue, 'true', 'réponse rejouée, aucune nouvelle exécution');
  assert.equal(r2.corps?.data?.id, r1.corps?.data?.id, 'même message');
  assert.equal(await compterMessages(texte), 1, 'une seule ligne en base');
});

test('DB IDEM-M2 : même Idempotency-Key + corps différent → 409, aucun second message', async () => {
  const cle = `idem-m2-${crypto.randomUUID()}`;
  const texte = `IDEM-M2 ${SUFFIXE}`;
  const autre = `IDEM-M2 autre ${SUFFIXE}`;
  const r1 = await envoyerAvecCle(conversationId, { body: texte }, cle);
  const r2 = await envoyerAvecCle(conversationId, { body: autre }, cle);
  assert.equal(r1.statut, 201);
  assert.equal(r2.statut, 409, 'arbitrage du 2026-12-18 : 409 dans tous les modes');
  assert.equal(r2.corps?.code ?? r2.corps?.error?.code, 'IDEMPOTENCY_KEY_REUSED', JSON.stringify(r2.corps));
  assert.equal(await compterMessages(texte), 1);
  assert.equal(await compterMessages(autre), 0, 'le corps différent n’est jamais écrit sous une clé déjà utilisée');
});

test('DB IDEM-M3 : 6 envois concurrents sous la même clé → une seule ligne', async () => {
  const cle = `idem-m3-${crypto.randomUUID()}`;
  const texte = `IDEM-M3 ${SUFFIXE}`;
  const reponses = await Promise.all(Array.from({ length: 6 }, () => envoyerAvecCle(conversationId, { body: texte }, cle)));
  const statuts = reponses.map((r) => r.statut);
  assert.ok(statuts.every((s) => s === 201 || s === 409), `statuts : ${statuts}`);
  assert.ok(statuts.includes(201));
  assert.equal(await compterMessages(texte), 1, 'aucun doublon sous concurrence');
  const ids = new Set(reponses.filter((r) => r.statut === 201).map((r) => r.corps?.data?.id));
  assert.equal(ids.size, 1, 'toutes les réponses 201 désignent le même message');
});

/*
 * IDEM-M4 (arbitrage du fondateur du 2026-12-18) — `COREMESH_ORIGINE_STRICTE=false`
 * EXPLICITE : même requête → rejeu sans doublon ; texte différent → 409 ; autre
 * conversation → 409 ; jamais de second message.
 */
test('DB IDEM-M4 : COREMESH_ORIGINE_STRICTE=false — rejeu, texte différent 409, autre conversation 409', async () => {
  const avant = process.env.COREMESH_ORIGINE_STRICTE;
  process.env.COREMESH_ORIGINE_STRICTE = 'false';
  try {
    // Seconde conversation de A (avec C) pour le cas « autre conversation ».
    const ouverte = await appeler('POST', '/messaging/conversations', { corps: { subjectType: 'DIRECT', subjectId: `dm_${SUFFIXE}_ac`, participantOrgIds: [ORG_C] } });
    assert.ok([200, 201].includes(ouverte.statut), JSON.stringify(ouverte.corps));
    const autreConversation = ouverte.corps.data.conversation?.id ?? ouverte.corps.data.id;
    assert.ok(autreConversation && autreConversation !== conversationId);

    const cle = `idem-m4-${crypto.randomUUID()}`;
    const texte = `IDEM-M4 ${SUFFIXE}`;
    const texteAutre = `IDEM-M4 autre ${SUFFIXE}`;
    const r1 = await envoyerAvecCle(conversationId, { body: texte }, cle);
    const r2 = await envoyerAvecCle(conversationId, { body: texte }, cle);
    const r3 = await envoyerAvecCle(conversationId, { body: texteAutre }, cle);
    const r4 = await envoyerAvecCle(autreConversation, { body: texte }, cle);
    const code = (r) => r.corps?.code ?? r.corps?.error?.code;

    assert.equal(r1.statut, 201, JSON.stringify(r1.corps));
    assert.equal(r2.statut, 201);
    assert.equal(r2.rejoue, 'true', 'même requête : rejeu');
    assert.equal(r2.corps?.data?.id, r1.corps?.data?.id, 'même message');
    assert.equal(r3.statut, 409, `texte différent : ${JSON.stringify(r3.corps)}`);
    assert.equal(code(r3), 'IDEMPOTENCY_KEY_REUSED');
    assert.equal(r4.statut, 409, `autre conversation : ${JSON.stringify(r4.corps)}`);
    assert.equal(code(r4), 'IDEMPOTENCY_KEY_REUSED');
    assert.equal(await compterMessages(texte), 1, 'un seul message dans le premier fil');
    assert.equal(await compterMessages(texteAutre), 0, 'texte différent jamais écrit');
    assert.equal(await prisma.message.count({ where: { conversationId: autreConversation, body: texte } }), 0, 'rien dans l’autre fil');
  } finally {
    if (avant === undefined) delete process.env.COREMESH_ORIGINE_STRICTE; else process.env.COREMESH_ORIGINE_STRICTE = avant;
  }
});

/* ─────────────── 2. Synchronisation delta ─────────────── */

test('DB : POST /messaging/sync renvoie le delta du fil pour l’autre participant', async () => {
  const delta = await appeler('POST', '/messaging/sync', { en: B, corps: { lastPulledAt: 0, roomIds: [conversationId] } });
  assert.equal(delta.statut, 200, JSON.stringify(delta.corps));
  const crees = delta.corps.data.created ?? [];
  assert.ok(crees.some((m) => (m.content ?? m.body) === 'Bonjour (hors ligne)'), JSON.stringify(delta.corps.data).slice(0, 300));
  assert.equal(typeof delta.corps.data.serverTimestamp, 'number');
  const vide = await appeler('POST', '/messaging/sync', { en: B, corps: { lastPulledAt: delta.corps.data.serverTimestamp, roomIds: [conversationId] } });
  assert.equal((vide.corps.data.created ?? []).length, 0, 'rien de nouveau après le curseur');
});

/* ─────────────── 3. Appel audio complet ─────────────── */

test('DB : appel → sonnerie → accept → jeton AUDIO seul → fin', async () => {
  const cree = await appeler('POST', '/calls', { corps: { conversationId, inviteeUserIds: [B] } });
  assert.equal(cree.statut, 201, JSON.stringify(cree.corps));
  const callId = cree.corps.data.call.id;
  assert.equal(cree.corps.data.call.status, 'RINGING');

  const accepte = await appeler('POST', `/calls/${callId}/accept`, { en: B, corps: {} });
  assert.equal(accepte.statut, 200, JSON.stringify(accepte.corps));
  const jwt = trouverJwt(accepte.corps.data);
  assert.ok(jwt, 'jeton LiveKit délivré');
  const droits = chargeJwt(jwt).video;
  assert.deepEqual(droits.canPublishSources, ['microphone'], 'micro uniquement');
  assert.equal(JSON.stringify(droits).includes('camera'), false, 'aucune caméra');
  assert.equal(JSON.stringify(droits).includes('screen_share'), false, 'aucun partage d’écran');

  const fin = await appeler('POST', `/calls/${callId}/end`, { corps: {} });
  assert.equal(fin.statut, 200, JSON.stringify(fin.corps));
  assert.equal((await prisma.callSession.findUnique({ where: { id: callId } })).status, 'ENDED');
  assert.ok(await prisma.commOutboxEvent.findFirst({ where: { type: 'comm.call.started.v1', aggregateId: callId } }));
  assert.ok(await prisma.commOutboxEvent.findFirst({ where: { type: 'comm.call.ended.v1', aggregateId: callId } }));
});

test('DB : appel refusé ⇒ DECLINED ; sonnerie expirée ⇒ MISSED', async () => {
  const refuse = await appeler('POST', '/calls', { corps: { conversationId, inviteeUserIds: [B] } });
  assert.equal(refuse.statut, 201, JSON.stringify(refuse.corps));
  const r = await appeler('POST', `/calls/${refuse.corps.data.call.id}/decline`, { en: B, corps: {} });
  assert.equal(r.statut, 200, JSON.stringify(r.corps));
  assert.equal((await prisma.callSession.findUnique({ where: { id: refuse.corps.data.call.id } })).status, 'DECLINED');

  const manque = await appeler('POST', '/calls', { corps: { conversationId, inviteeUserIds: [B] } });
  assert.equal(manque.statut, 201, JSON.stringify(manque.corps));
  const id = manque.corps.data.call.id;
  await prisma.callSession.update({ where: { id }, data: { ringExpiresAt: new Date(Date.now() - 1000) } });
  await expirerSonneries(new Date());
  assert.equal((await prisma.callSession.findUnique({ where: { id } })).status, 'MISSED');
});

/* ─────────────── 4. Push, heures silencieuses, blocage (statuts et SMS retirés) ─────────────── */

test('DB : /me/push-devices — enregistrer, lister, retirer (ses appareils seulement)', async () => {
  const jeton = `fcm-test-${crypto.randomBytes(24).toString('hex')}`;
  const ajout = await appeler('POST', '/comm/me/push-devices', { corps: { provider: 'FCM', token: jeton, installationId: `inst-${SUFFIXE}`, appVersion: '1.0.0' } });
  assert.equal(ajout.statut, 201, JSON.stringify(ajout.corps));
  const liste = await appeler('GET', '/comm/me/push-devices');
  assert.equal(liste.corps.data.length, 1);
  assert.equal(liste.corps.data[0].tokenSuffix, jeton.slice(-6), 'jeton jamais exposé en entier');
  assert.equal((await appeler('GET', '/comm/me/push-devices', { en: B })).corps.data.length, 0, 'B ne voit pas les appareils de A');
  const retrait = await appeler('DELETE', `/comm/me/push-devices/${liste.corps.data[0].id}`);
  assert.equal(retrait.statut, 200);
  assert.equal((await appeler('GET', '/comm/me/push-devices')).corps.data.length, 0);
});

test('DB : statuts et SMS ne sont plus servis par COMP-05 (décision du 2026-12-16)', async () => {
  // Routes non montées : 404 (le SMS sortant relève de COMP-06 / CORE-INT-01).
  for (const [methode, chemin] of [['GET', '/statuses'], ['POST', '/statuses'], ['GET', '/sms/settings'], ['POST', '/sms/consent']]) {
    const r = await appeler(methode, chemin, methode === 'POST' ? { corps: {} } : {});
    assert.equal(r.statut, 404, `${methode} ${chemin} → ${r.statut}`);
  }
  // Le contexte /comm/me n'annonce plus aucune permission SMS.
  const moi = await appeler('GET', '/comm/me');
  assert.equal(moi.statut, 200);
  assert.equal(moi.corps.data.permissions.some((p) => p.startsWith('sms.')), false);
});

test('DB : /comm-profile — défauts, mise à jour, Push agrégé, quietHours appliquées (sans statuts ni SMS)', async () => {
  const lu = await appeler('GET', '/comm-profile');
  assert.equal(lu.statut, 200, JSON.stringify(lu.corps));
  assert.equal(lu.corps.data.persisted, false);
  assert.equal(lu.corps.data.visibility.readReceipts, true);
  assert.equal(lu.corps.data.quietHours.enabled, false);
  assert.deepEqual(lu.corps.data.quietHours.appliesTo, ['PUSH'], 'le silence ne vise plus que le Push');
  assert.equal(lu.corps.data.accountName, 'Awa Test', 'nom du compte (IdentityContext) en lecture seule');
  assert.equal('sms' in lu.corps.data, false, 'aucun bloc SMS exposé');
  assert.equal('statusPrivacy' in lu.corps.data.visibility, false, 'aucune audience de statut exposée');

  const maj = await appeler('PUT', '/comm-profile', { corps: {
    displayName: 'Awa · Coop', mood: 'Au champ',
    visibility: { lastSeen: 'NOBODY', readReceipts: false },
    quietHours: { enabled: true, start: '00:00', end: '23:59', timezone: 'Africa/Kinshasa' },
  } });
  assert.equal(maj.statut, 200, JSON.stringify(maj.corps));
  assert.equal(maj.corps.data.effectiveDisplayName, 'Awa · Coop');
  assert.equal(maj.corps.data.mood, 'Au champ');
  assert.equal(maj.corps.data.visibility.lastSeen, 'NOBODY');
  assert.equal(maj.corps.data.quietHours.activeNow, true);
  assert.equal((await prisma.commDirectoryUser.findUnique({ where: { userId: A } })).firstName, 'Awa', 'nom du compte (annuaire) inchangé : le profil de communication est séparé');

  assert.equal((await appeler('PUT', '/comm-profile', { corps: { visibility: { statusPrivacy: 'SELECTED' } } })).statut, 422, 'champ statuts retiré : refusé');
  assert.equal((await appeler('PUT', '/comm-profile', { corps: { quietHours: { start: '25:00' } } })).statut, 422);
  assert.equal((await appeler('PUT', '/comm-profile', { corps: { userId: B } })).statut, 422, 'aucun identifiant d’autrui accepté');

  // Push agrégé (source : /me/push-devices) ; le jeton n'est jamais exposé.
  const jeton = `fcm-test-${crypto.randomBytes(24).toString('hex')}`;
  assert.equal((await appeler('POST', '/comm/me/push-devices', { corps: { provider: 'FCM', token: jeton, installationId: `inst2-${SUFFIXE}` } })).statut, 201);
  const agrege = await appeler('GET', '/comm-profile');
  assert.equal(agrege.corps.data.push.devices.length, 1);
  assert.equal(JSON.stringify(agrege.corps.data).includes(jeton), false, 'jeton Push jamais exposé');

  // Heures de silence personnelles : A est en silence, B non.
  const { enSilenceUtilisateur } = await import('../../src/shared/silenceUtilisateur.js');
  assert.equal(await enSilenceUtilisateur(A), true);
  assert.equal(await enSilenceUtilisateur(B), false, 'B n’a pas d’heures de silence');
});

test('DB : accusés de lecture coupés par A — B ne voit plus la lecture de A', async () => {
  const msg = await appeler('POST', `/messaging/conversations/${conversationId}/messages`, { en: B, corps: { body: 'Lu ?' } });
  assert.equal(msg.statut, 201, JSON.stringify(msg.corps));
  await appeler('GET', `/messaging/conversations/${conversationId}/messages`); // A lit
  const vueB = await appeler('GET', `/messaging/conversations/${conversationId}/messages`, { en: B });
  const lu = vueB.corps.data.messages.find((m) => m.id === msg.corps.data.id);
  assert.ok(lu);
  assert.equal((lu.readBy ?? []).includes(A), false, 'lecture de A masquée');
  const enBase = await prisma.message.findUnique({ where: { id: msg.corps.data.id } });
  assert.ok(enBase.readBy.includes(A), 'la lecture reste enregistrée (non-lus de A corrects)');
});

test('DB : blocage — B bloqué par A : ses nouveaux messages ne sont plus livrés à A', async () => {
  const bloque = await appeler('POST', '/messaging/blocks', { corps: { userId: B } });
  assert.ok([200, 201].includes(bloque.statut), JSON.stringify(bloque.corps));
  const liste = await appeler('GET', '/messaging/blocks');
  assert.ok(liste.corps.data.items.some((i) => (i.userId ?? i.blockedId ?? i.id) === B || JSON.stringify(i).includes(B)));

  const avant = Date.now() - 1;
  await appeler('POST', `/messaging/conversations/${conversationId}/messages`, { en: B, corps: { body: 'Message après blocage' } });
  const delta = await appeler('POST', '/messaging/sync', { corps: { lastPulledAt: avant, roomIds: [conversationId] } });
  assert.equal(delta.statut, 200);
  assert.equal(JSON.stringify(delta.corps.data).includes('Message après blocage'), false, 'invisible pour A');

  assert.equal((await appeler('DELETE', `/messaging/blocks/${B}`)).statut, 200);
});

/* ─────────────── 8. Isolation V1 et annuaire de communication ─────────────── */

test('DB : le schéma de test ne contient QUE des tables de communication, toutes sous RLS', async () => {
  const tables = await prisma.$queryRaw`
    SELECT c.relname AS nom, c.relrowsecurity AS rls
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relkind = 'r'
      AND c.relname NOT IN ('_prisma_migrations', 'technical_schema_migration')
    ORDER BY c.relname`;
  const noms = tables.map((t) => t.nom);
  for (const v1 of ['profiles', 'memberships', 'organizations', 'domain_events', 'audit_logs', 'settings', 'farms', 'plots']) {
    assert.equal(noms.includes(v1), false, `table V1 « ${v1} » absente`);
  }
  for (const attendue of ['comm_directory_users', 'comm_directory_organizations', 'comm_directory_memberships', 'comm_outbox_events', 'comm_audit_events', 'comm_audit_obs_relay', 'comm_statuses', 'conversations', 'call_sessions']) {
    assert.ok(noms.includes(attendue), `table ${attendue} présente`);
  }
  assert.equal(noms.length, 23, `23 tables de communication (22 + relais d’audit OBS) (${noms.join(', ')})`);
  assert.deepEqual(tables.filter((t) => !t.rls).map((t) => t.nom), [], 'RLS activée partout (accès via le service seulement)');
  // Catalogue pg_constraint (visible de tout rôle) : information_schema ne montre
  // que les tables POSSÉDÉES par le rôle courant, ce qui rendrait la preuve vide
  // pour le rôle runtime de core_communication.
  const [fk] = await prisma.$queryRaw`
    SELECT count(*) FILTER (WHERE rn.nspname <> n.nspname)::int AS hors,
           count(*) FILTER (WHERE rn.nspname = n.nspname)::int AS internes
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_class r ON r.oid = c.confrelid JOIN pg_namespace rn ON rn.oid = r.relnamespace
     WHERE c.contype = 'f' AND n.nspname = current_schema()`;
  assert.equal(fk.hors, 0, 'aucune clé étrangère hors du schéma de communication');
  assert.ok(fk.internes >= 6, `preuve non vide : ${fk.internes} clés étrangères internes`);
});

test('DB : POST /integration/directory (portée V1 `directory`) puis contexte de communication de la personne importée', async () => {
  const fiche = {
    users: [{ id: D, firstName: 'Dia', lastName: 'Importée', locale: 'en', emailVerified: true, memberships: [{ organizationId: ORG_B, roles: ['FARMER'] }] }],
  };
  const reponse = await fetch(`${API}/integration/directory`, {
    method: 'POST',
    headers: { authorization: `Bearer ${'j'.repeat(48)}`, 'content-type': 'application/json', 'idempotency-key': `annuaire-${SUFFIXE}` },
    body: JSON.stringify(fiche),
  });
  assert.equal(reponse.status, 200, await reponse.clone().text());
  const enBase = await prisma.commDirectoryUser.findUnique({ where: { userId: D }, include: { memberships: true } });
  assert.equal(enBase.source, 'integration');
  assert.equal(enBase.locale, 'en');
  assert.deepEqual(enBase.memberships.map((m) => [m.organizationId, m.status]), [[ORG_B, 'ACTIVE']]);
  assert.equal((await prisma.commDirectoryOrganization.findUnique({ where: { id: ORG_B } })).name, `Ferme B ${SUFFIXE}`, 'organisation non renommée par une fiche de personne');

  const moi = await appeler('GET', '/comm/me', { en: D });
  assert.equal(moi.statut, 200, JSON.stringify(moi.corps));
  assert.equal(moi.corps.data.activeOrganizationId, ORG_B);
});
