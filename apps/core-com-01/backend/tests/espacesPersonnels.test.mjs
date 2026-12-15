/**
 * MSG-01 LEVÉE (décision métier du 2026-12-09) — espaces de communication
 * personnels : règles pures et branchement sur le port d'identité.
 */
import './helpers/pinTestEnv.mjs';

import test from 'node:test';
import assert from 'node:assert/strict';

const {
  avecEspacePersonnel, espaceDansConversation, espacesDe, estEspacePersonnel,
  idEspacePersonnel, permissionsPersonnelles, PERMISSIONS_INDEPENDANT, sujetDirectPersonnes, userIdDeLEspace,
} = await import('../src/shared/espacesPersonnels.js');
const { avecEspacesPersonnels } = await import('../src/ports/identityPort.js');

const U = '11111111-1111-4111-8111-111111111111';
const V = '22222222-2222-4222-8222-222222222222';
const org = (id, roles = ['FARMER'], permissions = [], pays = 'CI') => ({ organizationId: id, roles, permissions, organization: { id, name: id, type: 'FARM', countryCode: pays } });

test('Espace personnel : identifiant, reconnaissance, réciproque', () => {
  assert.equal(idEspacePersonnel(U), `perso-${U}`);
  assert.equal(estEspacePersonnel(`perso-${U}`), true);
  assert.equal(estEspacePersonnel('org_1'), false);
  assert.equal(userIdDeLEspace(`perso-${U}`), U);
  assert.equal(userIdDeLEspace('org_1'), null);
});

test('Indépendant (aucune organisation) : socle personne, jamais modération ni SMS manuel', () => {
  const p = permissionsPersonnelles([]);
  assert.deepEqual(p, [...PERMISSIONS_INDEPENDANT]);
  assert.ok(!p.includes('messages.moderate'));
  assert.ok(!p.includes('sms.send'));
  assert.ok(!p.includes('sms.read'));
});

test('Membre : l’espace personnel n’ajoute AUCUN droit absent de ses organisations', () => {
  // INVESTOR : pas de messagerie dans son organisation → pas par l'espace personnel non plus (WH-2).
  assert.ok(!permissionsPersonnelles([org('o1', ['INVESTOR'])]).includes('messages.read'));
  // Permissions transmises par la source d'identité : elles font foi.
  assert.deepEqual(permissionsPersonnelles([org('o1', [], ['messages.read', 'messages.write'])]), ['messages.read', 'messages.write']);
  // Administrateur : ni modération ni SMS manuel reportés.
  const admin = permissionsPersonnelles([org('o1', ['ADMIN'])]);
  assert.ok(admin.includes('calls.start'));
  assert.ok(!admin.includes('messages.moderate') && !admin.includes('sms.send'));
});

test('avecEspacePersonnel : ajouté en DERNIER, idempotent, pays de la première organisation', () => {
  const profil = { id: U, firstName: 'Awa', lastName: 'K', memberships: [org('o1')] };
  const une = avecEspacePersonnel(profil);
  const deux = avecEspacePersonnel(une);
  assert.deepEqual(une.memberships.map((m) => m.organizationId), ['o1', `perso-${U}`]);
  assert.deepEqual(deux.memberships.map((m) => m.organizationId), ['o1', `perso-${U}`], 'idempotent');
  const perso = une.memberships[1];
  assert.equal(perso.organization.type, 'PERSONAL');
  assert.equal(perso.organization.name, 'Awa K');
  assert.equal(perso.organization.countryCode, 'CI');
  assert.equal(perso.organization.publicProfile, false, 'jamais listé comme organisation publique');
  assert.deepEqual(perso.roles, [], 'aucun rôle métier');
  // Indépendant : seule adhésion = son espace personnel (organisation par défaut sans X-Organization-Id).
  const independant = avecEspacePersonnel({ id: V, firstName: 'Ibra', lastName: '', memberships: [] });
  assert.deepEqual(independant.memberships.map((m) => m.organizationId), [`perso-${V}`]);
  assert.equal(avecEspacePersonnel(null), null);
});

test('Espaces d’une requête et espace dans une conversation', () => {
  const req = { user: { id: U }, tenant: { organizationId: 'o1' } };
  assert.deepEqual(espacesDe(req), ['o1', `perso-${U}`]);
  assert.equal(espaceDansConversation(['o1', 'o2'], req), 'o1', 'organisation active prioritaire');
  assert.equal(espaceDansConversation([`perso-${U}`, `perso-${V}`], req), `perso-${U}`);
  assert.equal(espaceDansConversation(['o2', `perso-${V}`], req), null, 'tiers : aucun accès');
  assert.equal(espaceDansConversation(undefined, req), null);
});

test('Sujet DIRECT entre personnes : paire triée (même sujet dans les deux sens)', () => {
  assert.equal(sujetDirectPersonnes(U, V), sujetDirectPersonnes(V, U));
  assert.equal(sujetDirectPersonnes(U, V), `USR:${U}:${V}`);
});

test('Port d’identité : tout contexte résolu porte l’espace personnel (jeton et identifiant)', async () => {
  const port = avecEspacesPersonnels({
    nom: 'test',
    resoudreJeton: async () => ({ profil: { id: V, firstName: 'I', lastName: 'N', memberships: [] }, source: 'dev' }),
    resoudreUtilisateur: async () => ({ id: U, firstName: 'A', lastName: 'K', memberships: [org('o1')] }),
  });
  assert.deepEqual((await port.resoudreJeton('x')).profil.memberships.map((m) => m.organizationId), [`perso-${V}`]);
  assert.deepEqual((await port.resoudreUtilisateur(U)).memberships.map((m) => m.organizationId), ['o1', `perso-${U}`]);
  assert.equal(avecEspacesPersonnels(port), port, 'jamais enveloppé deux fois');
  const sansProfil = avecEspacesPersonnels({ resoudreJeton: async () => null, resoudreUtilisateur: async () => null });
  assert.equal(await sansProfil.resoudreJeton('x'), null);
  assert.equal(await sansProfil.resoudreUtilisateur(U), null);
});
