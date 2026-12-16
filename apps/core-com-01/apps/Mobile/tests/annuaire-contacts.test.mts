import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { demandeDirecte, filtrerContacts, fusionnerContacts, LIBELLE_INDEPENDANT } from '../src/features/messaging/annuaireContacts.ts';

const lire = (chemin: string) => readFileSync(new URL(chemin, import.meta.url), 'utf8');

const ORGS = [
  { id: 'org-coop', name: 'Coopérative Kivu', type: 'COOPERATIVE', countryCode: 'CD' },
  { id: 'org-test', name: 'Exploitation de test', type: 'INDIVIDUAL', countryCode: 'CD' },
  { id: 'org-vide', name: 'Organisation sans membre', type: 'COMPANY', countryCode: 'CD' },
];
const USERS = [
  { id: 'u1:org-test', userId: 'u1', displayName: 'Contact Test', avatarUrl: null, roles: ['FARMER'], organizationId: 'org-test', organizationName: 'Exploitation de test', organizationType: 'INDIVIDUAL', countryCode: 'CD' },
  { id: 'u2:org-coop', userId: 'u2', displayName: 'Élodie Mbuyi', avatarUrl: 'https://exemple.invalid/a.png', roles: ['COOPERATIVE_ADMIN'], organizationId: 'org-coop', organizationName: 'Coopérative Kivu', organizationType: 'COOPERATIVE', countryCode: 'CD' },
  { id: 'u3:org-coop', userId: 'u3', displayName: '', avatarUrl: null, roles: [], organizationId: 'org-coop', organizationName: 'Coopérative Kivu', organizationType: 'COOPERATIVE', countryCode: 'CD' },
  // MSG-01 levée : personne INDÉPENDANTE (aucune organisation).
  { id: 'u4', userId: 'u4', displayName: 'Ibra Indépendant', avatarUrl: null, roles: [], organizationId: null, organizationName: null, organizationType: null, countryCode: '', personalSpaceId: 'perso-u4', independent: true },
];
const LIBELLES: Record<string, string> = { FARMER: 'Producteur agricole', COOPERATIVE_ADMIN: 'Administrateur de coopérative' };
const libelle = (code: string) => LIBELLES[code] ?? code;

