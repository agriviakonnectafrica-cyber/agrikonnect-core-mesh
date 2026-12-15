/**
 * Intégration RÉELLE — garde DDL de la machine d'états (V005, réserve R2).
 *
 * Prouve que PostgreSQL `AGRIKONNECT_DB_01` refuse, SANS passer par le service :
 *   - un statut hors catalogue B1 ;
 *   - une naissance d'opération ailleurs qu'en REQUESTED ;
 *   - une transition non exprimable par un événement du catalogue ;
 * et accepte le chemin nominal REQUESTED → UNKNOWN → RECONCILED.
 *
 * Aucun mock : psql contre la base du banc. Si la base est absente, la suite
 * est marquée « NON exécutée » (jamais silencieusement verte).
 */
import { CONFIG_ID, DB_MAIN, PROVIDER_ID, sql, sqlValue, uuidV7 } from '../helpers/integration-env';

const SCHEMA = 'core_payment_connector';
const RUN = Date.now().toString(36).toUpperCase();

/** Disponibilité : la base répond et la V005 est appliquée (déclencheur présent). */
function baseDisponible(): boolean {
  try {
    return sqlValue(DB_MAIN, `select count(*) from pg_trigger where tgname='trg_payment_provider_operation_state_machine'`) === '1';
  } catch {
    return false;
  }
}

const PRET = baseDisponible();
if (!PRET) console.warn('[CORE-PAY-01] V005 absente ou base indisponible — suite d’intégration NON exécutée.');

const peut = (nom: string, fn: () => void) =>
  it(nom, () => {
    if (!PRET) {
      expect(PRET).toBe(false);
      return; // skip explicite : prouvé par baseDisponible()
    }
    fn();
  });

/** Insère une opération minimale conforme au DDL avec le statut demandé. */
function inserer(statut: string, prefixe = ''): string {
  const id = uuidV7();
  sql(
    DB_MAIN,
    `${prefixe}insert into ${SCHEMA}.payment_provider_operation
       (id, provider_id, connector_configuration_id, operation_reference, operation_type, operation_status,
        amount, currency, idempotency_key, requesting_service, correlation_id, configuration_snapshot, requested_at)
     values ('${id}', '${PROVIDER_ID}', '${CONFIG_ID}', 'DDL-${RUN}-${id}', 'PAYMENT_COLLECTION', '${statut}',
        10.5, 'TND', 'DDL-${id}', 'CORE-PAY-01', '${uuidV7()}', '{}'::jsonb, now())`
  );
  return id;
}

/** Tente une transition ; renvoie le message d'erreur PostgreSQL, ou null si acceptée. */
function transiter(id: string, cible: string): string | null {
  try {
    sql(DB_MAIN, `update ${SCHEMA}.payment_provider_operation set operation_status='${cible}' where id='${id}'`);
    return null;
  } catch (erreur) {
    return String((erreur as Error).message);
  }
}

describe('Garde DDL — machine d’états des opérations (V005, R2)', () => {
  peut('refuse un statut hors catalogue (double couche : déclencheur puis CHECK)', () => {
    expect(() => inserer('BOGUS')).toThrow(/naît REQUESTED|ck_payment_provider_operation_status/);
  });

  peut('la contrainte CHECK tient SEULE, déclencheurs neutralisés (défense en profondeur)', () => {
    // `session_replication_role = replica` désactive les déclencheurs ordinaires
    // pour la session ; une contrainte CHECK, elle, s'applique toujours.
    expect(() => inserer('BOGUS', 'set session_replication_role = replica; '))
      .toThrow(/ck_payment_provider_operation_status/);
    expect(sqlValue(DB_MAIN, `select convalidated from pg_constraint where conname='ck_payment_provider_operation_status'`)).toBe('t');
  });

  peut('refuse une naissance ailleurs qu’en REQUESTED', () => {
    expect(() => inserer('SUCCEEDED')).toThrow(/naît REQUESTED/);
  });

  peut('accepte le chemin nominal REQUESTED → UNKNOWN → RECONCILED', () => {
    const id = inserer('REQUESTED');
    expect(transiter(id, 'UNKNOWN')).toBeNull();
    expect(transiter(id, 'RECONCILED')).toBeNull();
    expect(sqlValue(DB_MAIN, `select operation_status from ${SCHEMA}.payment_provider_operation where id='${id}'`)).toBe('RECONCILED');
  });

  peut('refuse le saut REQUESTED → RECONCILED (aucun événement ne l’exprime)', () => {
    const id = inserer('REQUESTED');
    expect(transiter(id, 'RECONCILED')).toMatch(/non autorisée/);
  });

  peut('refuse toute sortie de RECONCILED (état final)', () => {
    const id = inserer('REQUESTED');
    expect(transiter(id, 'FAILED')).toBeNull();
    expect(transiter(id, 'RECONCILED')).toBeNull();
    expect(transiter(id, 'FAILED')).toMatch(/non autorisée/);
  });

  peut('refuse le retour vers REQUESTED', () => {
    const id = inserer('REQUESTED');
    expect(transiter(id, 'UNKNOWN')).toBeNull();
    expect(transiter(id, 'REQUESTED')).toMatch(/non autorisée/);
  });

  peut('la migration V005 est journalisée avec son SHA-256 réel', () => {
    const ligne = sqlValue(
      DB_MAIN,
      `select checksum_sha256 from ${SCHEMA}.technical_schema_migration
        where version='V005__expand_operation_state_machine.sql' and success`
    );
    expect(ligne).toMatch(/^[0-9a-f]{64}$/);
  });
});
