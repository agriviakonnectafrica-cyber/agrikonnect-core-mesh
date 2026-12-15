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
 * Aucun appel externe : push coupé, SMS « console », LiveKit sur un hôte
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
  SMS_PROVIDER: 'console',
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
const statuts = await import('../../src/modules/status/status.service.js');
const { JOBS } = await import('../../src/jobs/index.js');
const { nouvelleCleStockage } = await import('../../src/shared/storageKeys.js');
const mediasSupprimes = [];
statuts.definirSuppresseurMedias(async (cles) => { mediasSupprimes.push(...cles); return { removed: cles.length }; });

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
    () => prisma.commStatus.deleteMany({ where: { userId: { in: [A, B, C] } } }),
    () => prisma.commProfile.deleteMany({ where: { userId: { in: [A, B, C] } } }),
    () => prisma.notification.deleteMany({ where: { userId: { in: [A, B, C] } } }),
    () => prisma.notificationPreference.deleteMany({ where: { userId: { in: [A, B, C] } } }),
    () => prisma.smsConsent.deleteMany({ where: { userId: { in: [A, B, C] } } }),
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
  statuts.definirHorloge(null);
  statuts.definirSuppresseurMedias(null);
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

/* ─────────────── 4. Push, SMS opt-in, heures silencieuses, blocage ─────────────── */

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

test('DB : consentement SMS opt-in (donner, lire, retirer) et heures silencieuses exposées', async () => {
  const reglages = await appeler('GET', '/sms/settings');
  assert.equal(reglages.statut, 200);
  assert.deepEqual(Object.keys(reglages.corps.data.quietHours).sort(), ['enabled', 'end', 'start', 'timezone']);
  assert.equal(JSON.stringify(reglages.corps.data).includes('AUTH_TOKEN'), false);

  assert.equal((await appeler('GET', '/sms/consent')).corps.data.count, 0, 'aucun consentement par défaut (opt-in)');
  assert.equal((await appeler('POST', '/sms/consent', { corps: { noticeVersion: 'test' } })).statut, 201);
  const accorde = await appeler('GET', '/sms/consent');
  assert.equal(accorde.corps.data.items[0].status, 'GRANTED');
  assert.equal((await appeler('DELETE', '/sms/consent', { corps: {} })).statut, 200);
  assert.equal((await appeler('GET', '/sms/consent')).corps.data.items[0].status, 'WITHDRAWN', 'retrait tracé, ligne conservée');

  // Préférence SMS : opt-in par type.
  const pref = await appeler('PUT', '/notifications/preferences', { corps: { preferences: [{ type: 'message.new', channel: 'SMS', enabled: true }] } });
  assert.equal(pref.statut, 200, JSON.stringify(pref.corps));
});

/* ─────────────── 6. Statuts éphémères 24 h ─────────────── */

let statutTexteId;
let statutImageId;
const cleImage = nouvelleCleStockage(ORG_A, 'media', 'jpg');

