/**
 * INTÉGRATION RÉELLE COMP-05 → COMP-01 — audit CORE-COM relayé, signé, vers
 * CORE-OBS-01, avec l'origine Bloc/version de l'appel. Aucun mock :
 *  - base de communication de test (schéma jetable) ;
 *  - paquet `@agrikonnect/core-com-links` CONSTRUIT (dist) du dépôt unifié ;
 *  - Vault Transit + KV v2, Keycloak (M2M), CORE-OBS-01 :13001 et sa base.
 *
 * Variables exigées (fournies par le banc, aucune valeur dans le dépôt) :
 *   TEST_DATABASE_URL        base de communication de test
 *   CORE_COM_LINKS_RUNTIME   réglages des liens (provision_com_01_test_services.py)
 *   OBS_ADMIN_URL            base d'OBS en administration de banc (lecture des preuves)
 * Sans elles, la suite ÉCHOUE : jamais de vert à vide.
 *
 * Ce qui est prouvé :
 *  1. une requête HTTP réelle déclarant BLOC2/V4 inscrit son origine dans l'audit local ;
 *  2. un couple incohérent (BLOC1/V3) est refusé en 400 SOURCE_INCOHERENTE ;
 *  3. le relais transmet l'acte COMMITÉ à OBS, chaîné dans la partition
 *     CORE-COM-01, origine dans event_data, aucune donnée de contenu ;
 *  4. un relais rejoué (état de relais effacé) ne crée AUCUN second acte (idempotence) ;
 *  5. un acte écrit dans une transaction ANNULÉE n'est jamais relayé.
 */
import crypto from 'node:crypto';

const { urlDeTest, SCHEMA_TEST } = await import('../../scripts/test-db/schema-isole.mjs');
const URL_TEST = urlDeTest();
for (const nom of ['CORE_COM_LINKS_RUNTIME', 'OBS_ADMIN_URL']) {
  if (!process.env[nom]) {
    console.error(`ARRÊT : ${nom} absente — banc COMP-05 → COMP-01 requis (aucun faux vert).`);
    process.exit(1);
  }
}

const A = crypto.randomUUID();
const B = crypto.randomUUID();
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
  OFFLINE_SYNC_PROVIDER: 'none',
  CORE_AUDIT_PROVIDER: 'core_obs_01',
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

const [{ schema }] = await prisma.$queryRaw`SELECT current_schema() AS schema`;
if (schema !== SCHEMA_TEST) {
  console.error(`ARRÊT : schéma courant « ${schema} », attendu ${SCHEMA_TEST}. Aucune écriture.`);
  process.exit(1);
}

// Liens réels : chargés comme au démarrage de production (src/demarrage.js).
const { chargerLiensCoreMesh } = await import('../../src/ports/coreMeshLinksPort.js');
const { liens } = await chargerLiensCoreMesh();
const { relayerAuditVersObs } = await import('../../src/shared/relaisAuditObs.js');
const { audit } = await import('../../src/shared/audit.js');

/** Lecture des preuves dans la base d'OBS (administration du banc). */
const obs = new PrismaClient({ datasourceUrl: process.env.OBS_ADMIN_URL });
const actesObs = async (idLocal) => obs.$queryRaw`
  SELECT id::text AS id, source_service_code, chain_partition, chain_sequence, integrity_hash, event_data
    FROM core_audit_event.audit_record
   WHERE source_service_code = 'CORE-COM-01' AND correlation_id = ${idLocal}::uuid`;

const { importerFiches } = await import('../../src/ports/directoryPort.js');
await importerFiches({
  organizations: [ORG_A, ORG_B].map((id, i) => ({ id, name: `Coop ${'AB'[i]} ${SUFFIXE}`, slug: `coop-obs-${'ab'[i]}-${SUFFIXE}`, countryCode: 'CD', type: 'INDIVIDUAL', publicProfile: true })),
  users: [
    { id: A, firstName: 'Ama', lastName: 'Audit', emailVerified: true, memberships: [{ organizationId: ORG_A, roles: ['FARMER'] }] },
    { id: B, firstName: 'Ben', lastName: 'Audit', emailVerified: true, memberships: [{ organizationId: ORG_B, roles: ['FARMER'] }] },
  ],
});

const { createApp } = await import('../../src/app.js');
const serveur = createServer(createApp());
await new Promise((ok) => serveur.listen(0, '127.0.0.1', ok));
const API = `http://127.0.0.1:${serveur.address().port}/api/v1`;

const appeler = async (methode, chemin, { corps, entetes = {} } = {}) => {
  const reponse = await fetch(`${API}${chemin}`, {
    method: methode,
    headers: { 'x-dev-user-id': A, ...(corps !== undefined ? { 'content-type': 'application/json' } : {}), ...entetes },
    body: corps !== undefined ? JSON.stringify(corps) : undefined,
  });
  return { statut: reponse.status, corps: await reponse.json().catch(() => null) };
};

