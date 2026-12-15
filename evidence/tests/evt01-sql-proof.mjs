/**
 * Preuve SQL CORE-EVT-01 sur AGRIKONNECT_DB_02 / core_event_registry.
 *
 * Vérifie les garanties que seul le moteur PostgreSQL peut attester :
 *   - isolation du schéma et privilèges du rôle applicatif ;
 *   - absence de DELETE métier ;
 *   - intégrité référentielle de l'Outbox (aucune ligne orpheline) ;
 *   - enveloppe v1 + corrélation systématique ;
 *   - contraintes de paternité V005 réellement présentes ;
 *   - trigger d'immuabilité armé sur le contenu publié.
 *
 * Lecture seule : ce script n'écrit rien en base.
 * Usage : node evidence/tests/evt01-sql-proof.mjs
 */
const TEST_ROOT = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
const fs = await import('node:fs');

const runtime = JSON.parse(fs.readFileSync(`${TEST_ROOT}/runtime-core-evt-01.json`, 'utf8'));
const passwords = JSON.parse(fs.readFileSync(`${TEST_ROOT}/secrets/evt-01-db-passwords.json`, 'utf8'));
const pg = await import('/home/user/AGRIKONNECT/CORE-MESH/node_modules/pg/lib/index.js');
const { Client } = pg.default ?? pg;

// Connexion avec le rôle APPLICATIF (pas le superutilisateur) : on prouve ainsi
// les privilèges réellement accordés au service.
const role = runtime.database.user;
const password = passwords['runtime'];
const client = new Client({
  host: runtime.database.host,
  port: runtime.database.port,
  database: runtime.database.database,
  user: role,
  password
});
await client.connect();

