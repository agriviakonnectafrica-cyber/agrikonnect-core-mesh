import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ajouterOuFusionner,
  champsEnConflit,
  classerErreur,
  classerReponse,
  prochainReveil,
  delaiProchainEssai,
  enAttentePour,
  pretes,
  resumeFile,
  stable,
  valeursDe,
  type EcritureEnAttente,
} from '../src/services/fileEcritures.ts';

const e = (o: Partial<EcritureEnAttente> & { id: string; creeLe: number }): EcritureEnAttente => ({
  methode: 'POST', url: '/plots', corps: {}, cleIdempotence: `k-${o.id}`, libelle: o.id, invalider: [], tentatives: 0, prochainEssai: 0, ...o,
});

describe('écritures hors ligne — file d’attente', () => {
  it('réponses : succès envoyé ; réseau, 409 en cours, 429, 5xx réessayés ; validation refusée définitivement', () => {
    assert.equal(classerReponse(201), 'envoyee');
    for (const s of [0, 408, 409, 429, 500, 503]) assert.equal(classerReponse(s), 'reessayer', String(s));
    for (const s of [400, 401, 403, 404, 422]) assert.equal(classerReponse(s), 'refusee', String(s));
  });
  it('ordre FIFO, refus définitifs et essais futurs exclus', () => {
    const file = [
      e({ id: 'c', creeLe: 3 }),
      e({ id: 'a', creeLe: 1 }),
      e({ id: 'refus', creeLe: 0, refusDefinitif: true }),
      e({ id: 'plus-tard', creeLe: 2, prochainEssai: 10_000 }),
    ];
    assert.deepEqual(pretes(file, 5_000).map((x) => x.id), ['a', 'c']);
    assert.deepEqual(resumeFile(file), { enAttente: 3, refusees: 1, conflits: 0, total: 4 });
  });
  it('délai de nouvel essai croissant et plafonné', () => {
    assert.equal(delaiProchainEssai(1), 5_000);
    assert.equal(delaiProchainEssai(3), 20_000);
    assert.equal(delaiProchainEssai(50), 600_000);
  });
});

describe('modifications hors ligne — garde de conflit', () => {
  const base = { id: 'u1', firstName: 'Awa', lastName: 'Diallo', phone: null, professionalProfile: { jobTitle: 'Agricultrice', services: ['semis'] } };
  const corps = { firstName: 'Awa B.', professionalProfile: { services: ['semis'], jobTitle: 'Agricultrice' } };
  const avant = valeursDe(base, Object.keys(corps));

  it('seuls les champs envoyés sont gardés comme référence', () => {
    assert.deepEqual(Object.keys(avant).sort(), ['firstName', 'professionalProfile']);
  });
  it('serveur inchangé (même si l’ordre des clés diffère) : aucun conflit', () => {
    const serveur = { ...base, professionalProfile: { services: ['semis'], jobTitle: 'Agricultrice' } };
    assert.deepEqual(champsEnConflit(avant, serveur), []);
  });
  it('un champ non modifié par le téléphone peut changer ailleurs sans conflit', () => {
    assert.deepEqual(champsEnConflit(avant, { ...base, lastName: 'Autre' }), []);
  });
  it('un champ modifié ailleurs entre-temps : conflit signalé, pas d’écrasement', () => {
    assert.deepEqual(champsEnConflit(avant, { ...base, firstName: 'Awa (web)' }), ['firstName']);
    assert.deepEqual(champsEnConflit(avant, { ...base, professionalProfile: { jobTitle: 'Agronome', services: ['semis'] } }), ['professionalProfile']);
  });
  it('valeur absente = null (pas de faux conflit)', () => {
    assert.equal(stable({ a: undefined, b: 1 }), stable({ b: 1 }));
    assert.deepEqual(champsEnConflit(valeursDe({}, ['phone']), { phone: null }), []);
  });
  it('le résumé compte les conflits à part', () => {
    const r = resumeFile([e({ id: 'x', creeLe: 1, refusDefinitif: true, conflit: true }), e({ id: 'y', creeLe: 2, refusDefinitif: true }), e({ id: 'z', creeLe: 3 })]);
    assert.deepEqual(r, { enAttente: 1, refusees: 2, conflits: 1, total: 3 });
  });
});

describe('listes — éléments en attente d’envoi', () => {
  it('créations POST de l’URL demandée, dans l’ordre de saisie', () => {
    const file = [
      e({ id: 'p2', creeLe: 2, url: '/plots' }),
      e({ id: 'f1', creeLe: 1, url: '/farms' }),
      e({ id: 'p1', creeLe: 1, url: '/plots' }),
      e({ id: 'me', creeLe: 0, url: '/me', methode: 'PATCH' }),
    ];
    assert.deepEqual(enAttentePour(file, '/plots').map((x) => x.id), ['p1', 'p2']);
    assert.deepEqual(enAttentePour(file, '/farms').map((x) => x.id), ['f1']);
  });
});

