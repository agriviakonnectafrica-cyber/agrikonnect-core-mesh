/**
 * INTÉGRATION RÉELLE COMP-05 — CORE-COM ↔ mécanisme hors-ligne `core_offline_sync`.
 *
 * Deux bases PostgreSQL RÉELLES du banc :
 *  - le schéma jetable `comm_offline_test` (messages, propriété de CORE-COM) ;
 *  - AGRIKONNECT_DB_02, schéma `core_offline_sync` (journal du mécanisme), joint
 *    avec le rôle `core_offline_sync_runtime` (EXECUTE seul) — comme en exécution.
 *
 * Variables exigées (le banc les fournit, aucune valeur dans le dépôt) :
 *   TEST_DATABASE_URL           base de communication de test
 *   OFFLINE_SYNC_TEST_URL       DB_02 avec le rôle runtime du mécanisme
 *   OFFLINE_SYNC_ADMIN_URL      DB_02 en administration de banc (lecture des preuves)
 * Sans elles, la suite ÉCHOUE : elle ne se déclare jamais verte à vide.
 *
 * Ce qui est prouvé :
 *  1. un envoi hors-ligne (localTempId UUID) ouvre puis clôt un reçu APPLIED ;
 *  2. un rejeu renvoie le message d'origine, sans doublon ni second reçu ;
 *  3. le même identifiant pour un AUTRE contenu est refusé (409 neutre) ;
 *  4. un refus métier définitif (conversation archivée) clôt le reçu REJECTED,
 *     et son rejeu reçoit le même refus sans rien réappliquer ;
 *  5. aucun contenu de message n'entre dans DB_02 (empreinte seule) ;
 *  6. un identifiant non UUID (ancien client) reste accepté, sans reçu.
 * (L'espace personnel → identifiant du membre est prouvé en test unitaire.)
 */
import crypto from 'node:crypto';

const { urlDeTest, SCHEMA_TEST } = await import('../../scripts/test-db/schema-isole.mjs');
const URL_TEST = urlDeTest();
for (const nom of ['OFFLINE_SYNC_TEST_URL', 'OFFLINE_SYNC_ADMIN_URL']) {
  if (!process.env[nom]) {
    console.error(`ARRÊT : ${nom} absente — banc core_offline_sync requis (aucun faux vert).`);
    process.exit(1);
  }
}

const A = crypto.randomUUID();
const B = crypto.randomUUID();
// Organisations au format UUID, comme celles de V1 en production.
const ORG_A = crypto.randomUUID();
const ORG_B = crypto.randomUUID();
const SUFFIXE = Date.now().toString(36);

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: URL_TEST,
  DIRECT_URL: URL_TEST,
  IDENTITY_PROVIDER: 'local_dev',
  SUPABASE_URL: 'http://127.0.0.1:9',
  EVENT_PUBLISHER: 'outbox',
  OFFLINE_SYNC_PROVIDER: 'core_offline_sync',
  OFFLINE_SYNC_DATABASE_URL: process.env.OFFLINE_SYNC_TEST_URL,
  DEV_OPEN_ACCESS: 'true',
  DEV_OPEN_ACCESS_SCOPE: 'loopback',
  DEV_USER_ID: A,
  JOBS_ENABLED: 'false',
  REALTIME_ENABLED: 'false',
  RATE_LIMIT_STORE: 'memory',
  PUSH_ENABLED: 'false',
  EMAIL_PROVIDER: 'console',
  CALLS_ENABLED: 'false',
});

const test = (await import('node:test')).default;
const assert = (await import('node:assert/strict')).default;
const { createServer } = await import('node:http');
const { PrismaClient } = await import('@prisma/client');
const { prisma } = await import('../../src/config/prisma.js');

/* Garde-fou : on écrit dans le schéma de test, sinon rien. */
const [{ schema }] = await prisma.$queryRaw`SELECT current_schema() AS schema`;
if (schema !== SCHEMA_TEST) {
  console.error(`ARRÊT : schéma courant « ${schema} », attendu ${SCHEMA_TEST}. Aucune écriture.`);
  process.exit(1);
}

