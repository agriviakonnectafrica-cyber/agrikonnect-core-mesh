/**
 * Annuaire de communication (`comm_directory_*`) — projection PROPRE qui
 * remplace toute lecture SQL des tables V1 (`profiles`, `memberships`,
 * `organizations`).
 *
 * Invariants vérifiés (sans base, double en mémoire) :
 *  - un IdentityContext est projeté (personne, organisations, adhésions) ;
 *    les adhésions absentes du contexte suivant passent INACTIVE ;
 *  - une valeur absente n'efface jamais une valeur projetée (nom
 *    d'organisation, visibilité publique décidée par V1) ;
 *  - la synchronisation est limitée (même empreinte ⇒ aucune écriture) et
 *    NON bloquante (une panne ne lève pas) ;
 *  - les lectures ne rendent que des comptes ACTIFS, des adhésions ACTIVES et
 *    des organisations actives (destinataires, invitables, modérateurs, SMS) ;
 *  - l'import de fiches (`/integration/directory`) est idempotent.
 */
import './helpers/pinTestEnv.mjs';

import test from 'node:test';
import assert from 'node:assert/strict';

import { prisma } from '../src/config/prisma.js';
import {
  adhesionsActives,
  coordonneesSms,
  etatsUtilisateurs,
  importerFiches,
  langues,
  lireIdentite,
  membresActifs,
  moderateurs,
  noms,
  oublierSynchronisations,
  organisationsListables,
  synchroniserContexte,
  utilisateurConnu,
} from '../src/ports/directoryPort.js';
import { withFakePrisma } from './helpers/fakePrisma.mjs';

const A = '00000000-0000-4000-8000-0000000000a1';
const B = '00000000-0000-4000-8000-0000000000b2';
const C = '00000000-0000-4000-8000-0000000000c3';
const ORG_1 = 'org-1';
const ORG_2 = 'org-2';

const contexte = (surcharge = {}) => ({
  id: A,
  firstName: 'Awa',
  lastName: 'Diallo',
  phone: '+243810000001',
  phoneVerifiedAt: new Date('2026-01-01T00:00:00Z'),
  emailVerifiedAt: new Date('2026-01-01T00:00:00Z'),
  locale: 'en',
  status: 'ACTIVE',
  memberships: [
    { organizationId: ORG_1, roles: ['FARMER'], permissions: ['messages.read'], organization: { id: ORG_1, name: 'Coop 1', type: 'COOPERATIVE', countryCode: 'CD', publicProfile: true } },
    { organizationId: ORG_2, roles: ['MODERATOR'], organization: { id: ORG_2, name: 'Org 2', countryCode: 'CD' } },
  ],
  ...surcharge,
});

const monter = (initial = {}) => {
  oublierSynchronisations();
  return withFakePrisma(prisma, initial);
};

test('Annuaire : un IdentityContext est projeté (personne, organisations, adhésions)', async () => {
  const { fake, restore } = await monter();
  try {
    assert.equal(await synchroniserContexte(contexte()), true);
    const [personne] = fake._store.commDirectoryUser;
    assert.equal(personne.userId, A);
    assert.equal(personne.locale, 'en');
    assert.equal(personne.emailVerified, true);
    assert.equal(personne.source, 'identity_context');
    assert.deepEqual(fake._store.commDirectoryOrganization.map((o) => [o.id, o.name, o.publicProfile]).sort(), [[ORG_1, 'Coop 1', true], [ORG_2, 'Org 2', false]]);
    assert.deepEqual(fake._store.commDirectoryMembership.map((m) => [m.organizationId, m.status, m.permissions]).sort(), [
      [ORG_1, 'ACTIVE', ['messages.read']],
      [ORG_2, 'ACTIVE', []],
    ]);

    // Relecture : même forme que les adaptateurs d'identité.
    const relu = await lireIdentite(A);
    assert.equal(relu.id, A);
    assert.ok(relu.phoneVerifiedAt);
    assert.deepEqual(relu.memberships.map((m) => m.organization.id).sort(), [ORG_1, ORG_2]);
  } finally {
    restore();
  }
});

