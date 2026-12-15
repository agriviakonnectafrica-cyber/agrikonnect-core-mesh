// ============================================================================
// Isolation STRICTE entre core_communication (messagerie COMP-05) et
// core_offline_sync (mécanisme hors-ligne), tous deux dans AGRIKONNECT_DB_02.
//
// Décision du fondateur (2026-12-15) : rôles distincts, aucun droit croisé,
// aucune clé étrangère, aucune vue ni fonction qui joindrait les deux schémas.
// Preuves sur le PostgreSQL réel du banc, avec les vrais rôles runtime.
// ============================================================================
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import pg from 'pg';

const RACINE = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
const BASE = { host: process.env.PGHOST ?? '127.0.0.1', port: Number(process.env.PGPORT ?? 55433) };
const mdp = (n) => readFileSync(`${RACINE}/secrets/${n}.pw`, 'utf8').trim();

const commRuntime = new pg.Pool({ ...BASE, database: 'AGRIKONNECT_DB_02', user: 'core_communication_runtime', password: mdp('comm-runtime'), max: 1 });
const syncRuntime = new pg.Pool({ ...BASE, database: 'AGRIKONNECT_DB_02', user: 'core_offline_sync_runtime', password: mdp('offsync-runtime'), max: 1 });
const admin = new pg.Pool({ ...BASE, database: 'AGRIKONNECT_DB_02', user: process.env.PGUSER ?? 'postgres', max: 1 });

after(async () => { await Promise.all([commRuntime.end(), syncRuntime.end(), admin.end()]); });

test('les deux schémas existent dans DB_02 et dans aucune autre base CORE-MESH', async () => {
  const { rows } = await admin.query(
    "SELECT nspname FROM pg_namespace WHERE nspname IN ('core_communication','core_offline_sync') ORDER BY 1");
  assert.deepEqual(rows.map((r) => r.nspname), ['core_communication', 'core_offline_sync']);
  for (const base of ['AGRIKONNECT_DB_01', 'AGRIKONNECT_DB_OBS']) {
    const autre = new pg.Pool({ ...BASE, database: base, user: process.env.PGUSER ?? 'postgres', max: 1 });
    try {
      const r = await autre.query("SELECT count(*)::int AS n FROM pg_namespace WHERE nspname IN ('core_communication','core_offline_sync')");
      assert.equal(r.rows[0].n, 0, `aucun des deux schémas dans ${base}`);
    } finally {
      await autre.end();
    }
  }
});

test('runtime messagerie : aucun accès au mécanisme hors-ligne', async () => {
  const { rows } = await commRuntime.query("SELECT has_schema_privilege('core_offline_sync','USAGE') AS usage");
  assert.equal(rows[0].usage, false);
  // Le refus tombe dès le schéma : la fonction n'est même pas résolue.
  await assert.rejects(
    commRuntime.query("SELECT * FROM core_offline_sync.register_operation(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),NULL,'comm.message','x','create',NULL,repeat('a',64),NULL)"),
    /permission denied for schema core_offline_sync/,
  );
  await assert.rejects(commRuntime.query('SELECT 1 FROM core_offline_sync.sync_operation_receipt LIMIT 1'), /permission denied/);
});

test('runtime mécanisme : aucun accès aux tables de messagerie', async () => {
  const { rows } = await syncRuntime.query("SELECT has_schema_privilege('core_communication','USAGE') AS usage");
  assert.equal(rows[0].usage, false);
  await assert.rejects(syncRuntime.query('SELECT 1 FROM core_communication.messages LIMIT 1'), /permission denied/);
});

test('aucune clé étrangère entre les deux schémas, dans un sens comme dans l’autre', async () => {
  const { rows } = await admin.query(`
    SELECT count(*)::int AS n FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
      JOIN pg_class r ON r.oid = c.confrelid JOIN pg_namespace rn ON rn.oid = r.relnamespace
     WHERE c.contype = 'f' AND n.nspname <> rn.nspname
       AND n.nspname IN ('core_communication','core_offline_sync')`);
  assert.equal(rows[0].n, 0);
});

test('aucune vue ni fonction qui joindrait les deux schémas', async () => {
  const vues = await admin.query(`
    SELECT count(*)::int AS n FROM pg_views
     WHERE (schemaname = 'core_communication' AND definition ILIKE '%core_offline_sync%')
        OR (schemaname = 'core_offline_sync' AND definition ILIKE '%core_communication%')`);
  assert.equal(vues.rows[0].n, 0);
  const fonctions = await admin.query(`
    SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE (n.nspname = 'core_communication' AND p.prosrc ILIKE '%core_offline_sync%')
        OR (n.nspname = 'core_offline_sync' AND p.prosrc ILIKE '%core_communication%')`);
  assert.equal(fonctions.rows[0].n, 0);
});

test('rôles distincts, sans appartenance croisée ni contournement de RLS', async () => {
  const { rows } = await admin.query(`
    SELECT count(*)::int AS n FROM pg_auth_members m
      JOIN pg_roles a ON a.oid = m.roleid JOIN pg_roles b ON b.oid = m.member
     WHERE (a.rolname LIKE 'core_communication_%' AND b.rolname LIKE 'core_offline_sync_%')
        OR (a.rolname LIKE 'core_offline_sync_%' AND b.rolname LIKE 'core_communication_%')`);
  assert.equal(rows[0].n, 0);
  const bypass = await admin.query(
    "SELECT count(*)::int AS n FROM pg_roles WHERE rolname LIKE 'core_communication_%' AND (rolbypassrls OR rolsuper)");
  assert.equal(bypass.rows[0].n, 0);
});
