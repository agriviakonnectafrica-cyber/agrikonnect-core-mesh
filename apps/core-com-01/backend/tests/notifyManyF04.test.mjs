/**
 * F-04 — notifications multiples par lots (unitaire).
 *
 * `notifyMany` ne doit pas appeler `notify` en série (1 lecture de langue +
 * 1 lecture de préférence + 1 insertion par canal ET par destinataire). Ce test
 * vérifie le résultat fonctionnel (préférences, langue du destinataire lue dans
 * l'ANNUAIRE de communication — jamais dans le profil V1 —, lignes créées) et
 * que le nombre de requêtes ne dépend pas du nombre de destinataires.
 */
import './helpers/pinTestEnv.mjs';

import test from 'node:test';
import assert from 'node:assert/strict';

import { prisma } from '../src/config/prisma.js';
import { notifyMany, TAILLE_LOT_NOTIFICATIONS } from '../src/shared/events.js';
import { MESSAGES_EN } from '../src/shared/i18n/messages.en.js';
import { withFakePrisma } from './helpers/fakePrisma.mjs';

// Un message simple du catalogue : traduit en anglais pour un profil `en`.
const [TITRE_FR, TITRE_EN] = MESSAGES_EN.find(([fr, , p]) => !p?.length && fr.length < 60);

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Compte les appels Prisma par « modèle.méthode ». */
const compter = () => {
  const appels = {};
  for (const modele of ['notification', 'notificationPreference', 'commDirectoryUser']) {
    for (const [nom, fn] of Object.entries(prisma[modele])) {
      if (typeof fn !== 'function') continue;
      prisma[modele][nom] = (...args) => {
        appels[`${modele}.${nom}`] = (appels[`${modele}.${nom}`] ?? 0) + 1;
        return fn(...args);
      };
    }
  }
  return appels;
};

const monter = (initial = {}) => withFakePrisma(prisma, { notification: [], notificationPreference: [], commDirectoryUser: [], ...initial });

test('F-04 — préférences respectées, langue du destinataire, une ligne par destinataire', async () => {
  const { fake, restore } = await monter({
    commDirectoryUser: [{ userId: uuid(1), locale: 'fr' }, { userId: uuid(2), locale: 'en' }, { userId: uuid(3), locale: 'fr' }],
    notificationPreference: [{ id: 'p1', userId: uuid(3), type: 'test.f04', channel: 'IN_APP', enabled: false }],
  });
  try {
    const creees = await notifyMany([uuid(1), uuid(2), uuid(3)], { type: 'test.f04', title: TITRE_FR, channels: ['IN_APP'] });

    assert.equal(creees.length, 2, 'le destinataire 3 a désactivé IN_APP pour ce type');
    assert.deepEqual(creees.map((n) => n.userId), [uuid(1), uuid(2)], 'ordre des destinataires conservé');
    const parUser = Object.fromEntries(fake._store.notification.map((n) => [n.userId, n]));
    assert.equal(parUser[uuid(1)].title, TITRE_FR);
    assert.equal(parUser[uuid(2)].title, TITRE_EN, 'traduit dans la langue du destinataire');
    assert.equal(parUser[uuid(3)], undefined);
    assert.ok(fake._store.notification.every((n) => /^ntf_[0-9a-z]+_[0-9a-f]{16}$/.test(n.id)));
  } finally {
    restore();
  }
});

test('F-04 — dedupeKey par destinataire et par canal, comme `notify`', async () => {
  const { fake, restore } = await monter({ commDirectoryUser: [{ userId: uuid(1) }, { userId: uuid(2) }] });
  try {
    await notifyMany([uuid(1), uuid(2)], { type: 'test.f04', title: 'Annonce', channels: ['IN_APP', 'EMAIL'], dedupeKey: 'annonce:1' });
    const cles = fake._store.notification.map((n) => n.dedupeKey).sort();
    assert.deepEqual(cles, [
      `annonce:1:${uuid(1)}:EMAIL`, `annonce:1:${uuid(1)}:IN_APP`,
      `annonce:1:${uuid(2)}:EMAIL`, `annonce:1:${uuid(2)}:IN_APP`,
    ]);
  } finally {
    restore();
  }
});

test('F-04 — nombre de requêtes constant : 10, 100 ou 1 000 destinataires', async () => {
  for (const n of [10, 100, 1000]) {
    const { restore } = await monter();
    try {
      const appels = compter();
      const ids = Array.from({ length: n }, (_, i) => uuid(i + 1));
      const creees = await notifyMany(ids, { type: 'test.f04', title: 'Annonce', channels: ['IN_APP'] });

      assert.equal(creees.length, n);
      const lots = Math.ceil(n / TAILLE_LOT_NOTIFICATIONS);
      assert.equal(appels['commDirectoryUser.findMany'], 1, `${n} : langues lues en une requête`);
      assert.equal(appels['commDirectoryUser.findUnique'] ?? 0, 0, `${n} : plus de lecture par destinataire`);
      assert.equal(appels['notificationPreference.findMany'], 1, `${n} : préférences lues en une requête`);
      assert.equal(appels['notificationPreference.findUnique'] ?? 0, 0);
      assert.equal(appels['notification.createMany'], lots, `${n} : insertion par lots de ${TAILLE_LOT_NOTIFICATIONS}`);
      assert.equal(appels['notification.create'] ?? 0, 0, `${n} : plus d’insertion unitaire`);
    } finally {
      restore();
    }
  }
});

test('F-04 — un seul destinataire : chemin `notify` historique inchangé', async () => {
  const { fake, restore } = await monter({ commDirectoryUser: [{ userId: uuid(1), locale: 'en' }] });
  try {
    const appels = compter();
    const creees = await notifyMany([null, uuid(1), undefined], { type: 'test.f04', title: TITRE_FR, channels: ['IN_APP'] });
    assert.equal(creees.length, 1);
    assert.equal(fake._store.notification[0].title, TITRE_EN);
    assert.equal(appels['notification.create'], 1);
    assert.equal(appels['notification.createMany'] ?? 0, 0);
  } finally {
    restore();
  }
});

test('F-04 — liste vide : aucune requête, aucun résultat', async () => {
  const { restore } = await monter();
  try {
    const appels = compter();
    assert.deepEqual(await notifyMany([], { type: 'test.f04', title: 'x' }), []);
    assert.deepEqual(appels, {});
  } finally {
    restore();
  }
});

test('F-04 — lot en échec : repli unitaire, aucune notification perdue', async () => {
  const { fake, restore } = await monter();
  try {
    prisma.notification.createMany = async () => { throw new Error('panne simulée du lot'); };
    const creees = await notifyMany([uuid(1), uuid(2), uuid(3)], { type: 'test.f04', title: 'Annonce', channels: ['IN_APP'] });
    assert.equal(creees.length, 3);
    assert.equal(fake._store.notification.length, 3);
  } finally {
    restore();
  }
});