test('Annuaire : adhésion absente du contexte suivant ⇒ INACTIVE ; une valeur absente n’efface rien', async () => {
  const { fake, restore } = await monter();
  try {
    await synchroniserContexte(contexte());
    // Contexte suivant : plus d'ORG_2 ; ORG_1 sans nom ni publicProfile.
    await synchroniserContexte(contexte({
      memberships: [{ organizationId: ORG_1, roles: ['FARMER'], organization: { id: ORG_1 } }],
    }), { forcer: true });
    const parOrg = Object.fromEntries(fake._store.commDirectoryMembership.map((m) => [m.organizationId, m.status]));
    assert.deepEqual(parOrg, { [ORG_1]: 'ACTIVE', [ORG_2]: 'INACTIVE' });
    const org1 = fake._store.commDirectoryOrganization.find((o) => o.id === ORG_1);
    assert.equal(org1.name, 'Coop 1', 'nom conservé');
    assert.equal(org1.publicProfile, true, 'visibilité décidée par V1 conservée');
    assert.deepEqual((await lireIdentite(A)).memberships.map((m) => m.organizationId), [ORG_1], 'seules les adhésions ACTIVES sont relues');
  } finally {
    restore();
  }
});

test('Annuaire : synchronisation limitée (même empreinte) et NON bloquante', async () => {
  const { fake, restore } = await monter();
  try {
    let ecritures = 0;
    const delegue = prisma.commDirectoryUser;
    const upsert = delegue.upsert.bind(delegue);
    prisma.commDirectoryUser.upsert = (args) => { ecritures += 1; return upsert(args); };
    assert.equal(await synchroniserContexte(contexte()), true);
    assert.equal(await synchroniserContexte(contexte()), false, 'même contexte dans l’intervalle : aucune écriture');
    assert.equal(await synchroniserContexte(contexte({ locale: 'fr' })), true, 'contexte modifié : projeté');
    assert.equal(ecritures, 2);
    assert.equal(fake._store.commDirectoryUser[0].locale, 'fr');

    prisma.commDirectoryUser.upsert = async () => { throw new Error('base indisponible'); };
    assert.equal(await synchroniserContexte(contexte({ id: B })), false, 'panne : aucune exception');
    assert.equal(await synchroniserContexte(null), false);
  } finally {
    restore();
  }
});

