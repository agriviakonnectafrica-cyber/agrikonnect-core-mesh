/**
 * E2E IN-PROCESS — signaux temps réel en REFUS PAR DÉFAUT quand la base ne
 * peut pas être lue (mission V1-COREMESH, décision 3 du fondateur).
 *
 * Application et Socket.IO RÉELS (WebSocket), Prisma simulé en mémoire. A
 * (organisation ORG) bloque B (organisation ORG_B) ; C est un tiers
 * indépendant ; les trois partagent un groupe. On fait échouer la lecture des
 * blocages, puis celle des adhésions, et on prouve :
 *
 * BFC-1 — blocages illisibles : aucun signal (saisie, accusé) diffusé, donc
 *         0 fuite vers la personne bloquée ; `presence:query` répond
 *         UNAVAILABLE ; journal ERROR structuré sans identifiant ;
 *         comportement normal rétabli après la panne.
 * BFC-2 — adhésions illisibles : la dernière vue de l'organisation de B
 *         (bloquée) reste masquée.
 */
const UUID_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UUID_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const UUID_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ORG = 'org_bfc_a';
const ORG_B = 'org_bfc_b';
const FIL = 'conv_bfc_0000000001';
process.env.NODE_ENV = 'test';
process.env.DEV_OPEN_ACCESS = 'true';
process.env.DEV_USER_ID = UUID_A;
process.env.REALTIME_ENABLED = 'true';
process.env.JOBS_ENABLED = 'false';
process.env.SUPABASE_URL = 'http://127.0.0.1:9';
// Base injoignable par construction : un modèle non simulé ne peut JAMAIS atteindre une vraie base.
process.env.DATABASE_URL = 'postgresql://e2e:e2e@127.0.0.1:9/e2e';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'cle-service-de-test';
await import('../helpers/pinTestEnv.mjs');

import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { WebSocket } from 'ws';

const { prisma } = await import('../../src/config/prisma.js');
const { createApp } = await import('../../src/app.js');
const { attachRealtime } = await import('../../src/realtime/index.js');
const { withFakePrisma } = await import('../helpers/fakePrisma.mjs');

const SYNCHRO = new Date('2026-01-01T00:00:00Z');
const personne = (userId, champs) => ({
  userId, phone: null, phoneVerifiedAt: null, avatarUrl: null, locale: 'fr', source: 'dev', syncedAt: SYNCHRO,
  status: 'ACTIVE', emailVerified: true, ...champs,
});
const adhesion = (userId, organizationId) => ({
  userId, organizationId, roles: ['FARMER'], permissions: [], status: 'ACTIVE', joinedAt: SYNCHRO, syncedAt: SYNCHRO,
});
const organisation = (id, name) => ({ id, type: 'FARM', name, slug: id, countryCode: 'CD', publicProfile: true, active: true, source: 'dev', syncedAt: SYNCHRO });
const { restore } = await withFakePrisma(prisma, {
  commDirectoryUser: [
    personne(UUID_A, { firstName: 'Awa', lastName: 'Bloqueuse' }),
    personne(UUID_B, { firstName: 'Ben', lastName: 'Bloqué' }),
    personne(UUID_C, { firstName: 'Cleo', lastName: 'Tiers' }),
  ],
  userBlock: [{ id: '99999999-9999-4999-8999-999999999999', blockerId: UUID_A, blockedId: UUID_B, createdAt: SYNCHRO }],
  commDirectoryMembership: [adhesion(UUID_A, ORG), adhesion(UUID_B, ORG_B)],
  commDirectoryOrganization: [organisation(ORG, 'Ferme A'), organisation(ORG_B, 'Ferme B')],
  conversation: [{
    id: FIL, type: 'GROUP', title: 'BFC', status: 'OPEN',
    participantOrgIds: [ORG, ORG_B, `perso-${UUID_C}`], createdAt: SYNCHRO, updatedAt: SYNCHRO,
  }],
});

const app = createApp();
const serveur = createServer(app);
const io = attachRealtime(serveur, { intervalleFiletMs: 60_000 });
await new Promise((ok) => serveur.listen(0, '127.0.0.1', ok));
const PORT = serveur.address().port;

test.after(async () => {
  io.close();
  await new Promise((ok) => serveur.close(ok));
  restore();
});

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/** Client Socket.IO v4 minimal (WebSocket), identité de développement locale. */
const connecter = (devUserId) => new Promise((resolve, reject) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/realtime/?EIO=4&transport=websocket`);
  const evenements = [];
  const attentes = new Map();
  let ack = 0;
  const client = {
    evenements,
    emit: (...args) => ws.send(`42${JSON.stringify(args)}`),
    emitAck: (...args) => new Promise((res, rej) => {
      const id = ++ack;
      const delai = setTimeout(() => rej(new Error(`pas d'accusé pour ${args[0]}`)), 5000);
      attentes.set(id, (v) => { clearTimeout(delai); res(v); });
      ws.send(`42${id}${JSON.stringify(args)}`);
    }),
    fermer: () => ws.close(),
  };
  ws.on('message', (data) => {
    const t = data.toString();
    if (t === '2') return ws.send('3');
    if (t[0] === '0') return ws.send(`40${JSON.stringify({ devUserId })}`);
    if (t.startsWith('44')) return reject(new Error(t));
    if (t.startsWith('43')) {
      const [, id, corps] = /^43(\d+)([\s\S]*)$/.exec(t);
      attentes.get(Number(id))?.(JSON.parse(corps)[0]);
      return undefined;
    }
    if (t.startsWith('42')) {
      const e = JSON.parse(t.slice(2));
      evenements.push(e);
      if (e[0] === 'ready') resolve(client);
    }
    return undefined;
  });
  ws.on('error', reject);
});