const checks = [];
function check(label, ok, detail = '') {
  checks.push({ label, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
}

const q = async (sql, params = []) => (await client.query(sql, params)).rows;

check('Connecté en rôle applicatif sur AGRIKONNECT_DB_02',
  (await q('SELECT current_database() AS d, current_user AS u'))[0].d === 'AGRIKONNECT_DB_02', role);

// --- Isolation -----------------------------------------------------------
const tables = await q(`
  SELECT table_schema, count(*)::int AS n
    FROM information_schema.tables
   WHERE table_name IN ('event_definition','event_schema_version','event_producer_registration',
                        'event_consumer_registration','technical_outbox_event','technical_idempotency_record')
   GROUP BY table_schema`);
check('Les 6 tables métier vivent uniquement dans core_event_registry',
  tables.length === 1 && tables[0].table_schema === 'core_event_registry' && tables[0].n === 6,
  JSON.stringify(tables));

const outside = await q(`
  SELECT count(*)::int AS n FROM information_schema.table_privileges
   WHERE grantee LIKE $1 AND table_schema <> 'core_event_registry'`, [`${role}%`]);
check('Aucun privilège accordé hors du schéma du service', outside[0].n === 0, `${outside[0].n} privilège(s)`);

const privileges = await q(`
  SELECT privilege_type FROM information_schema.table_privileges
   WHERE grantee LIKE $1 AND table_name='event_schema_version' ORDER BY privilege_type`, [`${role}%`]);
const types = privileges.map((row) => row.privilege_type);
check('Aucun DELETE métier accordé', !types.includes('DELETE'), types.join(','));
check('SELECT/INSERT/UPDATE accordés', ['SELECT', 'INSERT', 'UPDATE'].every((p) => types.includes(p)), types.join(','));

const searchPath = await q(`SELECT current_setting('search_path') AS s`);
check('search_path épinglé sur le schéma du service',
  searchPath[0].s.includes('core_event_registry') && !searchPath[0].s.startsWith('"$user", public'),
  searchPath[0].s);

// --- Contraintes de paternité (V005) -------------------------------------
const constraints = await q(`
  SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
   WHERE conrelid = 'core_event_registry.event_schema_version'::regclass
     AND conname LIKE 'ck_event_schema_version_sod%' ORDER BY conname`);
check('CHECK de séparation des tâches présents (validation + publication)',
  constraints.length === 2, constraints.map((c) => c.conname).join(','));
for (const row of constraints) {
  check(`  ${row.conname} : compare bien les paternités`,
    /created_by/.test(row.def) && /validated_by|published_by/.test(row.def));
}

const authoredColumns = await q(`
  SELECT column_name FROM information_schema.columns
   WHERE table_schema='core_event_registry' AND table_name='event_schema_version'
     AND column_name IN ('created_by','validated_by','published_by','compatibility_mode')
   ORDER BY column_name`);
check('Colonnes de paternité et de mode présentes',
  authoredColumns.length === 4, authoredColumns.map((c) => c.column_name).join(','));

// --- Trigger d'immuabilité ----------------------------------------------
const triggers = await q(`
  SELECT tgname FROM pg_trigger
   WHERE tgrelid = 'core_event_registry.event_schema_version'::regclass AND NOT tgisinternal
   ORDER BY tgname`);
check('Trigger d’immuabilité armé sur event_schema_version',
  triggers.length >= 1, triggers.map((t) => t.tgname).join(','));

// --- Outbox --------------------------------------------------------------
const orphans = await q(`
  SELECT count(*)::int AS n FROM core_event_registry.technical_outbox_event o
   WHERE (o.event_type LIKE 'event.schema_version.%' AND NOT EXISTS (
            SELECT 1 FROM core_event_registry.event_schema_version v WHERE v.id = o.aggregate_id))
      OR (o.event_type LIKE 'event.definition.%' AND NOT EXISTS (
            SELECT 1 FROM core_event_registry.event_definition d WHERE d.id = o.aggregate_id))
      OR (o.event_type LIKE 'event.producer_registration.%' AND NOT EXISTS (
            SELECT 1 FROM core_event_registry.event_producer_registration r WHERE r.id = o.aggregate_id))
      OR (o.event_type LIKE 'event.consumer_registration.%' AND NOT EXISTS (
            SELECT 1 FROM core_event_registry.event_consumer_registration r WHERE r.id = o.aggregate_id))`);
check('Aucune ligne Outbox orpheline (atomicité transactionnelle)', orphans[0].n === 0, `${orphans[0].n} orpheline(s)`);

const envelope = await q(`
  SELECT count(*)::int AS total,
         count(*) FILTER (WHERE correlation_id IS NULL)::int AS sans_correlation,
         count(DISTINCT schema_version)::int AS versions,
         count(DISTINCT event_type)::int AS types
    FROM core_event_registry.technical_outbox_event`);
check('Corrélation systématique sur tous les événements', envelope[0].sans_correlation === 0,
  `${envelope[0].total} événement(s)`);
check('Enveloppe v1 unique', envelope[0].versions === 1, `schema_version distincts = ${envelope[0].versions}`);

const catalogueTypes = await q(`
  SELECT DISTINCT event_type FROM core_event_registry.technical_outbox_event
   WHERE event_type LIKE 'event.%' ORDER BY event_type`);
const expected = [
  'event.consumer_registration.registered.v1', 'event.consumer_registration.revoked.v1',
  'event.definition.created.v1',
  'event.producer_registration.registered.v1', 'event.producer_registration.revoked.v1',
  'event.schema_version.created.v1', 'event.schema_version.deprecated.v1',
  'event.schema_version.published.v1', 'event.schema_version.retired.v1',
  'event.schema_version.validated.v1'
];
const emitted = catalogueTypes.map((row) => row.event_type);
check('Tous les types émis appartiennent au catalogue Phase 4 (Lot 4)',
  emitted.every((type) => expected.includes(type)), `${emitted.length} type(s) observé(s)`);
check('Les 10 types du catalogue ont été émis au moins une fois',
  expected.every((type) => emitted.includes(type)),
  expected.filter((type) => !emitted.includes(type)).join(',') || 'catalogue complet');

// --- Immuabilité effective du contenu publié -----------------------------
for (const status of ['PUBLISHED', 'RETIRED']) {
  const row = (await q(
    `SELECT id FROM core_event_registry.event_schema_version WHERE version_status=$1 LIMIT 1`, [status]))[0];
  if (!row) { check(`Immuabilité ${status} : aucune ligne à tester`, false, 'aucune version dans cet état'); continue; }
  await q('BEGIN');
  let blocked = false;
  try {
    await q(`UPDATE core_event_registry.event_schema_version
               SET schema_definition='{"type":"string"}'::jsonb WHERE id=$1`, [row.id]);
  } catch (error) {
    blocked = error?.code === '55000';
  }
  await q('ROLLBACK');
  check(`Contenu ${status} non réécrivable (55000)`, blocked);
}

// Au plus une version PUBLISHED active par type (garantie applicative de publication).
const multipleActive = await q(`
  SELECT count(*)::int AS n FROM (
    SELECT event_definition_id FROM core_event_registry.event_schema_version
     WHERE is_active AND version_status='PUBLISHED' GROUP BY 1 HAVING count(*) > 1) x`);
check('Au plus une version PUBLISHED active par type', multipleActive[0].n === 0, `${multipleActive[0].n} anomalie(s)`);

// --- Journal de migrations ----------------------------------------------
// Le journal est volontairement INACCESSIBLE au rôle applicatif : c'est une
// garantie d'isolation (seul le migrator le lit et l'écrit).
let journalBlocked = false;
try {
  await q(`SELECT count(*) FROM core_event_registry.technical_schema_migration`);
} catch (error) {
  journalBlocked = error?.code === '42501';
}
check('Journal de migrations inaccessible au rôle applicatif (42501)', journalBlocked,
  journalBlocked ? 'permission denied — isolation confirmée' : 'lecture autorisée (à réexaminer)');

await client.end();

const failed = checks.filter((entry) => !entry.ok);
console.log(`\n${checks.length - failed.length}/${checks.length} vérifications OK`);
if (failed.length) console.log('Échecs :', failed.map((f) => f.label).join(' | '));
process.exit(failed.length === 0 ? 0 : 1);
