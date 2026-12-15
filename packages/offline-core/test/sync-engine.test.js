import test from 'node:test';
import assert from 'node:assert/strict';
import { SyncEngine, buildOperation, SYNC_STATES } from '../src/index.js';
import { createMemoryStore } from './memory-store.js';

// --- Transport de test : simule le réseau, pas l'infrastructure -------------
function createTransport() {
  const calls = [];
  const behaviour = { push: () => ({ results: [] }), pull: () => ({ server_time: new Date().toISOString() }), fail: null };
  return {
    calls,
    behaviour,
    async push(ops) {
      calls.push({ type: 'push', ops });
      if (behaviour.fail) throw behaviour.fail;
      return behaviour.push(ops);
    },
    async pull(since) {
      calls.push({ type: 'pull', since });
      if (behaviour.fail) throw behaviour.fail;
      return behaviour.pull(since);
    },
  };
}

const mk = (patch = {}) => buildOperation({
  entity: 'agricultural_records', kind: 'create', entityId: 'rec-1',
  payload: { name: 'Parcelle' }, userId: 'u1', deviceId: 'dev-A', ...patch,
});

const mkEngine = (store, transport, extra = {}) =>
  new SyncEngine({ store, transport, onEvent: () => {}, ...extra });

test('une opération remonte de LOCAL_ONLY à SYNCED', async () => {
  const store = createMemoryStore();
  const transport = createTransport();
  transport.behaviour.push = (ops) => ({
    results: [{ op_id: ops[0].op_id, status: 'APPLIED', server_version: 1 }],
  });
  const engine = mkEngine(store, transport);

  const op = mk();
  await engine.enqueue(op);
  assert.equal((await store.get(op.opId)).state, SYNC_STATES.PENDING_SYNC);

  const report = await engine.sync();
  const after = await store.get(op.opId);

  assert.equal(after.state, SYNC_STATES.SYNCED);
  assert.equal(after.serverVersion, 1);
  assert.equal(report.applied, 1);
  assert.equal(report.sent, 1);
});

test('un rejeu (coupure après envoi) devient DUPLICATE et non un doublon', async () => {
  const store = createMemoryStore();
  const transport = createTransport();
  transport.behaviour.push = (ops) => ({
    results: [{ op_id: ops[0].op_id, status: 'DUPLICATE', reason: 'APPLIED', server_version: 1 }],
  });
  const engine = mkEngine(store, transport);
  const op = mk({ opId: 'op-fixe' });
  await engine.enqueue(op);
  const report = await engine.sync();
  assert.equal(report.duplicate, 1);
  assert.equal((await store.get('op-fixe')).state, SYNC_STATES.SYNCED);
  assert.equal((await store.stats()).pending, 0);
});

test('une coupure réseau laisse l\'opération en échec, jamais en succès', async () => {
  const store = createMemoryStore();
  const transport = createTransport();
  const err = Object.assign(new Error('ENOTFOUND'), { kind: 'network' });
  transport.behaviour.fail = err;
  const engine = mkEngine(store, transport);

  const op = mk();
  await engine.enqueue(op);
  const report = await engine.sync();

  const after = await store.get(op.opId);
  assert.equal(after.state, SYNC_STATES.SYNC_FAILED,
    'après une coupure, aucune donnée ne doit être marquée synchronisée');
  assert.equal(after.attempts, 1);
  assert.match(after.lastError.message, /ENOTFOUND/);
  assert.equal(report.failed, 1);
});

test('après retour du réseau, l\'opération en échec repart et aboutit', async () => {
  const store = createMemoryStore();
  const transport = createTransport();
  const err = Object.assign(new Error('réseau coupé'), { kind: 'network' });
  transport.behaviour.fail = err;
  const engine = mkEngine(store, transport);

  const op = mk();
  await engine.enqueue(op);
  await engine.sync();
  assert.equal((await store.get(op.opId)).state, SYNC_STATES.SYNC_FAILED);

  // Le réseau revient.
  transport.behaviour.fail = null;
  transport.behaviour.push = (ops) => ({
    results: [{ op_id: ops[0].op_id, status: 'APPLIED', server_version: 1 }],
  });
  await engine.sync();

  assert.equal((await store.get(op.opId)).state, SYNC_STATES.SYNCED,
    'la reprise doit aboutir sans intervention');
});

test('un conflit de version aboutit à CONFLICT avec la trace des deux versions', async () => {
  const store = createMemoryStore();
  const transport = createTransport();
  transport.behaviour.push = (ops) => ({
    results: [{
      op_id: ops[0].op_id, status: 'CONFLICT', reason: 'VERSION_MISMATCH',
      base_version: 1, server_version: 2, server_payload: { id: 'rec-1', version: 2, crop: 'mil' },
    }],
  });
  const engine = mkEngine(store, transport);

  const op = buildOperation({
    entity: 'agricultural_records', kind: 'update', entityId: 'rec-1',
    baseVersion: 1, payload: { name: 'Parcelle', notes: 'local' }, userId: 'u1', deviceId: 'dev-B',
  });
  await engine.enqueue(op);
  const report = await engine.sync();

  assert.equal((await store.get(op.opId)).state, SYNC_STATES.CONFLICT);
  assert.equal(report.conflicts, 1);
  assert.equal(store._conflicts.length, 1);
  assert.equal(store._conflicts[0].reason, 'VERSION_MISMATCH');
  assert.equal(store._conflicts[0].serverVersion, 2);
  assert.equal(store._conflicts[0].requiresHumanDecision, true);
});

