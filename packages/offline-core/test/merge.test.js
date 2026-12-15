import test from 'node:test';
import assert from 'node:assert/strict';
import {
  autoResolve, mergeFields, toRevision, describeResolution,
  RESOLUTION, buildOperation, SYNC_STATES,
} from '../src/index.js';

test('une entité scientifique n\'est jamais résolue automatiquement', () => {
  const r = autoResolve({
    entity: 'inspection_measurements',
    clientOperation: { baseVersion: 1 },
    serverRecord: { version: 1 },
  });
  assert.equal(r.resolution, RESOLUTION.MANUAL);
  assert.match(r.reason, /scientifique/);
});

test('une observation géospatiale n\'est jamais résolue automatiquement', () => {
  const r = autoResolve({
    entity: 'geo_observations',
    clientOperation: { baseVersion: 1 },
    serverRecord: { version: 1 },
  });
  assert.equal(r.resolution, RESOLUTION.MANUAL);
});

test('si le serveur n\'a pas avancé, le client peut repartir', () => {
  const r = autoResolve({
    entity: 'agricultural_records',
    clientOperation: { baseVersion: 3 },
    serverRecord: { version: 3 },
  });
  assert.equal(r.resolution, RESOLUTION.CLIENT);
});

test('une modification concurrente exige un arbitrage', () => {
  const r = autoResolve({
    entity: 'agricultural_records',
    clientOperation: { baseVersion: 1 },
    serverRecord: { version: 2 },
  });
  assert.equal(r.resolution, RESOLUTION.MANUAL);
  assert.match(r.reason, /concurrente/);
});

test('aucune résolution n\'est marquée silencieuse', () => {
  const d = describeResolution({ entity: 'agricultural_records', resolution: RESOLUTION.CLIENT, actor: 'u1' });
  assert.equal(d.silent, false);
  assert.ok(d.decidedAt);
});

test('la fusion ne touche que les champs explicitement choisis', () => {
  const server = { id: 'r1', __entity: 'agricultural_records', name: 'Parcelle', crop: 'mil', notes: 'serveur' };
  const client = { notes: 'client', crop: 'sorgho' };
  const out = mergeFields(server, client, ['notes']);
  assert.equal(out.notes, 'client');
  assert.equal(out.crop, 'mil', 'crop ne devait pas être modifié');
  assert.equal(server.notes, 'serveur', 'l\'objet serveur ne doit pas être muté');
});

test('la fusion refuse d\'écraser une entité scientifique', () => {
  const server = { id: 'm1', __entity: 'inspection_measurements', value: 2.35 };
  const out = mergeFields(server, { value: 9.99 }, ['value']);
  assert.equal(out.value, 2.35, 'une mesure ne peut pas être écrasée par fusion');
});

test('une correction scientifique devient une nouvelle révision du même groupe', () => {
  const original = buildOperation({
    entity: 'inspection_measurements', kind: 'create', entityId: 'mesure-1',
    payload: { mission_id: 'm1', instrument: 'penetro', value: '2.35', unit: 'MPa', revision_group: 'grp-9' },
    userId: 'u1',
  });
  const rev = toRevision(original, { entityId: 'mesure-2', payload: { value: '2.41' } }, 'op-nouvelle');

  assert.equal(rev.kind, 'create', 'une correction est une création, pas une mise à jour');
  assert.equal(rev.payload.revision_group, 'grp-9', 'la révision reste dans le même groupe');
  assert.equal(rev.payload.value, '2.41');
  assert.equal(rev.entityId, 'mesure-2', 'nouvel identifiant, l\'original est préservé');
  assert.equal(rev.opId, 'op-nouvelle');
  assert.equal(rev.state, SYNC_STATES.PENDING_SYNC);
  assert.equal(original.payload.value, '2.35', 'l\'opération d\'origine ne doit pas être mutée');
});

test('toRevision refuse les entités non scientifiques', () => {
  const op = buildOperation({
    entity: 'agricultural_records', kind: 'create', entityId: 'r1',
    payload: { name: 'A' }, userId: 'u1',
  });
  assert.throws(() => toRevision(op, { payload: {} }, 'op-x'), /entités scientifiques/);
});
