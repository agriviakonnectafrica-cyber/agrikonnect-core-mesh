/**
 * Accès ouvert de DÉVELOPPEMENT LOCAL (sans écran de connexion).
 *
 * Invariants vérifiés :
 *  - seule une connexion TCP de la boucle locale, SANS en-tête de proxy, est
 *    « locale » (X-Forwarded-For / Forwarded ⇒ refus, même depuis 127.0.0.1) ;
 *  - le mode inactif ou un identifiant non-UUID ne désignent aucun profil ;
 *  - l'identité doit être DÉCLARÉE (fichier de développement) ou CONNUE de
 *    l'annuaire de communication, et ACTIVE (même règle qu'un jeton) : aucun
 *    compte n'est créé, aucun jeton n'est émis, aucune table V1 n'est lue ;
 *  - `DEV_OPEN_ACCESS=true` en production fait ÉCHOUER le démarrage.
 */
import './helpers/pinTestEnv.mjs';

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { prisma } from '../src/config/prisma.js';
import { estAdresseReseauPrive, estRequeteLocale, profilDeveloppementVise, resoudreUtilisateurDeveloppement } from '../src/middleware/auth.js';
import { oublierSynchronisations } from '../src/ports/directoryPort.js';
import { withFakePrisma } from './helpers/fakePrisma.mjs';

const UUID_ACTIF = '11111111-1111-4111-8111-111111111111';
const UUID_SUSPENDU = '22222222-2222-4222-8222-222222222222';
const UUID_INCONNU = '33333333-3333-4333-8333-333333333333';
const UUID_FICHIER = '44444444-4444-4444-8444-444444444444'; // tests/fixtures/identites-dev.test.json
const ORG = 'org_dev_1';

const requete = (remoteAddress, headers = {}) => ({ socket: { remoteAddress }, headers });

// Portée explicite : le test ne dépend pas de DEV_OPEN_ACCESS_SCOPE du .env local.
const LOOPBACK = { portee: 'loopback' };

test('Dev : seule la boucle locale SANS proxy est locale', () => {
  for (const adresse of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    assert.equal(estRequeteLocale(requete(adresse), LOOPBACK), true, adresse);
  }
  for (const adresse of ['192.168.1.20', '10.0.0.5', '::ffff:192.168.1.20', '', undefined]) {
    assert.equal(estRequeteLocale(requete(adresse), LOOPBACK), false, String(adresse));
  }
  // Derrière un proxy local, une requête extérieure arrive aussi de 127.0.0.1.
  assert.equal(estRequeteLocale(requete('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' }), LOOPBACK), false);
  assert.equal(estRequeteLocale(requete('127.0.0.1', { forwarded: 'for=203.0.113.9' }), LOOPBACK), false);
});

test('Dev : portée lan — réseau PRIVÉ seulement (téléphone en Wi-Fi), jamais public ni relayé', () => {
  for (const adresse of ['192.168.1.20', '10.0.0.5', '172.16.0.9', '172.31.255.1', '::ffff:192.168.1.20', 'fd12:3456:789a::1', 'fe80::1']) {
    assert.equal(estAdresseReseauPrive(adresse), true, adresse);
    assert.equal(estRequeteLocale(requete(adresse), { portee: 'lan' }), true, adresse);
    assert.equal(estRequeteLocale(requete(adresse), { portee: 'loopback' }), false, `${adresse} refusé en portée loopback`);
  }
  for (const adresse of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.1.1', '11.0.0.1', '::ffff:8.8.8.8', '2001:db8::1', '']) {
    assert.equal(estRequeteLocale(requete(adresse), { portee: 'lan' }), false, `${adresse} public refusé`);
  }
  assert.equal(estRequeteLocale(requete('192.168.1.20', { 'x-forwarded-for': '8.8.8.8' }), { portee: 'lan' }), false, 'relayé refusé');
  assert.equal(estRequeteLocale(requete('127.0.0.1'), { portee: 'lan' }), true, 'boucle locale toujours admise');
});

test('Dev : mode inactif ou identifiant invalide ⇒ aucun profil visé', () => {
  assert.equal(profilDeveloppementVise(UUID_ACTIF, { actif: false, parDefaut: UUID_ACTIF }), null, 'mode inactif');
  assert.equal(profilDeveloppementVise('pas-un-uuid', { actif: true, parDefaut: null }), null);
  assert.equal(profilDeveloppementVise("' OR 1=1 --", { actif: true, parDefaut: null }), null);
  assert.equal(profilDeveloppementVise('', { actif: true, parDefaut: null }), null);
  assert.equal(profilDeveloppementVise(undefined, { actif: true, parDefaut: UUID_ACTIF }), UUID_ACTIF, 'DEV_USER_ID par défaut');
  assert.equal(profilDeveloppementVise(` ${UUID_SUSPENDU} `, { actif: true, parDefaut: UUID_ACTIF }), UUID_SUSPENDU, 'en-tête prioritaire');
});

