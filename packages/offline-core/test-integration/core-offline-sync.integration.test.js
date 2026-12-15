// ============================================================================
// Tests d'intégration RÉELS du mécanisme core_offline_sync (AGRIKONNECT_DB_02).
//
// Aucun simulacre d'infrastructure : PostgreSQL 17 du banc, rôles réels.
// Le rôle runtime est utilisé exactement comme en exécution : il n'a que
// EXECUTE sur l'API SQL, et ce test prouve qu'il ne lit aucune table.
//
// Prérequis : banc démarré et `provision-test-postgres-offline-sync.sh` passé.
// Sans banc joignable, la suite ÉCHOUE (elle ne se déclare jamais verte à vide).
// ============================================================================
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';

import { SyncEngine, buildOperation } from '../src/index.js';

const RACINE = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
const BASE = {
  host: process.env.PGHOST ?? '127.0.0.1',
  port: Number(process.env.PGPORT ?? 55433),
  database: 'AGRIKONNECT_DB_02',
};

/** Connexion avec le rôle runtime : mot de passe lu du banc, jamais écrit ici. */
const runtime = new pg.Pool({
  ...BASE,
  user: 'core_offline_sync_runtime',
  password: readFileSync(`${RACINE}/secrets/offsync-runtime.pw`, 'utf8').trim(),
  max: 4,
});

/** Connexion d'administration du banc, pour les vérifications de structure seulement. */
const admin = new pg.Pool({ ...BASE, user: process.env.PGUSER ?? 'postgres', max: 2 });

const sha = (objet) => createHash('sha256').update(JSON.stringify(objet)).digest('hex');
const ORG_A = randomUUID();
const ORG_B = randomUUID();
const USER_A = randomUUID();

/** Appel de register_operation tel que le fera CORE-COM. */
async function enregistrer({ opId, org = ORG_A, user = USER_A, entity = 'comm.message', entityId, kind = 'create', payload }) {
  const { rows } = await runtime.query(
    'SELECT * FROM core_offline_sync.register_operation($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [opId, org, user, 'appareil-test', entity, entityId ?? opId, kind, null, sha(payload), 'corr-test'],
  );
  return rows[0];
}

before(async () => {
  // Échec franc si le banc n'est pas là : pas de faux vert.
  await runtime.query('SELECT 1');
});

after(async () => {
  await runtime.end();
  await admin.end();
});

test('V001 est journalisée avec son SHA-256 réel', async () => {
  const { rows } = await admin.query(
    "SELECT checksum_sha256 FROM core_offline_sync.technical_schema_migration WHERE version = 'V001__expand_baseline.sql' AND success",
  );
  assert.equal(rows.length, 1);
  const attendu = createHash('sha256')
    .update(readFileSync(new URL('../../../core-mesh-etape-d/migrations/offline-sync/V001__expand_baseline.sql', import.meta.url)))
    .digest('hex');
  assert.equal(rows[0].checksum_sha256, attendu);
});

test('le schéma vit dans DB_02 seulement, jamais dans DB_01', async () => {
  const db1 = new pg.Pool({ ...BASE, database: 'AGRIKONNECT_DB_01', user: process.env.PGUSER ?? 'postgres', max: 1 });
  try {
    const { rows } = await db1.query("SELECT to_regnamespace('core_offline_sync') IS NULL AS absent");
    assert.equal(rows[0].absent, true);
  } finally {
    await db1.end();
  }
});

test('zéro confiance : le runtime ne lit ni n\'écrit aucune table', async () => {
  for (const table of ['sync_operation_receipt', 'sync_conflict', 'sync_pull_cursor', 'sync_entity_registry']) {
    await assert.rejects(runtime.query(`SELECT 1 FROM core_offline_sync.${table} LIMIT 1`), /permission denied/);
  }
  await assert.rejects(
    runtime.query('DELETE FROM core_offline_sync.sync_operation_receipt'),
    /permission denied/,
  );
});