test('un refus scientifique est tracé et exige une décision humaine', async () => {
  const store = createMemoryStore();
  const transport = createTransport();
  transport.behaviour.push = (ops) => ({
    results: [{ op_id: ops[0].op_id, status: 'REJECTED', reason: 'SCIENTIFIC_IMMUTABLE' }],
  });
  const engine = mkEngine(store, transport);

  const op = buildOperation({
    entity: 'inspection_measurements', kind: 'create', entityId: 'mes-1',
    payload: { mission_id: 'm1', instrument: 'penetro', value: '2.3', unit: 'MPa' },
    userId: 'u1', deviceId: 'dev-A',
  });
  await engine.enqueue(op);
  await engine.sync();

  assert.equal((await store.get(op.opId)).state, SYNC_STATES.CONFLICT);
  assert.equal(store._conflicts[0].requiresHumanDecision, true);
  assert.match(store._conflicts[0].reason, /SCIENTIFIC_IMMUTABLE/);
});

test('le tirage importe les données serveur et avance le curseur', async () => {
  const store = createMemoryStore();
  const transport = createTransport();
  transport.behaviour.pull = () => ({
    server_time: '2026-12-12T10:00:00.000Z',
    agricultural_records: [{ id: 'rec-9', name: 'Parcelle serveur', version: 3 }],
    inspection_measurements: [],
  });
  const engine = mkEngine(store, transport);
  const report = await engine.sync();

  assert.equal(report.pulled, 1);
  assert.equal(await store.getCursor(), '2026-12-12T10:00:00.000Z');
  assert.equal(store._records.get('agricultural_records:rec-9').name, 'Parcelle serveur');
});

test('deux synchronisations simultanées : la seconde est ignorée', async () => {
  const store = createMemoryStore();
  const transport = createTransport();
  let release;
  const gate = new Promise((r) => { release = r; });
  transport.push = async (ops) => {
    await gate;
    return { results: [{ op_id: ops[0].op_id, status: 'APPLIED', server_version: 1 }] };
  };
  const engine = mkEngine(store, transport);
  await engine.enqueue(mk());

  const first = engine.sync();
  const second = await engine.sync();
  assert.equal(second.skipped, true);
  release();
  await first;
});

test('une coupure pendant la synchronisation préserve les opérations suivantes', async () => {
  const store = createMemoryStore();
  const transport = createTransport();
  let n = 0;
  transport.push = async (ops) => {
    n++;
    if (n === 2) throw Object.assign(new Error('coupure'), { kind: 'network' });
    return { results: [{ op_id: ops[0].op_id, status: 'APPLIED', server_version: 1 }] };
  };
  const engine = mkEngine(store, transport);

  const a = mk({ entityId: 'rec-a', opId: 'op-a', createdAt: '2026-12-12T08:00:00Z' });
  const b = mk({ entityId: 'rec-b', opId: 'op-b', createdAt: '2026-12-12T08:01:00Z' });
  const c = mk({ entityId: 'rec-c', opId: 'op-c', createdAt: '2026-12-12T08:02:00Z' });
  await engine.enqueue(a);
  await engine.enqueue(b);
  await engine.enqueue(c);

  await engine.sync();
  const states = await Promise.all(['op-a', 'op-b', 'op-c'].map(async (id) => (await store.get(id)).state));

  assert.equal(states[0], SYNC_STATES.SYNCED, 'a : doit être passé avant la coupure');
  assert.equal(states[1], SYNC_STATES.SYNC_FAILED, 'b : la coupure l\'a interrompu');
  assert.equal(states[2], SYNC_STATES.SYNCED, 'c : doit être traité après reprise');
});

test('les opérations partent dans l\'ordre de saisie', async () => {
  const store = createMemoryStore();
  const transport = createTransport();
  const order = [];
  transport.push = async (ops) => {
    order.push(ops[0].entity_id);
    return { results: [{ op_id: ops[0].op_id, status: 'APPLIED', server_version: 1 }] };
  };
  const engine = mkEngine(store, transport);
  await engine.enqueue(mk({ entityId: 'z', opId: 'op-z', createdAt: '2026-12-12T09:00:00Z' }));
  await engine.enqueue(mk({ entityId: 'a', opId: 'op-a', createdAt: '2026-12-12T08:00:00Z' }));
  await engine.enqueue(mk({ entityId: 'm', opId: 'op-m', createdAt: '2026-12-12T08:30:00Z' }));

  await engine.sync();
  assert.deepEqual(order, ['a', 'm', 'z'], 'l\'ordre chronologique doit être respecté');
});

test('une transition d\'état interdite lève', async () => {
  const store = createMemoryStore();
  const engine = mkEngine(store, createTransport());
  const op = { ...mk(), state: SYNC_STATES.SYNCED };
  await store.put(op);
  await assert.rejects(
    () => engine.transition(op, SYNC_STATES.SYNCING),
    /transition interdite/,
  );
});

test('une opération peut être remise en file après résolution', async () => {
  const store = createMemoryStore();
  const engine = mkEngine(store, createTransport());
  const op = { ...mk(), state: SYNC_STATES.CONFLICT, attempts: 3 };
  await store.put(op);

  await engine.requeue(op.opId, { payload: { name: 'Corrigée' } });
  const after = await store.get(op.opId);
  assert.equal(after.state, SYNC_STATES.PENDING_SYNC);
  assert.equal(after.attempts, 0);
  assert.equal(after.payload.name, 'Corrigée');
});