test('Dev : identité CONNUE de l’annuaire et ACTIVE seulement ; aucun compte créé, aucune table V1 lue', async () => {
  oublierSynchronisations();
  const maintenant = new Date();
  const { fake, restore } = await withFakePrisma(prisma, {
    commDirectoryUser: [
      { userId: UUID_ACTIF, firstName: 'Dev', lastName: 'Local', phone: null, phoneVerifiedAt: null, emailVerified: true, locale: 'fr', avatarUrl: null, status: 'ACTIVE', source: 'dev', syncedAt: maintenant },
      { userId: UUID_SUSPENDU, firstName: 'S', lastName: 'S', phone: null, phoneVerifiedAt: null, emailVerified: false, locale: 'fr', avatarUrl: null, status: 'SUSPENDED', source: 'v1_import', syncedAt: maintenant },
    ],
    commDirectoryMembership: [
      { userId: UUID_ACTIF, organizationId: ORG, roles: ['FARMER'], permissions: [], status: 'ACTIVE', joinedAt: maintenant, syncedAt: maintenant },
      { userId: UUID_SUSPENDU, organizationId: ORG, roles: ['FARMER'], permissions: [], status: 'ACTIVE', joinedAt: maintenant, syncedAt: maintenant },
    ],
    commDirectoryOrganization: [{ id: ORG, type: 'FARM', name: 'Org dev', slug: 'org-dev', countryCode: 'CD', publicProfile: false, active: true, source: 'dev', syncedAt: maintenant }],
  });
  try {
    const ctx = await resoudreUtilisateurDeveloppement(UUID_ACTIF);
    assert.equal(ctx.id, UUID_ACTIF);
    assert.equal(ctx.devOpenAccess, true);
    assert.deepEqual(ctx.roles, ['FARMER']);
    assert.equal(ctx.memberships[0].organization.id, ORG, 'adhésion jointe à son organisation');

    await assert.rejects(resoudreUtilisateurDeveloppement(UUID_INCONNU), (e) => e.status === 401);
    await assert.rejects(resoudreUtilisateurDeveloppement(UUID_SUSPENDU), (e) => e.status === 403);
    assert.equal(fake._store.commDirectoryUser.length, 2, 'aucune personne créée');
    for (const modele of ['profile', 'membership', 'organization']) {
      assert.equal(fake._store[modele], undefined, `aucune lecture du modèle V1 ${modele}`);
    }
  } finally {
    restore();
  }
});

test('Dev : identité DÉCLARÉE (fichier local) ⇒ contexte complet et projection dans l’annuaire (source dev)', async () => {
  oublierSynchronisations();
  const { fake, restore } = await withFakePrisma(prisma, {
    commDirectoryUser: [], commDirectoryMembership: [], commDirectoryOrganization: [],
  });
  try {
    const ctx = await resoudreUtilisateurDeveloppement(UUID_FICHIER);
    assert.equal(ctx.id, UUID_FICHIER);
    assert.equal(ctx.phoneVerified, true);
    assert.deepEqual(ctx.roles, ['COOPERATIVE_ADMIN']);
    assert.deepEqual(ctx.memberships[0].permissions, ['messages.read', 'messages.write'], 'permissions de l’IdentityContext conservées');

    const [personne] = fake._store.commDirectoryUser;
    assert.equal(personne.userId, UUID_FICHIER, 'personne projetée dans l’annuaire de communication');
    assert.equal(personne.source, 'dev');
    assert.equal(personne.locale, 'en');
    assert.equal(fake._store.commDirectoryOrganization[0].id, 'org_dev_fichier');
    // MSG-01 levée : l'espace personnel est projeté avec l'identité.
    assert.deepEqual(fake._store.commDirectoryMembership.map((m) => [m.organizationId, m.status]), [['org_dev_fichier', 'ACTIVE'], [`perso-${UUID_FICHIER}`, 'ACTIVE']]);
  } finally {
    restore();
  }
});

test('Dev : DEV_OPEN_ACCESS=true interdit en production (démarrage refusé)', () => {
  const racine = fileURLToPath(new URL('..', import.meta.url));
  const resultat = spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/config/env.js'); console.log('DEMARRE');"], {
    cwd: racine,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      DEV_OPEN_ACCESS: 'true',
      EMAIL_PROVIDER: 'console',
    },
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.notEqual(resultat.status, 0, 'le processus ne doit pas démarrer');
  assert.doesNotMatch(resultat.stdout ?? '', /DEMARRE/);
  // Garde PREMIÈRE (src/config/env.js) : le refus vient bien d'elle, et non
  // d'une autre exigence de production.
  assert.match(resultat.stderr ?? '', /DEV_OPEN_ACCESS=true est interdit en production/);
});
