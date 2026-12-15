/**
 * Messagerie — tolérance aux bases de production en retard de migration et aux
 * anciennes données (500 constatés en production sur
 * `GET /messaging/conversations` et `GET /messaging/conversations/:id/messages`).
 *
 * Sans base : lancé par `npm test` ; les lectures Prisma passent par le
 * double en mémoire, instrumenté pour SIMULER une base sans les migrations
 * P-02 (table `user_blocks` absente → P2021 ; colonnes `initiator_user_id` /
 * `target_user_id` absentes → P2022 dès qu'une lecture ne précise pas ses colonnes).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { prisma } from '../src/config/prisma.js';
import { withFakePrisma } from './helpers/fakePrisma.mjs';
import { listConversations, listMessages, COLONNES_CONVERSATION } from '../src/modules/messaging/messaging.service.js';
import { lectureBlocages, toutesRelationsBloquees, utilisateursBloquesPar } from '../src/shared/userBlocks.js';

const ORG_A = 'org-a';
const ORG_B = 'org-b';
const USER_A = '00000000-0000-4000-8000-00000000000a';
const req = { user: { id: USER_A }, tenant: { organizationId: ORG_A } };

const erreurPrisma = (code, message) => Object.assign(new Error(message), { code });
const COLONNES_P02 = ['initiatorUserId', 'targetUserId'];

/** Base « en retard » : pas de user_blocks, pas de colonnes P-02 sur conversations. */
const simulerBaseSansP02 = (fake) => {
  const tableAbsente = async () => { throw erreurPrisma('P2021', 'The table `public.user_blocks` does not exist'); };
  for (const m of ['findMany', 'findFirst', 'findUnique', 'count']) fake.userBlock[m] = tableAbsente;
  for (const m of ['findMany', 'findUnique', 'findFirst']) {
    const original = fake.conversation[m].bind(fake.conversation);
    fake.conversation[m] = async (args = {}) => {
      const lues = args.select ? Object.keys(args.select) : null;
      if (!lues || COLONNES_P02.some((c) => lues.includes(c))) {
        throw erreurPrisma('P2022', 'The column `conversations.initiator_user_id` does not exist');
      }
      return original(args);
    };
  }
};

const donnees = () => ({
  conversation: [
    { id: 'c1', subjectType: 'DIRECT', subjectId: 'x', participantOrgIds: [ORG_A, ORG_B], status: 'OPEN', createdAt: new Date('2026-12-01'), updatedAt: new Date('2026-12-02') },
    // Ancienne conversation : sujet NULL.
    { id: 'c2', subjectType: null, subjectId: null, participantOrgIds: [ORG_A], status: 'OPEN', createdAt: new Date('2026-11-01'), updatedAt: new Date('2026-11-02') },
  ],
  message: [
    { id: 'm1', conversationId: 'c1', senderId: 'u-b', senderOrgId: ORG_B, body: 'Bonjour', attachments: null, readBy: null, createdAt: new Date('2026-12-02T10:00:00Z') },
    { id: 'm2', conversationId: 'c1', senderId: USER_A, senderOrgId: ORG_A, body: 'Salut', attachments: [], readBy: [USER_A], createdAt: new Date('2026-12-02T11:00:00Z') },
  ],
  userBlock: [],
});

test('lectures de blocages : table absente (P2021) → aucun blocage ; autre erreur → remonte', async () => {
  assert.deepEqual(await lectureBlocages(async () => { throw erreurPrisma('P2021', 'absente'); }, []), []);
  await assert.rejects(lectureBlocages(async () => { throw erreurPrisma('P1001', 'base injoignable'); }, []), /injoignable/);
  const db = { userBlock: { findMany: async () => { throw erreurPrisma('P2021', 'absente'); } } };
  assert.deepEqual(await utilisateursBloquesPar(USER_A, db), []);
  assert.deepEqual(await toutesRelationsBloquees(USER_A, db), []);
});

