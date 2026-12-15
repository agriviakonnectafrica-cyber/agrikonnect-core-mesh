/**
 * File des messages mobile sur le moteur UNIQUE @agrikonnect/offline-core.
 * Vérifié ici, sans appareil (persistance mémoire, serveur simulé qui
 * dédoublonne par localTempId comme le vrai backend) :
 *  - opId = localTempId, entité `comm.message`, contrat contrôlé avant stockage ;
 *  - coupure réseau → échec temporaire, puis envoi unique au retour ;
 *  - réponse perdue après application serveur → renvoi SANS doublon ;
 *  - refus définitif (409) → archivé, jamais renvoyé ;
 *  - enfiler deux fois le même message ne crée qu'une opération ;
 *  - envoi interrompu (application tuée en SYNCING) → repris ;
 *  - ordre FIFO conservé.
 * Ce qui reste à vérifier sur un build Android de développement : SQLite
 * réel, Metro résolvant le paquet lié, NetInfo/AppState (voir rapport).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Operation } from '@agrikonnect/offline-core';
import {
  ENTITE_MESSAGE,
  creerMoteurMessages,
  motifDeRefus,
  nouvelIdentifiantLocal,
  operationMessage,
  type PersistanceOperations,
} from '../src/services/fileMessagesCoeur.ts';

/** Persistance mémoire (copie profonde : aucune mutation partagée). */
function memoire(): PersistanceOperations & { carte: Map<string, Operation> } {
  const carte = new Map<string, Operation>();
  return {
    carte,
    lire: async (id) => (carte.has(id) ? structuredClone(carte.get(id)!) : null),
    ecrire: async (op) => { carte.set(op.opId, structuredClone(op)); },
    toutes: async () => [...carte.values()].map((o) => structuredClone(o)).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  };
}

/** Serveur simulé : dédoublonne par localTempId, peut couper le réseau ou perdre la réponse. */
function serveur() {
  const messages = new Map<string, { id: string; conversationId: string; body: string }>();
  const etat = { reseau: true, perdreReponse: false, refus: null as number | null, appels: [] as string[] };
  const poster = async (conversationId: string, corps: { localTempId: string; body: string; attachments: string[] }) => {
    etat.appels.push(corps.localTempId);
    if (!etat.reseau) throw Object.assign(new Error('Réseau indisponible'), { status: 0 });
    if (etat.refus) throw Object.assign(new Error('refus'), { status: etat.refus });
    let m = messages.get(corps.localTempId);
    if (!m) {
      m = { id: `srv-${messages.size + 1}`, conversationId, body: corps.body };
      messages.set(corps.localTempId, m);
    }
    if (etat.perdreReponse) {
      etat.perdreReponse = false;
      throw Object.assign(new Error('Délai dépassé'), { status: 0 });
    }
    return { id: m.id, createdAt: '2026-12-15T10:00:00.000Z' };
  };
  return { messages, etat, poster };
}

function monter() {
  const p = memoire();
  const s = serveur();
  const effets = { echecs: [] as string[], refus: [] as Array<[string, string]>, accuses: [] as Array<[string, string]> };
  const file = creerMoteurMessages({
    persistance: p,
    effets: {
      echecTemporaire: async (id) => { effets.echecs.push(id); },
      refusDefinitif: async (id, motif) => { effets.refus.push([id, motif]); },
    },
    poster: s.poster,
    surAccuse: async (id, serverId) => { effets.accuses.push([id, serverId]); },
  });
  return { p, s, effets, file };
}

const entree = (localTempId = nouvelIdentifiantLocal(), body = 'Bonjour') =>
  ({ localTempId, conversationId: 'conv-1', body, attachments: [] as string[], userId: 'u-1' });

test('opId = localTempId, entité comm.message, contrat contrôlé', () => {
  const id = nouvelIdentifiantLocal();
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const op = operationMessage(entree(id));
  assert.equal(op.opId, id);
  assert.equal(op.entityId, id);
  assert.equal(op.entity, ENTITE_MESSAGE);
  assert.deepEqual(op.payload, { conversation_id: 'conv-1', body: 'Bonjour', attachments: [] });
  assert.throws(() => operationMessage({ ...entree(), conversationId: '' }), /conversation_id/);
});