/** Remplace temporairement une méthode du double Prisma par une panne de lecture. */
const enPanne = async (modele, methode, fn) => {
  const original = prisma[modele][methode];
  prisma[modele][methode] = async () => { throw Object.assign(new Error('panne de lecture simulée'), { code: 'P1001' }); };
  try {
    return await fn();
  } finally {
    prisma[modele][methode] = original;
  }
};

/** Capture les journaux ERROR/WARN pendant `fn`. */
const capturer = async (fn) => {
  const lignes = [];
  const [e, w] = [console.error, console.warn];
  console.error = (...a) => { lignes.push(JSON.stringify(a)); };
  console.warn = (...a) => { lignes.push(JSON.stringify(a)); };
  try { await fn(); } finally { console.error = e; console.warn = w; }
  return lignes.join('\n');
};

const signaux = (s, depuis) => s.evenements.slice(depuis).map(([e]) => e)
  .filter((e) => ['typing', 'message:delivered', 'presence:update'].includes(e));

test('BFC-1 — blocages illisibles : aucun signal diffusé, 0 fuite vers la personne bloquée, présence refusée', async (t) => {
  const sockA = await connecter(UUID_A);
  const sockB = await connecter(UUID_B);
  const sockC = await connecter(UUID_C);
  try {
    assert.ok(sockA.evenements.find(([e]) => e === 'ready')[1].conversations >= 1, 'A a rejoint le groupe');
    await pause(300);
    const avant = { a: sockA.evenements.length, b: sockB.evenements.length, c: sockC.evenements.length };
    let presence;
    const journal = await capturer(() => enPanne('userBlock', 'findMany', async () => {
      sockB.emit('typing', { conversationId: FIL, isTyping: true });
      sockB.emit('message:delivered', { conversationId: FIL, messageIds: ['00000000-0000-4000-8000-000000000000'] });
      sockA.emit('typing', { conversationId: FIL, isTyping: true });
      await pause(400);
      presence = await sockA.emitAck('presence:query', { conversationId: FIL });
    }));
    const [ra, rb, rc] = [signaux(sockA, avant.a), signaux(sockB, avant.b), signaux(sockC, avant.c)];
    t.diagnostic(`BFC-1 : A=${JSON.stringify(ra)} B=${JSON.stringify(rb)} C=${JSON.stringify(rc)} presence=${JSON.stringify(presence)}`);
    assert.deepEqual(ra, [], 'A (bloqueuse) ne reçoit aucun signal de B');
    assert.deepEqual(rb, [], 'B (bloqué) ne reçoit aucun signal de A');
    assert.deepEqual(rc, [], 'refus par défaut : le tiers non plus');
    assert.deepEqual(presence, { ok: false, error: 'UNAVAILABLE' });
    assert.ok(journal.includes('realtime.signal_retenu'), 'journal ERROR structuré présent');
    for (const interdit of [UUID_A, UUID_B, UUID_C, 'panne de lecture simulée']) assert.equal(journal.includes(interdit), false, interdit);

    // Panne levée : comportement normal (C voit B écrire, A non).
    const apres = { a: sockA.evenements.length, c: sockC.evenements.length };
    sockB.emit('typing', { conversationId: FIL, isTyping: true });
    await pause(400);
    assert.ok(signaux(sockC, apres.c).includes('typing'), 'C voit de nouveau B écrire');
    assert.equal(signaux(sockA, apres.a).includes('typing'), false, 'A ne voit toujours pas B écrire');
  } finally {
    sockA.fermer();
    sockB.fermer();
    sockC.fermer();
  }
});

test('BFC-2 — adhésions illisibles : la dernière vue de l’organisation bloquée reste masquée', async (t) => {
  const sockB = await connecter(UUID_B);
  sockB.fermer();
  await pause(300);
  const sockA = await connecter(UUID_A);
  try {
    const normale = await sockA.emitAck('presence:query', { conversationId: FIL });
    const enPanneP = await enPanne('commDirectoryMembership', 'findMany', () => sockA.emitAck('presence:query', { conversationId: FIL }));
    const pourB = (p) => p.presence?.find((x) => x.organizationId === ORG_B);
    t.diagnostic(`BFC-2 : normale=${JSON.stringify(pourB(normale))} panne=${JSON.stringify(pourB(enPanneP))}`);
    assert.equal(pourB(normale).lastSeenAt, null, 'chemin normal : dernière vue masquée');
    assert.equal(enPanneP.ok, true);
    assert.equal(pourB(enPanneP).online, false);
    assert.equal(pourB(enPanneP).lastSeenAt, null, 'panne : dernière vue jamais révélée');
  } finally {
    sockA.fermer();
  }
});
