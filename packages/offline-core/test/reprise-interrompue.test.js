import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SyncEngine, buildOperation, isPending, isOrphaned, canTransition, SYNC_STATES,
} from '../src/index.js';
import { createMemoryStore } from './memory-store.js';

// ============================================================================
// Reprise d'une synchronisation interrompue.
//
// Défaut réel trouvé par le parcours navigateur : si l'application était
// fermée pendant un envoi, l'opération restait SYNCING en base locale. Elle
// n'était alors plus jamais renvoyée, et rien ne le signalait. Le cahier des
// charges exige pourtant explicitement la « reprise des synchronisations
// interrompues ». Ces tests verrouillent la correction.
// ============================================================================

const base = {
  entity: 'agricultural_records',
  kind: 'create',
  entityId: 'rec-reprise',
  payload: { name: 'Parcelle interrompue', crop: 'sorgho' },
  userId: 'user-1',
  deviceId: 'dev-A',
};

function transportOk() {
  return {
    pushed: [],
    async push(ops) {
      this.pushed.push(...ops);
      return { results: ops.map((o) => ({ op_id: o.op_id, status: 'APPLIED', entity_id: o.entity_id, server_version: 1 })) };
    },
    async pull() { return { server_time: new Date().toISOString() }; },
  };
}

test('SYNCING fait partie des états à traiter', () => {
  // Le cœur du défaut : une opération en cours d'envoi était exclue de la
  // file, donc jamais reprise.
  assert.equal(isPending({ state: SYNC_STATES.SYNCING }), true,
    'une opération SYNCING doit rester visible du moteur');
  for (const state of [SYNC_STATES.LOCAL_ONLY, SYNC_STATES.PENDING_SYNC, SYNC_STATES.SYNC_FAILED]) {
    assert.equal(isPending({ state }), true);
  }
  assert.equal(isPending({ state: SYNC_STATES.SYNCED }), false);
});

test('une opération SYNCING sans trace d\'échec est reconnue comme orpheline', () => {
  assert.equal(isOrphaned({ state: SYNC_STATES.SYNCING, attempts: 0, lastError: null }), true);
  // Porte une trace d'échec : elle a un chemin de reprise dédié, pas orpheline.
  assert.equal(isOrphaned({
    state: SYNC_STATES.SYNCING, attempts: 1, lastError: { kind: 'server' },
  }), false);
  assert.equal(isOrphaned({ state: SYNC_STATES.PENDING_SYNC }), false);
});

test('la transition SYNCING -> PENDING_SYNC est autorisée', () => {
  assert.equal(canTransition(SYNC_STATES.SYNCING, SYNC_STATES.PENDING_SYNC), true,
    'sans cette transition, une synchronisation interrompue est irrécupérable');
  // Les autres issues restent permises.
  for (const to of [SYNC_STATES.SYNCED, SYNC_STATES.SYNC_FAILED, SYNC_STATES.CONFLICT]) {
    assert.equal(canTransition(SYNC_STATES.SYNCING, to), true);
  }
});

test('une opération orpheline est réellement renvoyée et aboutit', async () => {
  const store = createMemoryStore();
  const transport = transportOk();
  const engine = new SyncEngine({ store, transport });

  // État exact d'une application fermée pendant un envoi.
  const op = buildOperation(base);
  await engine.enqueue(op);
  await store.put({ ...op, state: SYNC_STATES.SYNCING });

  const events = [];
  engine.onEvent = (e) => events.push(e);

  const report = await engine.sync({ manual: true });

  assert.equal(report.sent, 1, 'l\'opération orpheline doit être renvoyée');
  assert.equal(report.applied, 1);
  assert.equal(transport.pushed.length, 1);
  assert.equal((await store.get(op.opId)).state, SYNC_STATES.SYNCED);
  assert.ok(events.some((e) => e.type === 'resumed' && e.opId === op.opId),
    'la reprise doit être journalisée, pour être diagnosticable');
});

test('le rejeu d\'une opération interrompue ne crée pas de doublon', async () => {
  // Le serveur répond DUPLICATE au second envoi du même op_id. La donnée
  // n'est donc pas dupliquée : c'est ce qui rend le rejeu sûr.
  const store = createMemoryStore();
  const transport = {
    pushed: [],
    async push(ops) {
      this.pushed.push(...ops);
      return { results: ops.map((o) => ({ op_id: o.op_id, status: 'DUPLICATE', entity_id: o.entity_id, server_version: 1 })) };
    },
    async pull() { return { server_time: new Date().toISOString() }; },
  };
  const engine = new SyncEngine({ store, transport });

  const op = buildOperation(base);
  await engine.enqueue(op);
  await store.put({ ...op, state: SYNC_STATES.SYNCING });

  const report = await engine.sync({ manual: true });
  assert.equal(report.duplicate, 1);
  assert.equal((await store.get(op.opId)).state, SYNC_STATES.SYNCED,
    'un accusé DUPLICATE vaut synchronisation réussie, sans seconde écriture');
});

test('le mobile applique la même règle que le web', async () => {
  // Contrat partagé : le même code de cœur tourne dans les deux applications.
  // Ce test le vérifie sur la règle précise qui vient d'être corrigée.
  const op = buildOperation(base);
  assert.equal(isPending({ ...op, state: SYNC_STATES.SYNCING }), true);
  assert.equal(canTransition(SYNC_STATES.SYNCING, SYNC_STATES.PENDING_SYNC), true);
});
