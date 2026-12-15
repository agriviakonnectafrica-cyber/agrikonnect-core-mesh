/**
 * OfflineSyncPort (COMP-05) — contrats sans réseau ni base.
 *  - locataire du journal : UUID d'organisation, ou membre d'un espace personnel ;
 *  - empreinte stable du contenu, jamais le contenu lui-même ;
 *  - raison de refus définitif (4xx) ; aucune pour une panne (5xx) ;
 *  - adaptateur `core_offline_sync` : décisions traduites, panne → 503 sans
 *    détail de connexion, clôture qui n'échoue jamais côté client ;
 *  - adaptateur `none` : inerte.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { ApiError } from '../src/shared/errors/ApiError.js';
import {
  ENTITE_MESSAGE,
  appareilDeLaRequete,
  creerAdaptateurAucun,
  creerAdaptateurCoreOfflineSync,
  empreinteMessage,
  estUuid,
  locataireDeSynchro,
  raisonDeRefus,
} from '../src/ports/offlineSyncPort.js';

test('locataire : organisation UUID telle quelle (minuscules), espace personnel → son membre', () => {
  const org = randomUUID().toUpperCase();
  assert.equal(locataireDeSynchro(org), org.toLowerCase());
  const membre = randomUUID();
  assert.equal(locataireDeSynchro(`perso-${membre}`), membre);
  assert.equal(locataireDeSynchro('org_cot_a_1'), null, 'forme non UUID : pas de journal');
  assert.equal(locataireDeSynchro('perso-pas-un-uuid'), null);
});

test('estUuid : UUID v4 du moteur offline-core accepté, identifiants libres refusés', () => {
  assert.equal(estUuid(randomUUID()), true);
  assert.equal(estUuid('loc_0123456789abcdef0123'), false);
  assert.equal(estUuid(undefined), false);
});

test('empreinte : stable, sensible au contenu, ne contient pas le texte', () => {
  const base = { conversationId: 'c1', body: 'Bonjour', attachments: ['k1'] };
  const e1 = empreinteMessage(base);
  assert.match(e1, /^[0-9a-f]{64}$/);
  assert.equal(empreinteMessage({ ...base }), e1);
  assert.notEqual(empreinteMessage({ ...base, body: 'Bonsoir' }), e1);
  assert.notEqual(empreinteMessage({ ...base, attachments: [] }), e1);
  assert.equal(empreinteMessage({ conversationId: 'c1', body: 'x' }), empreinteMessage({ conversationId: 'c1', body: 'x', attachments: [] }));
});

test('raison de refus : 4xx → code machine ; 5xx et erreurs brutes → aucune (reçu laissé ouvert)', () => {
  assert.equal(raisonDeRefus(ApiError.forbidden()), 'FORBIDDEN');
  assert.equal(raisonDeRefus(ApiError.notFound()), 'NOT_FOUND');
  assert.equal(raisonDeRefus(ApiError.conflict()), 'CONFLICT_STATE');
  assert.equal(raisonDeRefus(ApiError.badRequest()), 'INVALID_PAYLOAD');
  assert.equal(raisonDeRefus(ApiError.internal()), null);
  assert.equal(raisonDeRefus(new Error('panne')), null);
});

test('appareil : en-tête X-Device-Id borné, toute autre forme ignorée', () => {
  assert.equal(appareilDeLaRequete({ headers: { 'x-device-id': 'tel-01:abc' } }), 'tel-01:abc');
  assert.equal(appareilDeLaRequete({ headers: { 'x-device-id': '<script>' } }), null);
  assert.equal(appareilDeLaRequete({ headers: { 'x-device-id': 'a'.repeat(200) } }), null);
  assert.equal(appareilDeLaRequete({ headers: {} }), null);
});

test('adaptateur none : inerte, aucune écriture', async () => {
  const port = creerAdaptateurAucun();
  assert.equal(port.actif, false);
  assert.equal((await port.enregistrer({})).decision, 'NON_JOURNALISE');
  assert.equal(await port.clore({}), null);
});

test('adaptateur core_offline_sync : décision traduite, paramètres complets, entité comm.message', async () => {
  const appels = [];
  const client = {
    async $queryRaw(gabarit, ...valeurs) {
      appels.push({ sql: gabarit.join('?'), valeurs });
      return [{ decision: 'NEW', status: 'RECEIVED', reason: null, server_version: null }];
    },
  };
  const port = creerAdaptateurCoreOfflineSync({ client });
  const id = randomUUID();
  const r = await port.enregistrer({ clientOpId: id, organizationId: randomUUID(), userId: randomUUID(), deviceId: null, entityId: id, payloadSha256: 'a'.repeat(64), correlationId: 'req-1' });
  assert.deepEqual(r, { decision: 'NEW', status: 'RECEIVED', reason: null, serverVersion: null });
  assert.match(appels[0].sql, /core_offline_sync\.register_operation/);
  assert.ok(appels[0].valeurs.includes(ENTITE_MESSAGE));
  assert.ok(appels[0].valeurs.includes(id));
});

test('adaptateur core_offline_sync : panne à l’enregistrement → 503 sans détail de connexion', async () => {
  const client = { async $queryRaw() { throw new Error('connect ECONNREFUSED postgresql://core_offline_sync_runtime:secret@10.0.0.1:5432'); } };
  const port = creerAdaptateurCoreOfflineSync({ client });
  await assert.rejects(port.enregistrer({ clientOpId: randomUUID() }), (erreur) => {
    assert.equal(erreur.status, 503);
    assert.equal(erreur.code, 'OFFLINE_SYNC_UNAVAILABLE');
    assert.equal(/secret|ECONNREFUSED|postgresql/.test(erreur.message), false);
    return true;
  });
});

test('adaptateur core_offline_sync : clôture en panne → null, jamais d’erreur au client', async () => {
  const client = { async $queryRaw() { throw new Error('timeout'); } };
  const port = creerAdaptateurCoreOfflineSync({ client });
  assert.equal(await port.clore({ clientOpId: randomUUID(), organizationId: randomUUID(), statut: 'APPLIED' }), null);
});