test('liste et fil ne lisent que les colonnes du socle (jamais les colonnes P-02)', () => {
  for (const c of COLONNES_P02) assert.equal(COLONNES_CONVERSATION[c], undefined, c);
  assert.deepEqual(Object.keys(COLONNES_CONVERSATION).sort(), ['createdAt', 'id', 'participantOrgIds', 'status', 'subjectId', 'subjectType', 'updatedAt']);
});

test('GET /messaging/conversations : 200 sur une base sans migrations P-02 et avec anciennes données', async () => {
  const { fake, restore } = await withFakePrisma(prisma, donnees());
  simulerBaseSansP02(fake);
  try {
    const res = await listConversations({ page: 1, limit: 80 }, req);
    assert.equal(res.total, 2);
    const c1 = res.items.find((c) => c.id === 'c1');
    // (Le double ne trie pas les relations imbriquées : seul le format est vérifié ici.)
    assert.ok(['m1', 'm2'].includes(c1.lastMessage.id));
    assert.ok(Array.isArray(c1.lastMessage.readBy), 'readBy NULL en base → tableau');
    assert.ok(Array.isArray(c1.lastMessage.attachments), 'attachments NULL en base → tableau');
    const c2 = res.items.find((c) => c.id === 'c2');
    assert.equal(c2.lastMessage, null);
    assert.equal(typeof c2.title, 'string');
  } finally {
    restore();
  }
});

test('GET /messaging/conversations/:id/messages : 200, tableaux NULL normalisés', async () => {
  const { fake, restore } = await withFakePrisma(prisma, donnees());
  simulerBaseSansP02(fake);
  try {
    const res = await listMessages('c1', { limit: 100 }, req);
    assert.equal(res.conversation.id, 'c1');
    assert.deepEqual(res.conversation.participants, [ORG_A, ORG_B]);
    assert.deepEqual(res.items.map((m) => m.id), ['m1', 'm2']);
    const ancien = res.items[0];
    assert.deepEqual(ancien.attachments, []);
    assert.deepEqual(ancien.attachmentUrls, []);
    assert.ok(ancien.readBy.includes(USER_A), 'accusé de lecture reflété');
    await assert.rejects(listMessages('inconnue', { limit: 10 }, req), /introuvable/i);
  } finally {
    restore();
  }
});

test('client Prisma périmé (sans le délégué userBlock) : lectures de blocages → aucun, jamais de TypeError', async () => {
  const clientPerime = { conversation: {}, message: {} }; // pas de `userBlock` : client généré avant P-02
  assert.deepEqual(await utilisateursBloquesPar(USER_A, clientPerime), []);
  assert.deepEqual(await toutesRelationsBloquees(USER_A, clientPerime), []);
});

test('client Prisma périmé : détecté au démarrage par comparaison avec le schéma', async () => {
  const { modelesAbsentsDuClient, modelesDuSchema } = await import('../src/config/prismaClientCheck.js');
  const schema = readFileSync(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');
  assert.ok(modelesDuSchema(schema).includes('UserBlock'));
  const { Prisma } = await import('@prisma/client');
  assert.deepEqual(modelesAbsentsDuClient(schema, Prisma.ModelName), [], 'client local à jour');
  const ancien = Object.fromEntries(Object.entries(Prisma.ModelName).filter(([, v]) => v !== 'UserBlock'));
  assert.deepEqual(modelesAbsentsDuClient(schema, ancien), ['UserBlock']);
});

test('package.json : client Prisma régénéré à chaque installation', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.scripts.postinstall, 'prisma generate');
  // `npm ci --omit=dev` (Render) doit disposer de la CLI pour le postinstall.
  assert.ok(pkg.dependencies.prisma, 'prisma dans dependencies');
  assert.equal(pkg.devDependencies?.prisma, undefined);
  assert.equal(pkg.dependencies.prisma, pkg.dependencies['@prisma/client'], 'CLI et client à la même version');
});