describe('Nouvelle discussion — annuaire des UTILISATEURS', () => {
  it('chaque personne est listée (nom, rôle, organisation, avatar)', () => {
    const contacts = fusionnerContacts(ORGS, USERS);
    const contact = contacts.find((c) => c.userId === 'u1');
    assert.deepEqual(
      { nom: contact?.name, role: contact?.role, org: contact?.agency, cible: contact?.orgId },
      { nom: 'Contact Test', role: 'FARMER', org: 'Exploitation de test', cible: 'org-test' },
    );
    assert.equal(contacts.find((c) => c.userId === 'u2')?.avatarUrl, 'https://exemple.invalid/a.png');
    assert.equal(contacts.find((c) => c.userId === 'u3')?.name, 'Coopérative Kivu', 'nom vide : repli sur l’organisation');
  });

  it('une organisation déjà représentée par ses membres n’est pas dupliquée ; une organisation sans membre reste proposée', () => {
    const contacts = fusionnerContacts(ORGS, USERS);
    assert.equal(contacts.length, 5);
    assert.ok(!contacts.some((c) => c.id === 'org-test' && !c.userId));
    assert.ok(contacts.some((c) => c.id === 'org-vide' && c.orgId === 'org-vide'));
  });

  it('réponse d’un serveur antérieur (sans `users`) : les organisations restent listées', () => {
    assert.deepEqual(fusionnerContacts(ORGS, undefined).map((c) => c.id), ['org-coop', 'org-test', 'org-vide']);
  });

  it('recherche instantanée : nom, organisation, libellé du rôle, accents ignorés', () => {
    const contacts = fusionnerContacts(ORGS, USERS);
    assert.deepEqual(filtrerContacts(contacts, 'elodie', libelle).map((c) => c.userId), ['u2']);
    assert.deepEqual(filtrerContacts(contacts, 'producteur', libelle).map((c) => c.userId), ['u1']);
    assert.equal(filtrerContacts(contacts, 'kivu', libelle).length, 2);
    assert.equal(filtrerContacts(contacts, '  ', libelle).length, 5);
    assert.deepEqual(filtrerContacts(contacts, 'independant', libelle).map((c) => c.userId), ['u4'], 'libellé « Indépendant » cherchable');
  });

  it('MSG-01 levée : un indépendant est listé « Indépendant », sans organisation', () => {
    const ibra = fusionnerContacts(ORGS, USERS).find((c) => c.userId === 'u4');
    assert.equal(ibra?.independant, true);
    assert.equal(ibra?.agency, LIBELLE_INDEPENDANT);
    assert.equal(ibra?.orgId, null);
    assert.equal(ibra?.name, 'Ibra Indépendant');
  });

  it('MSG-01 levée : une personne ouvre une discussion directe AVEC ELLE (targetUserId), quelle que soit son organisation', () => {
    assert.deepEqual(demandeDirecte({ userId: 'u4', orgId: null }), { subjectType: 'DIRECT', subjectId: 'u4', participantOrgIds: [], targetUserId: 'u4' });
    assert.deepEqual(demandeDirecte({ userId: 'u1', orgId: 'org-test' }), { subjectType: 'DIRECT', subjectId: 'u1', participantOrgIds: [], targetUserId: 'u1' });
    // Organisation seule (sans membre connu) : contrat historique conservé.
    assert.deepEqual(demandeDirecte({ orgId: 'org-vide' }), { subjectType: 'DIRECT', subjectId: 'org-vide', participantOrgIds: ['org-vide'] });
  });

  it('une même personne n’apparaît qu’une fois', () => {
    const doublon = [...USERS, { ...USERS[0], id: 'u1:autre' }];
    assert.equal(fusionnerContacts([], doublon).filter((c) => c.userId === 'u1').length, 1);
  });

  it('l’écran utilise l’annuaire partagé et démarre la discussion avec la PERSONNE choisie (un appui)', () => {
    const ecran = lire('../src/app/messages/new.tsx');
    assert.match(ecran, /fusionnerContacts\(r\.data\.items \?\? \[\], r\.data\.users \?\? \[\]\)/);
    assert.match(ecran, /messagingApi\.start\(demandeDirecte\(contact\)\)/);
    assert.match(ecran, /LIBELLE_INDEPENDANT/, 'mention « Indépendant » affichée');
  });
});

describe('Appel audio — bouton TOUJOURS visible dans chaque discussion', () => {
  it('l’en-tête rend le bouton sans condition de disponibilité ; audio seul', () => {
    const entete = lire('../src/features/messaging/conversation/components/EnTeteConversation.tsx');
    assert.doesNotMatch(entete, /\{appelDisponible \? \(/, 'plus de masquage conditionnel');
    assert.match(entete, /onPress=\{onAppelVocal\}/);
    assert.match(entete, /accessibilityLabel=\{fr \? 'Appel audio' : 'Audio call'\}/);
    assert.doesNotMatch(entete, /videocam|video/i);
  });

  it('indisponible : l’appui explique la cause (Expo Go, build, serveur) au lieu de ne rien faire', () => {
    const rapide = lire('../src/features/messaging/conversation/useAppelRapide.ts');
    assert.match(rapide, /estExpoGo\(\)/);
    assert.match(rapide, /appelsNatifsPossibles\(\)/);
    // La cause est formulée par messageAppelIndisponible (français clair, sans code).
    assert.match(rapide, /messageAppelIndisponible\(/);
    const indispo = lire('../src/features/calls/indisponibilite.ts');
    assert.match(indispo, /contexte\.config && !contexte\.config\.enabled/);
  });
});