test('Annuaire : lectures limitées aux comptes ACTIFS, adhésions ACTIVES, organisations actives', async () => {
  const maintenant = new Date();
  const personne = (userId, status = 'ACTIVE', extra = {}) => ({ userId, firstName: userId.slice(-2), lastName: 'X', locale: 'fr', status, source: 'integration', syncedAt: maintenant, ...extra });
  const adhesion = (userId, organizationId, extra = {}) => ({ userId, organizationId, roles: ['FARMER'], permissions: [], status: 'ACTIVE', joinedAt: maintenant, syncedAt: maintenant, ...extra });
  const { restore } = await monter({
    commDirectoryUser: [
      personne(A, 'ACTIVE', { phone: '+243810000001', phoneVerifiedAt: maintenant, locale: 'en' }),
      personne(B, 'SUSPENDED'),
      personne(C, 'ACTIVE'),
    ],
    commDirectoryOrganization: [
      { id: ORG_1, name: 'Coop 1', countryCode: 'CD', publicProfile: true, active: true, source: 'integration', syncedAt: maintenant },
      { id: ORG_2, name: 'Org 2', countryCode: 'CD', publicProfile: false, active: false, source: 'integration', syncedAt: maintenant },
      { id: 'org-3', name: 'Org 3', countryCode: 'SN', publicProfile: true, active: true, source: 'integration', syncedAt: maintenant },
    ],
    commDirectoryMembership: [
      adhesion(A, ORG_1, { roles: ['MODERATOR'] }),
      adhesion(B, ORG_1),
      adhesion(C, ORG_1, { status: 'INACTIVE' }),
      adhesion(C, ORG_2),
    ],
  });
  try {
    const membres = await membresActifs([ORG_1, ORG_2]);
    assert.deepEqual(membres.map((m) => m.userId), [A], 'suspendu, adhésion inactive et organisation inactive exclus');
    assert.equal(membres[0].organizationName, 'Coop 1');
    assert.deepEqual(await membresActifs([ORG_1], { exclure: [A] }), []);
    assert.deepEqual(await membresActifs([]), []);

    assert.deepEqual((await adhesionsActives(A, [ORG_1, ORG_2])).map((m) => m.organizationId), [ORG_1]);
    assert.deepEqual(await adhesionsActives(B, [ORG_1]), [], 'compte suspendu');

    assert.deepEqual(await moderateurs(), [A]);
    assert.equal(await utilisateurConnu(A), true);
    assert.equal(await utilisateurConnu('00000000-0000-4000-8000-000000000999'), false);

    assert.equal((await langues([A, C])).get(A), 'en');
    assert.equal((await noms([A])).get(A).firstName, 'a1');

    const sms = await coordonneesSms(A);
    assert.equal(sms.phone, '+243810000001');
    assert.equal(sms.organizationId, ORG_1);
    assert.equal((await coordonneesSms(C)).organizationId, null, 'aucune adhésion active ⇒ pas d’organisation');
    assert.equal(await coordonneesSms('00000000-0000-4000-8000-000000000999'), null);

    const etats = await etatsUtilisateurs([A, B]);
    assert.deepEqual(etats.map((e) => [e.id, e.status]).sort(), [[A, 'ACTIVE'], [B, 'SUSPENDED']]);

    assert.deepEqual((await organisationsListables({ pays: 'CD' })).map((o) => o.id), [ORG_1], 'profil public actif du même pays');
    assert.deepEqual((await organisationsListables({ pays: 'CD', exclure: ORG_1 })).map((o) => o.id), []);
    assert.deepEqual((await organisationsListables({ toutes: true })).map((o) => o.id).sort(), [ORG_1, 'org-3'], 'modération : toutes les actives');
  } finally {
    restore();
  }
});

test('Annuaire : import de fiches (V1 → /integration/directory) idempotent', async () => {
  const { fake, restore } = await monter();
  try {
    const fiches = {
      organizations: [{ id: ORG_1, name: 'Coop 1', countryCode: 'CD', publicProfile: true }],
      users: [{ id: A, firstName: 'Awa', lastName: 'D', locale: 'fr', memberships: [{ organizationId: ORG_1, roles: ['FARMER'] }] }],
    };
    assert.deepEqual(await importerFiches(fiches), { organizations: 1, users: 1 });
    await importerFiches(fiches);
    assert.equal(fake._store.commDirectoryUser.length, 1);
    assert.equal(fake._store.commDirectoryOrganization.length, 1);
    assert.equal(fake._store.commDirectoryMembership.length, 1);
    assert.equal(fake._store.commDirectoryUser[0].source, 'integration');

    // Une fiche de personne seule ne renomme ni ne masque l'organisation.
    await importerFiches({ users: [{ id: A, firstName: 'Awa', memberships: [{ organizationId: ORG_1, roles: ['FARMER'] }] }] });
    const org = fake._store.commDirectoryOrganization[0];
    assert.equal(org.name, 'Coop 1');
    assert.equal(org.publicProfile, true);

    // Organisation désactivée par V1 : exclue des lectures.
    await importerFiches({ organizations: [{ id: ORG_1, name: 'Coop 1', active: false }] });
    assert.deepEqual(await membresActifs([ORG_1]), []);
  } finally {
    restore();
  }
});