describe('rejeu — classement des erreurs avec le code serveur', () => {
  it('409 « requête idempotente en cours » réessayé ; vrai conflit métier refusé (jamais en boucle)', () => {
    assert.equal(classerErreur(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS'), 'reessayer');
    assert.equal(classerErreur(409, 'CONFLICT'), 'refusee');
    assert.equal(classerErreur(409, null), 'refusee');
  });
  it('401 réessayé (session à renouveler) ; 422, 403, 404 refusés ; réseau et 5xx réessayés', () => {
    assert.equal(classerErreur(401, 'UNAUTHORIZED'), 'reessayer');
    for (const s of [403, 404, 422]) assert.equal(classerErreur(s, 'X'), 'refusee', String(s));
    for (const s of [0, 429, 500, 503]) assert.equal(classerErreur(s, null), 'reessayer', String(s));
  });
});

describe('garde de conflit — réponse perdue', () => {
  it('le serveur a déjà la valeur envoyée : pas de conflit', () => {
    assert.deepEqual(champsEnConflit({ firstName: 'Awa' }, { firstName: 'Awa B.' }, { firstName: 'Awa B.' }), []);
  });
  it('le serveur a une troisième valeur : conflit', () => {
    assert.deepEqual(champsEnConflit({ firstName: 'Awa' }, { firstName: 'Aïssa' }, { firstName: 'Awa B.' }), ['firstName']);
  });
});

describe('modifications successives hors ligne du même enregistrement', () => {
  const patch = (id: string, corps: Record<string, unknown>, avant: Record<string, unknown>, o: Partial<EcritureEnAttente> = {}) =>
    e({ id, creeLe: Number(id.replace(/\D/g, '')) || 1, methode: 'PATCH', url: '/me', corps, garde: { url: '/me', extraire: 'user', avant }, ...o });
  let n = 0;
  const cle = () => `nouvelle-${++n}`;

  it('jamais envoyée : fusion en UNE écriture, garde = état serveur d’origine, nouvelle clé', () => {
    const file = [patch('m1', { firstName: 'B' }, { firstName: 'A' })];
    const r = ajouterOuFusionner(file, patch('m2', { firstName: 'C', lastName: 'Z' }, { firstName: 'A', lastName: 'Y' }), null, cle);
    assert.equal(r.length, 1);
    assert.equal(r[0].id, 'm1');
    assert.deepEqual(r[0].corps, { firstName: 'C', lastName: 'Z' });
    assert.deepEqual(r[0].garde?.avant, { firstName: 'A', lastName: 'Y' });
    assert.notEqual(r[0].cleIdempotence, file[0].cleIdempotence);
    // Serveur inchangé depuis le chargement : aucun conflit au rejeu.
    assert.deepEqual(champsEnConflit(r[0].garde!.avant, { firstName: 'A', lastName: 'Y' }, r[0].corps), []);
  });
  it('déjà tentée ou en cours d’envoi : pas de fusion, la garde attend la valeur de la précédente', () => {
    const tentee = [patch('m1', { firstName: 'B' }, { firstName: 'A' }, { tentatives: 1 })];
    const r = ajouterOuFusionner(tentee, patch('m2', { firstName: 'C' }, { firstName: 'A' }), null, cle);
    assert.equal(r.length, 2);
    assert.deepEqual(r[1].garde?.avant, { firstName: 'B' });
    // Après l'envoi de m1, le serveur a « B » : m2 n'est pas en conflit.
    assert.deepEqual(champsEnConflit(r[1].garde!.avant, { firstName: 'B' }, r[1].corps), []);
    const enCours = [patch('m1', { firstName: 'B' }, { firstName: 'A' })];
    assert.equal(ajouterOuFusionner(enCours, patch('m2', { firstName: 'C' }, { firstName: 'A' }), 'm1', cle).length, 2);
  });
  it('créations (POST) jamais fusionnées', () => {
    const r = ajouterOuFusionner([e({ id: 'f1', creeLe: 1, url: '/farms' })], e({ id: 'f2', creeLe: 2, url: '/farms' }), null, cle);
    assert.deepEqual(r.map((x) => x.id), ['f1', 'f2']);
  });
});

describe('minuterie de nouvel essai', () => {
  it('prochain essai = le plus proche hors refus ; rien à faire → null', () => {
    assert.equal(prochainReveil([e({ id: 'a', creeLe: 1, prochainEssai: 50 }), e({ id: 'b', creeLe: 2, prochainEssai: 20 }), e({ id: 'c', creeLe: 3, prochainEssai: 5, refusDefinitif: true })]), 20);
    assert.equal(prochainReveil([e({ id: 'c', creeLe: 3, refusDefinitif: true })]), null);
  });
});
