import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOperation, newOpId, toWire, isScientific, isPending, ContractError, SYNC_STATES } from '../src/index.js';

const base = {
  entity: 'agricultural_records',
  kind: 'create',
  entityId: 'rec-1',
  payload: { name: 'Parcelle A', crop: 'mil' },
  userId: 'user-1',
  deviceId: 'dev-A',
};

test('une opération naît LOCAL_ONLY, jamais SYNCED', () => {
  const op = buildOperation(base);
  assert.equal(op.state, SYNC_STATES.LOCAL_ONLY,
    'aucune donnée ne peut être déclarée synchronisée avant réponse du serveur');
  assert.equal(op.attempts, 0);
  assert.equal(op.serverVersion, null);
  assert.equal(op.syncedAt, null);
});

test('chaque opération porte un identifiant unique', () => {
  const ids = new Set();
  for (let i = 0; i < 5000; i++) ids.add(newOpId());
  assert.equal(ids.size, 5000, 'collision d\'identifiants détectée');
});

test('l\'identifiant est un UUID v4 valide', () => {
  const re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  for (let i = 0; i < 200; i++) assert.match(newOpId(), re);
});

test('l\'identifiant reste unique entre appareils qui n\'ont jamais communiqué', () => {
  // Deux appareils au même instant, aléas différents (repli sans crypto).
  let n = 0;
  const a = newOpId(() => ((n++ * 7919) % 1000) / 1000);
  const b = newOpId(() => ((n++ * 104729) % 1000) / 1000);
  assert.notEqual(a, b);
});

test('l\'opération trace l\'utilisateur et l\'appareil d\'origine', () => {
  const op = buildOperation({ ...base, deviceId: 'tel-awa-01', userId: 'u-42' });
  assert.equal(op.userId, 'u-42');
  assert.equal(op.deviceId, 'tel-awa-01');
  assert.ok(op.createdAt, 'horodatage obligatoire');
  assert.match(op.createdAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('une mise à jour sans version de base est refusée', () => {
  assert.throws(
    () => buildOperation({ ...base, kind: 'update', baseVersion: null }),
    /baseVersion est obligatoire/,
  );
});

test('une mise à jour d\'une entité scientifique est refusée à la construction', () => {
  assert.throws(
    () => buildOperation({
      entity: 'inspection_measurements', kind: 'update', entityId: 'm-1',
      baseVersion: 1, userId: 'u', payload: {},
    }),
    /ajout seul/,
  );
});

test('les valeurs par défaut sont intégrées au payload de l\'opération', () => {
  const op = buildOperation({ ...base, entity: 'reports', payload: { title: 'R1' } });
  assert.equal(op.payload.status, 'draft');
  assert.equal(op.payload.report_type, 'inspection');
});

test('un payload invalide ne devient jamais une opération', () => {
  assert.throws(
    () => buildOperation({ ...base, payload: { crop: 'mil' } }),
    ContractError,
  );
  assert.throws(
    () => buildOperation({ ...base, payload: { name: 'A', pirate: true } }),
    /champ inconnu: pirate/,
  );
});

test('une opération sans auteur est refusée (traçabilité)', () => {
  assert.throws(() => buildOperation({ ...base, userId: null }), /userId obligatoire/);
});

test('la forme réseau est en snake_case, comme le backend', () => {
  const op = buildOperation({ ...base, kind: 'create', baseVersion: null });
  const w = toWire(op);
  assert.deepEqual(Object.keys(w).sort(), [
    'base_version', 'device_id', 'entity', 'entity_id', 'kind', 'op_id', 'payload',
  ]);
  assert.equal(w.op_id, op.opId);
  assert.equal(w.base_version, null);
});

test('isScientific distingue les entités protégées', () => {
  assert.equal(isScientific('inspection_measurements'), true);
  assert.equal(isScientific('geo_observations'), true);
  assert.equal(isScientific('agricultural_records'), false);
  assert.equal(isScientific('inexistante'), false);
});

test('isPending couvre LOCAL_ONLY, PENDING_SYNC, SYNC_FAILED et SYNCING', () => {
  // SYNCING a été ajouté après la découverte d'un défaut réel : une opération
  // laissée en cours d'envoi (application fermée pendant une synchronisation)
  // devenait invisible et n'était plus jamais reprise. Voir
  // test/reprise-interrompue.test.js pour la démonstration complète.
  for (const s of ['LOCAL_ONLY', 'PENDING_SYNC', 'SYNC_FAILED', 'SYNCING']) {
    assert.equal(isPending({ state: s }), true, s);
  }
  // Seuls les états terminaux sont hors file.
  for (const s of ['SYNCED', 'CONFLICT']) {
    assert.equal(isPending({ state: s }), false, s);
  }
});