test('coupure réseau : échec temporaire, puis un seul message au retour', async () => {
  const { s, effets, file } = monter();
  const e = entree();
  await file.enfiler(e);
  s.etat.reseau = false;
  const r1 = await file.envoyer();
  assert.equal(r1.failed, 1);
  assert.deepEqual(effets.echecs, [e.localTempId]);
  assert.equal(s.messages.size, 0);

  s.etat.reseau = true;
  const r2 = await file.envoyer();
  assert.equal(r2.applied, 1);
  assert.equal(s.messages.size, 1);
  assert.deepEqual(effets.accuses, [[e.localTempId, 'srv-1']]);
  assert.equal((await file.store.get(e.localTempId))?.state, 'SYNCED');

  const r3 = await file.envoyer();
  assert.equal(r3.sent, 0, 'rien n’est renvoyé une fois synchronisé');
});

test('réponse perdue après application serveur : renvoi sans doublon', async () => {
  const { s, effets, file } = monter();
  const e = entree();
  await file.enfiler(e);
  s.etat.perdreReponse = true;
  await file.envoyer();
  assert.equal(s.messages.size, 1, 'le serveur a appliqué');
  assert.equal((await file.store.get(e.localTempId))?.state, 'SYNC_FAILED');
  await file.envoyer();
  assert.equal(s.messages.size, 1, 'aucun doublon');
  assert.deepEqual(s.etat.appels, [e.localTempId, e.localTempId], 'même identifiant renvoyé');
  assert.deepEqual(effets.accuses, [[e.localTempId, 'srv-1']]);
});

test('refus définitif (409) : archivé, jamais renvoyé', async () => {
  const { s, effets, file } = monter();
  const e = entree();
  await file.enfiler(e);
  s.etat.refus = 409;
  const r = await file.envoyer();
  assert.equal(r.conflicts, 1);
  assert.deepEqual(effets.refus, [[e.localTempId, 'CONFLICT_STATE']]);
  assert.equal((await file.store.get(e.localTempId))?.state, 'CONFLICT');
  s.etat.refus = null;
  await file.envoyer();
  assert.equal(s.etat.appels.length, 1, 'aucun renvoi après refus définitif');
});

test('enfiler deux fois le même message : une seule opération', async () => {
  const { p, file } = monter();
  const e = entree();
  await file.enfiler(e);
  await file.enfiler(e);
  assert.equal(p.carte.size, 1);
  await file.envoyer();
  await file.enfiler(e);
  assert.equal((await file.store.get(e.localTempId))?.state, 'SYNCED', 'un message envoyé ne repart pas');
});

test('envoi interrompu (application tuée en SYNCING) : repris au lancement suivant', async () => {
  const { p, s, file } = monter();
  const e = entree();
  const op = await file.enfiler(e);
  await p.ecrire({ ...op, state: 'SYNCING' });
  const r = await file.envoyer();
  assert.equal(r.applied, 1);
  assert.equal(s.messages.size, 1);
});

test('ordre d’envoi FIFO conservé', async () => {
  const { s, file } = monter();
  const ids = [];
  for (const [i, texte] of ['un', 'deux', 'trois'].entries()) {
    const e = { ...entree(nouvelIdentifiantLocal(), texte) };
    const op = operationMessage(e);
    await file.moteur.enqueue({ ...op, createdAt: `2026-12-15T10:00:0${i}.000Z` });
    ids.push(e.localTempId);
  }
  await file.envoyer();
  assert.deepEqual(s.etat.appels, ids);
});

test('motif de refus : définitif pour 403/404/409/4xx, panne pour 0/401/408/429/5xx', () => {
  assert.equal(motifDeRefus(403), 'FORBIDDEN');
  assert.equal(motifDeRefus(404), 'NOT_FOUND');
  assert.equal(motifDeRefus(409), 'CONFLICT_STATE');
  assert.equal(motifDeRefus(422), 'INVALID_PAYLOAD');
  for (const s of [0, undefined, 401, 408, 429, 500, 503]) assert.equal(motifDeRefus(s), null, String(s));
});