test('DB : publier un statut texte stylé (24 h exactes, Outbox sans texte) et rejeu localTempId', async () => {
  const localTempId = `st_${crypto.randomUUID().replaceAll('-', '')}`.slice(0, 32);
  const corps = { kind: 'TEXT', text: 'Au champ ce matin 🌱', backgroundColor: '#2D6A4F', font: 'SERIF', localTempId };
  const pub = await appeler('POST', '/statuses', { corps });
  assert.equal(pub.statut, 201, JSON.stringify(pub.corps));
  statutTexteId = pub.corps.data.id;
  const ligne = await prisma.commStatus.findUnique({ where: { id: statutTexteId } });
  assert.equal(ligne.expiresAt.getTime() - ligne.createdAt.getTime(), 24 * 3600 * 1000, 'expiresAt = createdAt + 24 h');
  assert.equal(ligne.font, 'SERIF');

  const rejeu = await appeler('POST', '/statuses', { corps });
  assert.equal(rejeu.statut, 200, JSON.stringify(rejeu.corps));
  assert.equal(rejeu.corps.data.id, statutTexteId);
  assert.equal(rejeu.corps.data.replayed, true);
  assert.equal(await prisma.commStatus.count({ where: { userId: A } }), 1, 'aucun doublon hors ligne');

  const evt = await prisma.commOutboxEvent.findFirst({ where: { type: 'comm.status.published.v1', aggregateId: statutTexteId } });
  assert.ok(evt, 'comm.status.published.v1 dans comm_outbox_events');
  assert.equal(evt.envelope.payload.viaOfflineSync, true);
  assert.equal(JSON.stringify(evt.envelope).includes('Au champ'), false, 'aucun texte dans l’événement');

  // La contrainte CHECK refuse toute autre durée de vie.
  await assert.rejects(prisma.commStatus.create({ data: {
    id: crypto.randomUUID(), userId: A, organizationId: ORG_A, kind: 'TEXT', text: 'x',
    createdAt: new Date(), expiresAt: new Date(Date.now() + 48 * 3600 * 1000),
  } }), /comm_statuses_expires_24h_check|check constraint/i);
});

test('DB : statut photo + légende ; validation (vidéo refusée, clé étrangère refusée)', async () => {
  const pub = await appeler('POST', '/statuses', { corps: { kind: 'IMAGE', mediaKey: cleImage, mediaMimeType: 'image/jpeg', caption: 'Récolte du jour' } });
  assert.equal(pub.statut, 201, JSON.stringify(pub.corps));
  statutImageId = pub.corps.data.id;
  assert.equal((await appeler('POST', '/statuses', { corps: { kind: 'VIDEO', mediaKey: cleImage } })).statut, 422);
  const etrangere = nouvelleCleStockage(ORG_B, 'media', 'jpg');
  assert.equal((await appeler('POST', '/statuses', { corps: { kind: 'IMAGE', mediaKey: etrangere, mediaMimeType: 'image/jpeg' } })).statut, 422);
  assert.equal((await appeler('POST', '/statuses', { corps: { kind: 'AUDIO', mediaKey: cleImage, mediaMimeType: 'audio/mp4', durationMs: 90_000 } })).statut, 422);
});

test('DB : GET /statuses groupé (Mon statut / Récents / Vus) ; contact voit, non-contact non', async () => {
  const moi = await appeler('GET', '/statuses');
  assert.equal(moi.statut, 200, JSON.stringify(moi.corps));
  assert.deepEqual(moi.corps.data.mine.statuses.map((x) => x.id), [statutTexteId, statutImageId]);
  assert.equal(moi.corps.data.mine.statuses[0].viewCount, 0);

  const b = await appeler('GET', '/statuses', { en: B });
  assert.equal(b.statut, 200);
  assert.equal(b.corps.data.recent.length, 1, 'B partage une conversation avec A');
  assert.equal(b.corps.data.recent[0].author.userId, A);
  assert.equal(b.corps.data.recent[0].unseenCount, 2);
  assert.equal(b.corps.data.viewed.length, 0);

  const c = await appeler('GET', '/statuses', { en: C });
  assert.equal(c.corps.data.recent.length + c.corps.data.viewed.length, 0, 'C n’est pas un contact : rien');
  assert.equal((await appeler('POST', `/statuses/${statutTexteId}/view`, { en: C, corps: {} })).statut, 404, 'hors audience = 404');
});

