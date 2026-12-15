import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SYNC_STATES, SYNC_STATE_VALUES, canTransition, ENTITIES, ENTITY_NAMES,
  AREAS, OFFLINE_MANIFEST, STRATEGY, validatePayload, withDefaults, ContractError,
} from '../src/index.js';

test('les 6 états de synchronisation sont exactement ceux du cahier des charges', () => {
  assert.deepEqual([...SYNC_STATE_VALUES].sort(), [
    'CONFLICT', 'LOCAL_ONLY', 'PENDING_SYNC', 'SYNCED', 'SYNCING', 'SYNC_FAILED',
  ]);
  assert.equal(SYNC_STATE_VALUES.length, 6);
});

test('aucun autre état ne peut être introduit', () => {
  const forbidden = ['OFFLINE', 'QUEUED', 'DONE', 'ERROR', 'PENDING'];
  for (const f of forbidden) {
    assert.equal(SYNC_STATE_VALUES.includes(f), false, `${f} ne doit pas exister`);
  }
});

test('transitions autorisées seulement', () => {
  assert.equal(canTransition(SYNC_STATES.LOCAL_ONLY, SYNC_STATES.PENDING_SYNC), true);
  assert.equal(canTransition(SYNC_STATES.PENDING_SYNC, SYNC_STATES.SYNCING), true);
  assert.equal(canTransition(SYNC_STATES.SYNCING, SYNC_STATES.SYNCED), true);
  assert.equal(canTransition(SYNC_STATES.SYNCING, SYNC_STATES.SYNC_FAILED), true);
  assert.equal(canTransition(SYNC_STATES.SYNC_FAILED, SYNC_STATES.CONFLICT), true);
  assert.equal(canTransition(SYNC_STATES.CONFLICT, SYNC_STATES.SYNCED), true);
  // Interdits
  assert.equal(canTransition(SYNC_STATES.LOCAL_ONLY, SYNC_STATES.SYNCED), false,
    'on ne peut pas sauter directement à SYNCED sans passer par le serveur');
  assert.equal(canTransition(SYNC_STATES.SYNCED, SYNC_STATES.SYNCING), false);
  assert.equal(canTransition(SYNC_STATES.CONFLICT, SYNC_STATES.SYNCING), false);
});

test('les 8 entités couvrent les 6 areas du cahier des charges et la communication', () => {
  assert.equal(ENTITY_NAMES.length, 8);
  const covered = new Set();
  for (const def of Object.values(ENTITIES)) covered.add(def.area);
  assert.deepEqual([...covered].sort(), [
    'academia', 'agriculture', 'communication', 'geospatial', 'inspection', 'reports',
  ]);

  // users n'a pas d'entité métier : c'est la session, gérée à part.
  assert.equal(AREAS.users.entities.length, 0);
  assert.equal(Object.keys(AREAS).length, 7);
});

test('COMP-05 : le message est en ajout seul, contrat fermé, conversation obligatoire', () => {
  assert.equal(ENTITIES['comm.message'].strategy, STRATEGY.APPEND);
  assert.equal(validatePayload('comm.message', withDefaults('comm.message', { conversation_id: 'c1', body: 'Bonjour' })).ok, true);
  assert.equal(validatePayload('comm.message', { body: 'sans fil' }).ok, false);
  assert.equal(validatePayload('comm.message', { conversation_id: 'c1', phone: '+243' }).ok, false);
  assert.deepEqual(withDefaults('comm.message', { conversation_id: 'c1' }).attachments, []);
});

test('les mesures et observations géospatiales sont en ajout seul', () => {
  assert.equal(ENTITIES.inspection_measurements.strategy, STRATEGY.APPEND);
  assert.equal(ENTITIES.geo_observations.strategy, STRATEGY.APPEND);
  assert.equal(ENTITIES.agricultural_records.strategy, STRATEGY.VERSIONED);
  assert.equal(ENTITIES.inspection_missions.strategy, STRATEGY.VERSIONED);
  assert.equal(ENTITIES.academic_documents.strategy, STRATEGY.VERSIONED);
  assert.equal(ENTITIES.reports.strategy, STRATEGY.VERSIONED);
});

test('un champ inconnu est rejeté', () => {
  const r = validatePayload('agricultural_records', { name: 'A', champInventé: 1 });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(), /champ inconnu: champInventé/);
});

test('un champ requis manquant est rejeté', () => {
  const r = validatePayload('agricultural_records', { crop: 'mil' });
  assert.equal(r.ok, false);
  assert.match(r.errors.join(), /requis manquant: name/);
});

test('un payload valide passe', () => {
  const r = validatePayload('inspection_measurements', {
    mission_id: 'm1', instrument: 'penetrometre', value: '2.3', unit: 'MPa',
  });
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
});

test('les valeurs par défaut sont appliquées sans muter l\'entrée', () => {
  const input = { title: 'Rapport A' };
  const out = withDefaults('reports', input);
  assert.equal(out.status, 'draft');
  assert.equal(out.report_type, 'inspection');
  assert.equal(out.title, 'Rapport A');
  assert.deepEqual(input, { title: 'Rapport A' }, 'l\'entrée ne doit pas être mutée');
});

test('une entité inconnue est refusée', () => {
  assert.throws(() => withDefaults('clients', {}), ContractError);
});

test('le manifeste hors-ligne déclare le téléchargement sélectif', () => {
  assert.equal(OFFLINE_MANIFEST.areas.geospatial.mapTiles, true);
  assert.equal(OFFLINE_MANIFEST.areas.geospatial.maxBytes > 0, true);
  assert.equal(OFFLINE_MANIFEST.areas.academia.documents, true);
  assert.equal(OFFLINE_MANIFEST.areas.users.session, true);
});

test('chaque entité possède un libellé, une stratégie et des champs', () => {
  for (const [name, def] of Object.entries(ENTITIES)) {
    assert.ok(def.label, `${name} sans libellé`);
    assert.ok([STRATEGY.APPEND, STRATEGY.VERSIONED].includes(def.strategy), `${name} stratégie invalide`);
    assert.ok(Array.isArray(def.fields) && def.fields.length > 0, `${name} sans champs`);
    assert.ok(Array.isArray(def.required), `${name} sans liste de champs requis`);
  }
});