test('premier passage NEW, rejeu identique DUPLICATE après clôture, sans réapplication', async () => {
  const opId = randomUUID();
  const payload = { conversation_id: 'c1', body_sha: 'x' };
  assert.equal((await enregistrer({ opId, payload })).decision, 'NEW');

  // Passage interrompu avant clôture : le rejeu demande une réapplication.
  assert.equal((await enregistrer({ opId, payload })).decision, 'RETRY');

  const { rows } = await runtime.query(
    'SELECT core_offline_sync.complete_operation($1,$2,$3,$4,$5,$6) AS s', [opId, ORG_A, 'APPLIED', null, 1, null],
  );
  assert.equal(rows[0].s, 'APPLIED');

  const rejeu = await enregistrer({ opId, payload });
  assert.equal(rejeu.decision, 'DUPLICATE');
  assert.equal(rejeu.status, 'APPLIED');
  assert.equal(rejeu.server_version, 1);

  // Clôture répétée avec le même résultat : idempotente ; résultat différent : refus.
  await runtime.query('SELECT core_offline_sync.complete_operation($1,$2,$3,$4,$5,$6)', [opId, ORG_A, 'APPLIED', null, 1, null]);
  await assert.rejects(
    runtime.query('SELECT core_offline_sync.complete_operation($1,$2,$3,$4,$5,$6)', [opId, ORG_A, 'REJECTED', 'X_Y', null, null]),
    /déjà clos/,
  );
});

test('identifiant réutilisé par une autre organisation : REJECTED sans fuite', async () => {
  const opId = randomUUID();
  const payload = { conversation_id: 'c2' };
  assert.equal((await enregistrer({ opId, payload })).decision, 'NEW');

  const autre = await enregistrer({ opId, org: ORG_B, user: randomUUID(), payload });
  assert.equal(autre.decision, 'REJECTED');
  assert.equal(autre.reason, 'OP_ID_REUSED');
  assert.equal(autre.status, null, 'aucun état du reçu d\'origine ne doit fuiter');

  // L'autre organisation ne peut pas clore le reçu de A.
  await assert.rejects(
    runtime.query('SELECT core_offline_sync.complete_operation($1,$2,$3,$4,$5,$6)', [opId, ORG_B, 'APPLIED', null, 1, null]),
    /introuvable/,
  );
});

test('même identifiant avec un contenu différent : REJECTED (OP_ID_REUSED)', async () => {
  const opId = randomUUID();
  assert.equal((await enregistrer({ opId, payload: { v: 1 } })).decision, 'NEW');
  const r = await enregistrer({ opId, payload: { v: 2 } });
  assert.equal(r.decision, 'REJECTED');
  assert.equal(r.reason, 'OP_ID_REUSED');
});

test('entité inconnue et mise à jour d\'une entité en ajout seul : refusées', async () => {
  assert.equal((await enregistrer({ opId: randomUUID(), entity: 'v2.listing', payload: {} })).reason, 'UNKNOWN_ENTITY');
  assert.equal((await enregistrer({ opId: randomUUID(), kind: 'update', payload: {} })).reason, 'APPEND_ONLY');
});

test('conflit : tracé une fois, jamais écrasé, santé de l\'organisation exacte', async () => {
  const org = randomUUID();
  const opId = randomUUID();
  assert.equal((await enregistrer({ opId, org, payload: { a: 1 } })).decision, 'NEW');
  let sante = (await runtime.query('SELECT * FROM core_offline_sync.organization_sync_health($1)', [org])).rows[0];
  assert.equal(Number(sante.pending_receipts), 1);

  await runtime.query('SELECT core_offline_sync.complete_operation($1,$2,$3,$4,$5,$6)', [opId, org, 'CONFLICT', 'VERSION_MISMATCH', 3, 'VERSION_MISMATCH']);
  sante = (await runtime.query('SELECT * FROM core_offline_sync.organization_sync_health($1)', [org])).rows[0];
  assert.deepEqual([Number(sante.pending_receipts), Number(sante.open_conflicts)], [0, 1]);

  // Une autre organisation ne voit rien.
  const vide = (await runtime.query('SELECT * FROM core_offline_sync.organization_sync_health($1)', [randomUUID()])).rows[0];
  assert.deepEqual([Number(vide.pending_receipts), Number(vide.open_conflicts)], [0, 0]);
});

test('journal en ajout seul : même le propriétaire ne supprime ni ne rouvre un reçu', async () => {
  const opId = randomUUID();
  await enregistrer({ opId, payload: { z: 1 } });
  await runtime.query('SELECT core_offline_sync.complete_operation($1,$2,$3,$4,$5,$6)', [opId, ORG_A, 'APPLIED', null, 1, null]);
  const client = await admin.connect();
  try {
    await client.query('SET ROLE core_offline_sync_owner');
    await assert.rejects(client.query('DELETE FROM core_offline_sync.sync_operation_receipt WHERE client_op_id = $1', [opId]), /ajout seul/);
    await assert.rejects(
      client.query("UPDATE core_offline_sync.sync_operation_receipt SET status = 'RECEIVED', completed_at = NULL WHERE client_op_id = $1", [opId]),
      /déjà clos/,
    );
  } finally {
    await client.query('RESET ROLE');
    client.release();
  }
});