test('DB : vues — enregistrées une fois, passage en « Vues », compteur et liste pour l’auteur seul', async () => {
  for (const id of [statutTexteId, statutImageId]) {
    const v = await appeler('POST', `/statuses/${id}/view`, { en: B, corps: {} });
    assert.equal(v.statut, 200, JSON.stringify(v.corps));
  }
  const deux = await appeler('POST', `/statuses/${statutTexteId}/view`, { en: B, corps: {} });
  assert.equal(deux.corps.data.replayed, true);
  assert.equal(await prisma.commStatusView.count({ where: { statusId: statutTexteId } }), 1);

  const b = await appeler('GET', '/statuses', { en: B });
  assert.equal(b.corps.data.recent.length, 0);
  assert.equal(b.corps.data.viewed[0].author.userId, A);

  const spect = await appeler('GET', `/statuses/${statutTexteId}/viewers`);
  assert.equal(spect.statut, 200, JSON.stringify(spect.corps));
  assert.equal(spect.corps.data.viewCount, 1);
  assert.equal(spect.corps.data.items[0].viewer.userId, B);
  assert.equal((await appeler('GET', `/statuses/${statutTexteId}/viewers`, { en: B })).statut, 404, 'liste réservée à l’auteur');
  assert.equal((await appeler('POST', `/statuses/${statutTexteId}/view`, { corps: {} })).corps.data.own, true);
});

test('DB : confidentialité SELECTED — seul le contact choisi voit', async () => {
  const refus = await appeler('POST', '/statuses', { corps: { kind: 'TEXT', text: 'Pour C', privacy: 'SELECTED', audienceOrgIds: [ORG_C] } });
  assert.equal(refus.statut, 422, 'C n’est pas un contact de conversation');
  const pub = await appeler('POST', '/statuses', { corps: { kind: 'TEXT', text: 'Pour B', privacy: 'SELECTED', audienceOrgIds: [ORG_B] } });
  assert.equal(pub.statut, 201, JSON.stringify(pub.corps));
  const b = await appeler('GET', '/statuses', { en: B });
  assert.ok(b.corps.data.recent[0].statuses.some((x) => x.id === pub.corps.data.id));
  assert.equal((await appeler('DELETE', `/statuses/${pub.corps.data.id}`, { en: B })).statut, 404, 'seul l’auteur supprime');
  assert.equal((await appeler('DELETE', `/statuses/${pub.corps.data.id}`)).statut, 200);
  assert.equal(await prisma.commStatus.count({ where: { id: pub.corps.data.id } }), 0);
});

test('DB : après 24 h — masqué immédiatement, puis purgé (statut, vues, média) par la tâche', async () => {
  // Horloge avancée de 24 h + 1 s : aucune écriture « truquée » en base.
  statuts.definirHorloge(() => new Date(Date.now() + 24 * 3600 * 1000 + 1000));
  try {
    const b = await appeler('POST', `/statuses/${statutImageId}/view`, { en: B, corps: {} });
    assert.equal(b.statut, 404, 'statut expiré : 404');
    // La liste purge à la volée puis ne renvoie rien d'expiré.
    const liste = await appeler('GET', '/statuses', { en: B });
    assert.equal(liste.corps.data.recent.length + liste.corps.data.viewed.length, 0);
    assert.equal((await appeler('GET', '/statuses')).corps.data.mine.statuses.length, 0);

    const bilan = await JOBS['status.purgeExpired'].run();
    assert.equal(typeof bilan.deleted, 'number');
    assert.equal(await prisma.commStatus.count({ where: { userId: A } }), 0, 'statuts supprimés');
    assert.equal(await prisma.commStatusView.count({ where: { statusId: { in: [statutTexteId, statutImageId] } } }), 0, 'vues supprimées en cascade');
    assert.ok(mediasSupprimes.includes(cleImage), 'média supprimé du stockage');
  } finally {
    statuts.definirHorloge(null);
  }
});

/* ─────────────── 7. Profil de communication ─────────────── */