/** Lecture des preuves dans DB_02 (administration du banc, jamais le runtime). */
const preuves = new PrismaClient({ datasourceUrl: process.env.OFFLINE_SYNC_ADMIN_URL });
const recu = async (id) => (await preuves.$queryRaw`
  SELECT client_op_id::text AS id, organization_id::text AS org, user_id::text AS usr, status, reason, entity
    FROM core_offline_sync.sync_operation_receipt WHERE client_op_id = ${id}::uuid`)[0] ?? null;

const { importerFiches } = await import('../../src/ports/directoryPort.js');
await importerFiches({
  organizations: [ORG_A, ORG_B].map((id, i) => ({ id, name: `Coop ${'AB'[i]} ${SUFFIXE}`, slug: `coop-${'ab'[i]}-${SUFFIXE}`, countryCode: 'CD', type: 'INDIVIDUAL', publicProfile: true })),
  users: [
    { id: A, firstName: 'Ama', lastName: 'Sync', emailVerified: true, memberships: [{ organizationId: ORG_A, roles: ['FARMER'] }] },
    { id: B, firstName: 'Ben', lastName: 'Sync', emailVerified: true, memberships: [{ organizationId: ORG_B, roles: ['FARMER'] }] },
  ],
});

const { createApp } = await import('../../src/app.js');
const serveur = createServer(createApp());
await new Promise((ok) => serveur.listen(0, '127.0.0.1', ok));
const API = `http://127.0.0.1:${serveur.address().port}/api/v1`;

const appeler = async (methode, chemin, { corps, en = A, entetes = {} } = {}) => {
  const reponse = await fetch(`${API}${chemin}`, {
    method: methode,
    headers: { 'x-dev-user-id': en, 'x-device-id': 'tel-test-1', ...(corps !== undefined ? { 'content-type': 'application/json' } : {}), ...entetes },
    body: corps !== undefined ? JSON.stringify(corps) : undefined,
  });
  return { statut: reponse.status, corps: await reponse.json().catch(() => null) };
};

const ouvrir = async (subjectId) => {
  const r = await appeler('POST', '/messaging/conversations', { corps: { subjectType: 'DIRECT', subjectId, participantOrgIds: [ORG_B] } });
  assert.ok([200, 201].includes(r.statut), JSON.stringify(r.corps));
  return r.corps.data.conversation?.id ?? r.corps.data.id;
};

test.after(async () => {
  await new Promise((ok) => serveur.close(ok));
  // Nettoyage de CE passage côté communication. Le journal DB_02 est en ajout
  // seul par construction : ses reçus de test restent, sous des UUID jetables.
  const conv = (await prisma.conversation.findMany({ where: { participantOrgIds: { hasSome: [ORG_A, ORG_B] } }, select: { id: true } })).map((c) => c.id);
  for (const etape of [
    () => prisma.message.deleteMany({ where: { conversationId: { in: conv } } }),
    () => prisma.conversation.deleteMany({ where: { id: { in: conv } } }),
    () => prisma.commOutboxEvent.deleteMany({ where: { OR: [{ actorId: { in: [A, B] } }, { organizationId: { in: [ORG_A, ORG_B] } }] } }),
    () => prisma.notification.deleteMany({ where: { userId: { in: [A, B] } } }),
    () => prisma.idempotencyKey.deleteMany({ where: { userId: { in: [A, B] } } }),
    () => prisma.commAuditEvent.deleteMany({ where: { actorId: { in: [A, B] } } }),
    () => prisma.commDirectoryMembership.deleteMany({ where: { userId: { in: [A, B] } } }),
    () => prisma.commDirectoryUser.deleteMany({ where: { userId: { in: [A, B] } } }),
    () => prisma.commDirectoryOrganization.deleteMany({ where: { id: { in: [ORG_A, ORG_B] } } }),
  ]) {
    try { await etape(); } catch (erreur) { console.warn('nettoyage :', erreur.message.split('\n')[0]); }
  }
  await preuves.$disconnect();
  await prisma.$disconnect();
});