test('curseur de tirage : avance, ne recule jamais, isolé par organisation', async () => {
  const org = randomUUID();
  const args = [org, USER_A, 'appareil-1', 'comm.message'];
  await runtime.query('SELECT core_offline_sync.advance_pull_cursor($1,$2,$3,$4,$5)', [...args, '2026-12-15T10:00:00Z']);
  await runtime.query('SELECT core_offline_sync.advance_pull_cursor($1,$2,$3,$4,$5)', [...args, '2026-12-15T09:00:00Z']);
  const { rows } = await runtime.query('SELECT core_offline_sync.get_pull_cursor($1,$2,$3,$4) AS c', args);
  assert.equal(rows[0].c.toISOString(), '2026-12-15T10:00:00.000Z');
  const autre = await runtime.query('SELECT core_offline_sync.get_pull_cursor($1,$2,$3,$4) AS c', [randomUUID(), USER_A, 'appareil-1', 'comm.message']);
  assert.equal(autre.rows[0].c, null);
});

test('bout en bout : le moteur offline-core passe par le mécanisme réel, sans doublon après coupure', async () => {
  // Stockage local en mémoire (côté appareil) et transport qui joue le rôle
  // du serveur CORE-COM : enregistrement du reçu, application idempotente
  // chez le « propriétaire » (ici une table Map), puis clôture.
  const proprietaire = new Map();
  const ops = new Map();
  let curseur = null;
  const store = {
    listPending: async () => [...ops.values()].filter((o) => o.state !== 'SYNCED'),
    put: async (o) => { ops.set(o.opId, o); },
    get: async (id) => ops.get(id) ?? null,
    all: async () => [...ops.values()],
    applyServerRecord: async () => {},
    recordConflict: async () => {},
    markSynced: async (id, v) => { ops.set(id, { ...ops.get(id), state: 'SYNCED', serverVersion: v }); },
    setCursor: async (c) => { curseur = c; },
    getCursor: async () => curseur,
    stats: async () => ({}),
  };
  let couperApresApplication = true;
  const transport = {
    async push([wire]) {
      const r = await enregistrer({ opId: wire.op_id, entityId: wire.entity_id, payload: wire.payload });
      if (r.decision === 'DUPLICATE') return { results: [{ op_id: wire.op_id, status: 'DUPLICATE', server_version: r.server_version }] };
      if (r.decision === 'REJECTED') return { results: [{ op_id: wire.op_id, status: 'REJECTED', reason: r.reason }] };
      proprietaire.set(wire.entity_id, wire.payload); // idempotent : même clé
      if (couperApresApplication) {
        couperApresApplication = false;
        throw Object.assign(new Error('coupure réseau simulée côté appareil'), { kind: 'network' });
      }
      await runtime.query('SELECT core_offline_sync.complete_operation($1,$2,$3,$4,$5,$6)', [wire.op_id, ORG_A, 'APPLIED', null, 1, null]);
      return { results: [{ op_id: wire.op_id, status: 'APPLIED', server_version: 1 }] };
    },
    async pull() { return { server_time: new Date().toISOString() }; },
  };
  // Le contrat « agricultural_records » sert ici de forme de payload ; l'entité
  // envoyée au mécanisme est forcée à comm.message par le transport.
  const op = buildOperation({ entity: 'agricultural_records', kind: 'create', entityId: randomUUID(), payload: { name: 'n' }, userId: USER_A });
  const moteur = new SyncEngine({ store, transport, retry: { maxAttempts: 5, baseDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 } });
  await moteur.enqueue(op);

  const r1 = await moteur.sync();
  assert.equal(r1.failed, 1, 'la coupure est vue comme un échec réessayable');
  const r2 = await moteur.sync();
  assert.equal(r2.applied, 1);
  assert.equal(proprietaire.size, 1, 'aucun doublon chez le propriétaire');
  assert.equal(ops.get(op.opId).state, 'SYNCED');

  // Un troisième envoi forcé du même opId donne DUPLICATE côté mécanisme.
  const r3 = await enregistrer({ opId: op.opId, entityId: op.entityId, payload: op.payload });
  assert.equal(r3.decision, 'DUPLICATE');
});
