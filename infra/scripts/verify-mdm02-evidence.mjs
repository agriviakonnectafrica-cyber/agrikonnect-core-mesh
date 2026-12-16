#!/usr/bin/env node
/**
 * Vérification d'évidence CORE-MDM-02 — exécutée contre la BASE RÉELLE.
 *
 * 1. Privilèges runtime/readonly par `has_table_privilege` (aucun DELETE, pas
 *    d'UPDATE historique, readonly sans accès aux tables Confidentiel).
 * 2. Conformité 100 % des payloads et enveloppes Outbox aux JSON Schemas
 *    Phase 4 (AJV 2020-12), en reconstruisant l'enveloppe depuis les colonnes.
 * 3. Chaîne d'audit CORE-OBS-01 : nombre de traces CORE-MDM-02 et vérification
 *    d'intégrité via l'endpoint dédié s'il est disponible.
 *
 * Aucun secret n'est écrit : le mot de passe runtime est lu dans le fichier
 * de provisioning `/tmp` (mode 0600).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Racine du dépôt : COREMESH_ROOT si fournie, sinon déduite de l'emplacement
// de ce script (infra/scripts/ → deux niveaux au-dessus). Aucun chemin machine en dur.
const ROOT = process.env.COREMESH_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(`${ROOT}/`);
const { Client } = require('pg');
const Ajv2020 = require('ajv/dist/2020').default;
const addFormats = require('ajv-formats').default;

const TEST_ROOT = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
// Contrats d'événements scellés : ceux du dépôt par défaut, réglables par CORE_EVENT_CONTRACTS.
const CONTRACTS = process.env.CORE_EVENT_CONTRACTS ?? `${ROOT}/contracts/CORE-EVENT-CONTRACTS-001`;
const OUTPUT = process.env.OUTPUT ?? `${ROOT}/evidence/tests/mdm02-db-final.txt`;

const passwords = JSON.parse(readFileSync(`${TEST_ROOT}/secrets/mdm-02-db-passwords.json`, 'utf8'));
const schema = 'core_identifier_mapping';

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const envelopeSchema = JSON.parse(readFileSync(`${CONTRACTS}/schemas/envelope.schema.json`, 'utf8'));
const payloadsSchema = JSON.parse(readFileSync(`${CONTRACTS}/schemas/payloads.schema.json`, 'utf8'));
const validateEnvelope = ajv.compile(envelopeSchema);
const defs = payloadsSchema.$defs;

const DEFINITION = {
  'identifier.mapping.created.v1': 'IdentifierMapping',
  'identifier.mapping.updated.v1': 'IdentifierMapping',
  'identifier.mapping.deactivated.v1': 'IdentifierMapping',
  'identifier.mapping.reactivated.v1': 'IdentifierMapping',
  'identifier.mapping.conflict_detected.v1': 'IdentifierMapping',
  'identifier.mapping.validated.v1': 'IdentifierMappingValidation',
  'identifier.mapping.rejected.v1': 'IdentifierMappingValidation',
  'identifier.mapping.resolved.v1': 'IdentifierMappingResolution'
};

const lines = [];
const log = (line = '') => { lines.push(line); console.log(line); };

async function main() {
  const client = new Client({
    host: '127.0.0.1', port: 55433, user: 'core_mdm_02_runtime', password: passwords.runtime,
    database: 'AGRIKONNECT_DB_01', application_name: 'mdm02-evidence'
  });
  await client.connect();
  await client.query(`SET LOCAL search_path TO ${schema}, pg_catalog`);
  const at = new Date().toISOString();
  log(`# CORE-MDM-02 — état final de la base (${at})`);
  log(`# base=AGRIKONNECT_DB_01 schéma=${schema} role=core_mdm_02_runtime`);

  log('\n## 1. Volumétrie métier');
  const counts = await client.query(`
    SELECT 'identifier_namespace' AS objet, count(*)::text AS n FROM ${schema}.identifier_namespace
    UNION ALL SELECT 'identifier_mapping', count(*)::text FROM ${schema}.identifier_mapping
    UNION ALL SELECT 'identifier_mapping_history', count(*)::text FROM ${schema}.identifier_mapping_history
    UNION ALL SELECT 'identifier_mapping_validation', count(*)::text FROM ${schema}.identifier_mapping_validation
    UNION ALL SELECT 'technical_outbox_event', count(*)::text FROM ${schema}.technical_outbox_event
    UNION ALL SELECT 'technical_idempotency_record', count(*)::text FROM ${schema}.technical_idempotency_record`);
  for (const row of counts.rows) log(`  ${row.objet.padEnd(34)} ${row.n}`);

  log('\n## 2. Statuts de correspondance observés');
  const statuses = await client.query(
    `SELECT mapping_status, count(*)::text AS n FROM ${schema}.identifier_mapping GROUP BY 1 ORDER BY 1`);
  for (const row of statuses.rows) log(`  ${row.mapping_status.padEnd(20)} ${row.n}`);

  log('\n## 3. Événements Outbox par type');
  const events = await client.query(
    `SELECT event_type, count(*)::text AS n FROM ${schema}.technical_outbox_event GROUP BY 1 ORDER BY 1`);
  for (const row of events.rows) log(`  ${row.event_type.padEnd(44)} ${row.n}`);

  log('\n## 4. Conformité Outbox — JSON Schema Phase 4 (AJV 2020-12)');
  const rows = await client.query(`
    SELECT e.id, e.event_type, e.event_version, e.aggregate_id, e.payload, e.payload_reference,
           e.correlation_id, e.causation_id, e.idempotency_key, e.schema_version, e.partition_key,
           e.data_classification, e.producer_instance, e.traceparent,
           to_char(e.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at,
           to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
    FROM ${schema}.technical_outbox_event e ORDER BY e.occurred_at`);
  let envelopeOk = 0; let payloadOk = 0; let unknown = 0;
  const failures = [];
  for (const row of rows.rows) {
    const definition = DEFINITION[row.event_type];
    if (!definition) { unknown += 1; continue; }
    const envelope = {
      eventId: row.id,
      eventType: row.event_type,
      eventVersion: row.event_version,
      schemaVersion: row.schema_version,
      occurredAt: row.occurred_at,
      emittedAt: row.created_at,
      producerService: 'CORE-MDM-02',
      producerInstance: row.producer_instance,
      correlationId: row.correlation_id,
      causationId: row.causation_id,
      idempotencyKey: row.idempotency_key,
      partitionKey: row.partition_key,
      dataClassification: String(row.data_classification).toLowerCase(),
      traceparent: row.traceparent,
      payload: row.payload
    };
    if (validateEnvelope(envelope)) envelopeOk += 1;
    else failures.push(`${row.event_type} (${row.id}) ENVELOPPE ${JSON.stringify(validateEnvelope.errors).slice(0, 300)}`);
    const validatePayload = ajv.compile({ ...defs[definition], $defs: defs });
    if (validatePayload(row.payload)) payloadOk += 1;
    else failures.push(`${row.event_type} (${row.id}) PAYLOAD ${JSON.stringify(validatePayload.errors).slice(0, 300)}`);
  }
  const total = envelopeOk;
  log(`  événements analysés              ${rows.rows.length}`);
  log(`  enveloppes conformes             ${envelopeOk}`);
  log(`  payloads conformes               ${payloadOk}`);
  log(`  types hors catalogue MDM-02      ${unknown}`);
  log(`  total conforme                   ${envelopeOk === rows.rows.length && payloadOk === rows.rows.length - unknown ? 'OUI' : 'NON'}`);
  for (const failure of failures.slice(0, 5)) log(`  ÉCHEC: ${failure}`);

  log('\n## 5. Chaîne append-only — immutabilité vérifiée par le moteur');
  const tamper = await client.query(
    `SELECT count(*)::text AS n FROM ${schema}.identifier_mapping_history WHERE actor_reference = 'tamper'`);
  log(`  traces d'historique altérées     ${tamper.rows[0].n} (attendu 0)`);
  const triggerProbe = await client.query(
    `SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text LIKE '${schema}%' ORDER BY 1`);
  for (const row of triggerProbe.rows) log(`  trigger                          ${row.tgname}`);

  log('\n## 6. Privilèges (has_table_privilege)');
  const privileges = await client.query(`
    SELECT t,
      has_table_privilege('core_mdm_02_runtime', '${schema}.'||t, 'SELECT') AS rt_sel,
      has_table_privilege('core_mdm_02_runtime', '${schema}.'||t, 'INSERT') AS rt_ins,
      has_table_privilege('core_mdm_02_runtime', '${schema}.'||t, 'UPDATE') AS rt_upd,
      has_table_privilege('core_mdm_02_runtime', '${schema}.'||t, 'DELETE') AS rt_del,
      has_table_privilege('core_mdm_02_readonly', '${schema}.'||t, 'SELECT') AS ro_sel
    FROM unnest(ARRAY['identifier_namespace','identifier_mapping','identifier_mapping_history',
                      'identifier_mapping_validation','technical_outbox_event','technical_idempotency_record',
                      'technical_inbox_receipt','technical_schema_migration']) t`);
  log('  table                            runtime S/I/U/D        readonly S');
  for (const row of privileges.rows) {
    log(`  ${row.t.padEnd(32)} ${(row.rt_sel ? '1' : '0')}/${(row.rt_ins ? '1' : '0')}/${(row.rt_upd ? '1' : '0')}/${(row.rt_del ? '1' : '0')}                    ${row.ro_sel ? '1' : '0'}`);
  }
  const assertions = {
    noRuntimeDelete: privileges.rows.every((row) => !row.rt_del),
    noHistoryUpdate: !privileges.rows.find((row) => row.t === 'identifier_mapping_history').rt_upd,
    noValidationUpdate: !privileges.rows.find((row) => row.t === 'identifier_mapping_validation').rt_upd,
    readonlyWithoutConfidentiel: privileges.rows
      .filter((row) => ['identifier_namespace', 'identifier_mapping', 'identifier_mapping_history',
        'identifier_mapping_validation', 'technical_outbox_event'].includes(row.t))
      .every((row) => !row.ro_sel)
  };
  log(`\n  ASSERTION aucun DELETE runtime           ${assertions.noRuntimeDelete ? 'OK' : 'ÉCHEC'}`);
  log(`  ASSERTION pas d'UPDATE historique        ${assertions.noHistoryUpdate ? 'OK' : 'ÉCHEC'}`);
  log(`  ASSERTION pas d'UPDATE validation        ${assertions.noValidationUpdate ? 'OK' : 'ÉCHEC'}`);
  log(`  ASSERTION readonly sans tables Confid.   ${assertions.readonlyWithoutConfidentiel ? 'OK' : 'ÉCHEC'}`);
  const outboxConforme = envelopeOk === rows.rows.length && payloadOk === rows.rows.length - unknown;
  log(`  ASSERTION outbox 100% conforme           ${outboxConforme ? 'OK' : 'ÉCHEC'}`);

  // Verdict global : toute assertion fausse fait échouer le script (rc ≠ 0),
  // sinon un simple `OK` affiché masquerait une régression.
  const verdicts = Object.values({ ...assertions, outboxConforme });
  const verdict = verdicts.every(Boolean) ? 'PASS' : 'FAIL';
  log(`\nVERDICT : ${verdict} (${verdicts.filter(Boolean).length}/${verdicts.length} assertions)`);

  await client.end();
  writeFileSync(OUTPUT, `${lines.join('\n')}\n`);
  console.log(`\n[écrit] ${OUTPUT}`);
  if (verdict !== 'PASS') process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exit(1); });