test('DB : /comm-profile — défauts, mise à jour, Push/SMS opt-in agrégés, quietHours appliquées', async () => {
  const lu = await appeler('GET', '/comm-profile');
  assert.equal(lu.statut, 200, JSON.stringify(lu.corps));
  assert.equal(lu.corps.data.persisted, false);
  assert.equal(lu.corps.data.visibility.readReceipts, true);
  assert.equal(lu.corps.data.quietHours.enabled, false);
  assert.equal(lu.corps.data.accountName, 'Awa Test', 'nom du compte (IdentityContext) en lecture seule');

  const maj = await appeler('PUT', '/comm-profile', { corps: {
    displayName: 'Awa · Coop', mood: 'Au champ',
    visibility: { lastSeen: 'NOBODY', readReceipts: false, statusPrivacy: 'SELECTED', statusAudienceOrgIds: [ORG_B] },
    quietHours: { enabled: true, start: '00:00', end: '23:59', timezone: 'Africa/Kinshasa' },
  } });
  assert.equal(maj.statut, 200, JSON.stringify(maj.corps));
  assert.equal(maj.corps.data.effectiveDisplayName, 'Awa · Coop');
  assert.equal(maj.corps.data.mood, 'Au champ');
  assert.equal(maj.corps.data.visibility.lastSeen, 'NOBODY');
  assert.equal(maj.corps.data.quietHours.activeNow, true);
  assert.equal((await prisma.commDirectoryUser.findUnique({ where: { userId: A } })).firstName, 'Awa', 'nom du compte (annuaire) inchangé : le profil de communication est séparé');

  assert.equal((await appeler('PUT', '/comm-profile', { corps: { visibility: { statusAudienceOrgIds: [ORG_C] } } })).statut, 422, 'audience hors contacts refusée');
  assert.equal((await appeler('PUT', '/comm-profile', { corps: { quietHours: { start: '25:00' } } })).statut, 422);
  assert.equal((await appeler('PUT', '/comm-profile', { corps: { userId: B } })).statut, 422, 'aucun identifiant d’autrui accepté');

  // Confidentialité par défaut du profil appliquée au prochain statut.
  const st = await appeler('POST', '/statuses', { corps: { kind: 'TEXT', text: 'Par défaut' } });
  assert.equal(st.statut, 201);
  assert.equal((await prisma.commStatus.findUnique({ where: { id: st.corps.data.id } })).privacy, 'SELECTED');

  // SMS opt-in + Push agrégés (sources : /sms/consent, /me/push-devices).
  assert.equal((await appeler('POST', '/sms/consent', { corps: { noticeVersion: 'test' } })).statut, 201);
  const jeton = `fcm-test-${crypto.randomBytes(24).toString('hex')}`;
  assert.equal((await appeler('POST', '/comm/me/push-devices', { corps: { provider: 'FCM', token: jeton, installationId: `inst2-${SUFFIXE}` } })).statut, 201);
  const agrege = await appeler('GET', '/comm-profile');
  assert.equal(agrege.corps.data.sms.optedIn, true);
  assert.equal(agrege.corps.data.push.devices.length, 1);
  assert.equal(JSON.stringify(agrege.corps.data).includes(jeton), false, 'jeton Push jamais exposé');

  // Heures de silence : le SMS de notification est retenu (USER_QUIET_HOURS).
  const { envoyerSmsNotification } = await import('../../src/shared/smsNotification.js');
  const { enSilenceUtilisateur } = await import('../../src/shared/silenceUtilisateur.js');
  assert.equal(await enSilenceUtilisateur(A), true);
  assert.equal((await envoyerSmsNotification({ userId: A, texte: 'test silence' })).skipReason, 'USER_QUIET_HOURS');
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

  // Statuts : une relation bloquée ne voit pas les statuts (dans les deux sens).
  const stB = await appeler('POST', '/statuses', { en: B, corps: { kind: 'TEXT', text: 'Statut de B' } });
  assert.equal(stB.statut, 201, JSON.stringify(stB.corps));
  const vueA = await appeler('GET', '/statuses');
  assert.equal([...vueA.corps.data.recent, ...vueA.corps.data.viewed].some((g) => g.author.userId === B), false, 'statut de B invisible pour A');
  assert.equal((await appeler('POST', `/statuses/${stB.corps.data.id}/view`, { corps: {} })).statut, 404);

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