/** Relais jusqu'à épuisement de l'attente (les autres suites ont aussi audité). */
const relayerTout = async () => {
  for (let i = 0; i < 40; i += 1) {
    const cr = await relayerAuditVersObs({ db: prisma, emetteur: liens.audit, origineParDefaut: liens.origineParDefaut, lot: 200 });
    if (cr.examines === 0 || cr.delivres === 0) return cr;
  }
  return null;
};

let idLocal = null;

test.after(async () => {
  await new Promise((ok) => serveur.close(ok));
  await obs.$disconnect();
  await prisma.$disconnect();
});

test('COMP-05 : l’origine BLOC2/V4 d’une requête réelle est inscrite dans l’audit local', async () => {
  const r = await appeler('POST', '/messaging/conversations', {
    corps: { subjectType: 'DIRECT', subjectId: `dm_obs_${SUFFIXE}`, participantOrgIds: [ORG_B] },
    entetes: { 'x-source-bloc': 'BLOC2', 'x-source-version': 'V4' },
  });
  assert.ok([200, 201].includes(r.statut), JSON.stringify(r.corps));
  const conversationId = r.corps.data.conversation?.id ?? r.corps.data.id;
  const ligne = await prisma.commAuditEvent.findFirst({ where: { action: 'conversation.create', resourceId: conversationId } });
  assert.ok(ligne, 'acte local écrit');
  assert.equal(ligne.sourceBloc, 'BLOC2');
  assert.equal(ligne.sourceVersion, 'V4');
  idLocal = ligne.id;
});

test('COMP-05 : couple Bloc/version incohérent refusé (400 SOURCE_INCOHERENTE)', async () => {
  const r = await appeler('POST', '/messaging/conversations', {
    corps: { subjectType: 'DIRECT', subjectId: `dm_obs_${SUFFIXE}_x`, participantOrgIds: [ORG_B] },
    entetes: { 'x-source-bloc': 'BLOC1', 'x-source-version': 'V3' },
  });
  assert.equal(r.statut, 400, JSON.stringify(r.corps));
  assert.equal(JSON.stringify(r.corps).includes('SOURCE_INCOHERENTE'), true);
});

test('COMP-05 → COMP-01 : acte commité relayé, signé, chaîné dans la partition CORE-COM-01', async () => {
  assert.ok(idLocal);
  const cr = await relayerTout();
  assert.ok(cr, 'relais terminé');
  const etat = await prisma.commAuditObsRelay.findUnique({ where: { auditEventId: idLocal } });
  assert.ok(etat?.deliveredAt, `acte délivré (${etat?.lastReason ?? 'aucun motif'})`);
  assert.match(etat.auditKeyId, /^vault-transit:com01-audit-integrity:v\d+$/);
  const actes = await actesObs(idLocal);
  assert.equal(actes.length, 1);
  assert.equal(actes[0].id, etat.obsAuditRecordId);
  assert.equal(actes[0].chain_partition, 'CORE-COM-01');
  assert.ok(actes[0].integrity_hash);
  const data = actes[0].event_data;
  assert.equal(data.sourceBloc, 'BLOC2');
  assert.equal(data.sourceVersion, 'V4');
  assert.equal(data.sourceDeclared, true);
  assert.equal(data.auditEventId, idLocal);
  assert.equal(data.auditSignatureAlgorithm, 'HMAC-SHA256');
  for (const interdit of ['old_value', 'oldValue', 'newValue', 'ip', 'device']) assert.equal(interdit in data, false, interdit);
});

test('COMP-05 → COMP-01 : relais rejoué = aucun second acte dans OBS (idempotence)', async () => {
  await prisma.commAuditObsRelay.delete({ where: { auditEventId: idLocal } });
  await relayerTout();
  const etat = await prisma.commAuditObsRelay.findUnique({ where: { auditEventId: idLocal } });
  assert.ok(etat?.deliveredAt);
  assert.equal((await actesObs(idLocal)).length, 1);
});

test('COMP-05 → COMP-01 : un acte d’une transaction annulée n’est jamais relayé', async () => {
  const marque = `rollback.${SUFFIXE}`;
  await assert.rejects(prisma.$transaction(async (tx) => {
    await audit({ db: tx, actorId: A, action: 'conversation.archive', resource: 'conversation', resourceId: marque });
    throw new Error('annulation volontaire');
  }), /annulation volontaire/);
  await relayerTout();
  assert.equal(await prisma.commAuditEvent.count({ where: { resourceId: marque } }), 0);
  const [{ n }] = await obs.$queryRaw`
    SELECT count(*)::int AS n FROM core_audit_event.audit_record
     WHERE source_service_code = 'CORE-COM-01' AND resource_reference = ${marque}`;
  assert.equal(n, 0);
});