test('COMP-05 : envoi hors-ligne → reçu APPLIED ; rejeu → message d’origine, un seul reçu', async () => {
  const conversationId = await ouvrir(`dm_${SUFFIXE}_1`);
  const localTempId = crypto.randomUUID();
  const envoi = () => appeler('POST', `/messaging/conversations/${conversationId}/messages`, { corps: { body: 'Récolte prête (hors ligne)', localTempId } });

  const premier = await envoi();
  assert.equal(premier.statut, 201, JSON.stringify(premier.corps));
  assert.equal(premier.corps.data.id, localTempId, 'identifiant du message = clientOpId');

  const r = await recu(localTempId);
  assert.equal(r.status, 'APPLIED');
  assert.equal(r.org, ORG_A, 'locataire = espace VÉRIFIÉ de l’expéditeur');
  assert.equal(r.usr, A);
  assert.equal(r.entity, 'comm.message');

  const second = await envoi();
  assert.ok([200, 201].includes(second.statut), JSON.stringify(second.corps));
  assert.equal(second.corps.data.id, localTempId);
  assert.equal((await prisma.message.findMany({ where: { id: localTempId } })).length, 1, 'aucun doublon');
  const [{ n }] = await preuves.$queryRaw`SELECT count(*)::int AS n FROM core_offline_sync.sync_operation_receipt WHERE client_op_id = ${localTempId}::uuid`;
  assert.equal(n, 1, 'un seul reçu pour un identifiant');
});

test('COMP-05 : même identifiant pour un autre contenu → 409 neutre, rien n’est écrit', async () => {
  const conversationId = await ouvrir(`dm_${SUFFIXE}_2`);
  const localTempId = crypto.randomUUID();
  const url = `/messaging/conversations/${conversationId}/messages`;
  assert.equal((await appeler('POST', url, { corps: { body: 'Version 1', localTempId } })).statut, 201);
  const detourne = await appeler('POST', url, { corps: { body: 'Version 2 différente', localTempId } });
  assert.equal(detourne.statut, 409, JSON.stringify(detourne.corps));
  const lignes = await prisma.message.findMany({ where: { id: localTempId } });
  assert.equal(lignes.length, 1);
  assert.equal(lignes[0].body, 'Version 1', 'le message d’origine n’est jamais écrasé');
});

test('COMP-05 : refus métier définitif → reçu REJECTED ; rejeu → même refus sans réapplication', async () => {
  const conversationId = await ouvrir(`dm_${SUFFIXE}_3`);
  assert.equal((await appeler('POST', `/messaging/conversations/${conversationId}/archive`)).statut, 200);
  const localTempId = crypto.randomUUID();
  const envoi = () => appeler('POST', `/messaging/conversations/${conversationId}/messages`, { corps: { body: 'Trop tard', localTempId } });

  const premier = await envoi();
  assert.equal(premier.statut, 409, JSON.stringify(premier.corps));
  const r = await recu(localTempId);
  assert.equal(r.status, 'REJECTED');
  assert.equal(r.reason, 'CONFLICT_STATE');

  const rejeu = await envoi();
  assert.equal(rejeu.statut, 409);
  assert.equal(await prisma.message.count({ where: { id: localTempId } }), 0);
});

test('COMP-05 : aucun contenu de message dans DB_02 (empreinte SHA-256 seule)', async () => {
  const fuite = await preuves.$queryRaw`
    SELECT count(*)::int AS n FROM core_offline_sync.sync_operation_receipt r
     WHERE r.user_id = ${A}::uuid AND (row_to_json(r)::text LIKE '%Récolte%' OR row_to_json(r)::text LIKE '%Version%')`;
  assert.equal(fuite[0].n, 0);
  const formes = await preuves.$queryRaw`
    SELECT bool_and(payload_sha256 ~ '^[0-9a-f]{64}$') AS ok FROM core_offline_sync.sync_operation_receipt WHERE user_id = ${A}::uuid`;
  assert.equal(formes[0].ok, true);
});

test('COMP-05 : un identifiant non UUID reste accepté (idempotence métier), sans reçu', async () => {
  const conversationId = await ouvrir(`dm_${SUFFIXE}_4`);
  const localTempId = `loc_${crypto.randomUUID().replaceAll('-', '')}`.slice(0, 36);
  const r = await appeler('POST', `/messaging/conversations/${conversationId}/messages`, { corps: { body: 'Ancien client', localTempId } });
  assert.equal(r.statut, 201, JSON.stringify(r.corps));
  const [{ n }] = await preuves.$queryRaw`SELECT count(*)::int AS n FROM core_offline_sync.sync_operation_receipt WHERE entity_id = ${localTempId}`;
  assert.equal(n, 0);
});
