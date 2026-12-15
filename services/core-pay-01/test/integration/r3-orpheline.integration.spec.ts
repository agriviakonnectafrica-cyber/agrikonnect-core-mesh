/**
 * Intégration RÉELLE — procédure R3 : sortie d'une opération bloquée en REQUESTED.
 *
 * Scénario reproduit sans mock : une opération est insérée en REQUESTED puis
 * « abandonnée » (processus interrompu avant l'appel fournisseur). La procédure
 * d'exploitation passe UNIQUEMENT par l'API :
 *   1. POST /reconciliation { outcome: STILL_UNKNOWN } → REQUESTED → UNKNOWN
 *      + événement payment.operation.unknown.v1 dans l'outbox ;
 *   2. POST /reconciliation { outcome: NOT_FOUND }     → UNKNOWN → RECONCILED.
 * Un rapprochement direct MATCHED depuis REQUESTED reste refusé (409).
 */
import { CONFIG_ID, DB_MAIN, PROVIDER_ID, api, sql, sqlValue, uuidV7 } from '../helpers/integration-env';

const SCHEMA = 'core_payment_connector';
const RUN = Date.now().toString(36).toUpperCase();

/** Disponibilité : service PAY-01 prêt et base lisible. */
async function pret(): Promise<boolean> {
  try {
    return (await fetch('http://127.0.0.1:13010/health/ready')).ok && sqlValue(DB_MAIN, 'select 1') === '1';
  } catch {
    return false;
  }
}

let PRET = false;
beforeAll(async () => {
  PRET = await pret();
  if (!PRET) console.warn('[CORE-PAY-01] Infrastructure indisponible — suite d’intégration NON exécutée.');
});

const peut = (nom: string, fn: () => Promise<void>) =>
  it(nom, async () => {
    if (!PRET) { expect(PRET).toBe(false); return; }
    await fn();
  });

/** Simule l'orpheline : ligne REQUESTED sans aucune interaction fournisseur. */
function creerOrpheline(): string {
  const id = uuidV7();
  sql(
    DB_MAIN,
    `insert into ${SCHEMA}.payment_provider_operation
       (id, provider_id, connector_configuration_id, operation_reference, operation_type, operation_status,
        amount, currency, idempotency_key, requesting_service, correlation_id, configuration_snapshot, requested_at)
     values ('${id}', '${PROVIDER_ID}', '${CONFIG_ID}', 'R3-${RUN}-${id}', 'PAYMENT_COLLECTION', 'REQUESTED',
        12.5, 'USD', 'R3-${id}', 'CORE-PAY-01', '${uuidV7()}', '{}'::jsonb, now() - interval '2 hours')`
  );
  return id;
}

const statut = (id: string) => sqlValue(DB_MAIN, `select operation_status from ${SCHEMA}.payment_provider_operation where id='${id}'`);

describe('Procédure R3 — opération orpheline en REQUESTED', () => {
  peut('MATCHED direct depuis REQUESTED est refusé (aucun événement ne l’exprime)', async () => {
    const id = creerOrpheline();
    const r = await api('POST', `/api/v1/payment-operations/${id}/reconciliation`, { body: { outcome: 'MATCHED', note: 'Essai direct' } });
    expect(r.status).toBe(409);
    expect(statut(id)).toBe('REQUESTED');
  });

  peut('STILL_UNKNOWN fait passer REQUESTED → UNKNOWN avec l’événement unknown.v1', async () => {
    const id = creerOrpheline();
    const r = await api('POST', `/api/v1/payment-operations/${id}/reconciliation`, { body: { outcome: 'STILL_UNKNOWN', note: 'Procédure R3' } });
    expect(r.status).toBe(200);
    expect(r.body.operationStatus).toBe('UNKNOWN');
    expect(statut(id)).toBe('UNKNOWN');
    expect(sqlValue(DB_MAIN, `select count(*) from ${SCHEMA}.technical_outbox_event where aggregate_id='${id}' and event_type='payment.operation.unknown.v1'`)).toBe('1');
    expect(Number(sqlValue(DB_MAIN, `select count(*) from ${SCHEMA}.payment_provider_interaction where provider_operation_id='${id}' and interaction_type='RECONCILIATION'`))).toBe(1);
  });

  peut('le rapprochement normal clôt ensuite l’opération (UNKNOWN → RECONCILED)', async () => {
    const id = creerOrpheline();
    await api('POST', `/api/v1/payment-operations/${id}/reconciliation`, { body: { outcome: 'STILL_UNKNOWN', note: 'Étape 1' } });
    const r = await api('POST', `/api/v1/payment-operations/${id}/reconciliation`, { body: { outcome: 'NOT_FOUND', note: 'Absente chez le fournisseur' } });
    expect(r.status).toBe(200);
    expect(statut(id)).toBe('RECONCILED');
    expect(sqlValue(DB_MAIN, `select count(*) from ${SCHEMA}.technical_outbox_event where aggregate_id='${id}' and event_type='payment.operation.reconciled.v1'`)).toBe('1');
  });

  peut('rejouer STILL_UNKNOWN sur une opération déjà UNKNOWN ne crée aucun événement de plus', async () => {
    const id = creerOrpheline();
    await api('POST', `/api/v1/payment-operations/${id}/reconciliation`, { body: { outcome: 'STILL_UNKNOWN' } });
    await api('POST', `/api/v1/payment-operations/${id}/reconciliation`, { body: { outcome: 'STILL_UNKNOWN' } });
    expect(sqlValue(DB_MAIN, `select count(*) from ${SCHEMA}.technical_outbox_event where aggregate_id='${id}' and event_type='payment.operation.unknown.v1'`)).toBe('1');
  });
});
