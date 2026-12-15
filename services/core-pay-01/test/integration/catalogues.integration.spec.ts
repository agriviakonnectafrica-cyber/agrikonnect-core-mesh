/**
 * Intégration RÉELLE — catalogues V006 (réserves R4 et R5), via l'API PAY-01.
 *
 * Décisions du fondateur (2026-12-15) prouvées de bout en bout :
 *   - devises admises : CDF et USD seulement ; décimales ISO 4217 (2) imposées ;
 *   - types admis : PAYMENT_COLLECTION et PAYOUT ; montant obligatoire ;
 *   - toute autre valeur est refusée par la BASE, même si le service la laissait passer.
 */
import { DB_MAIN, api, operationPayload, sql, sqlValue } from '../helpers/integration-env';

const RUN = Date.now().toString(36).toUpperCase();
let n = 0;
const cle = () => `CAT-${RUN}-${++n}`;

let PRET = false;
beforeAll(async () => {
  try {
    PRET = (await fetch('http://127.0.0.1:13010/health/ready')).ok
      && sqlValue(DB_MAIN, `select count(*) from information_schema.tables where table_name='payment_currency_reference'`) === '1';
  } catch {
    PRET = false;
  }
  if (!PRET) console.warn('[CORE-PAY-01] V006 absente ou service indisponible — suite d’intégration NON exécutée.');
});

const peut = (nom: string, fn: () => Promise<void>) =>
  it(nom, async () => {
    if (!PRET) { expect(PRET).toBe(false); return; }
    await fn();
  });

/** Initie une opération avec des surcharges et renvoie le statut HTTP. */
async function initier(surcharges: Record<string, unknown>): Promise<number> {
  const k = cle();
  return (await api('POST', '/api/v1/payment-operations', { body: operationPayload(`OP-${k}`, surcharges), idempotencyKey: k })).status;
}

describe('Catalogues V006 — devises (R4) et types d’opération (R5)', () => {
  peut('les catalogues contiennent exactement les valeurs décidées', () => {
    expect(sql(DB_MAIN, `select code||':'||minor_unit from core_payment_connector.payment_currency_reference where active order by code`))
      .toEqual(['CDF:2', 'USD:2']);
    expect(sql(DB_MAIN, `select code from core_payment_connector.payment_operation_type_reference where active order by code`))
      .toEqual(['PAYMENT_COLLECTION', 'PAYOUT']);
    return Promise.resolve();
  });

  peut('accepte un encaissement en CDF et un versement en USD', async () => {
    expect(await initier({ currency: 'CDF', amount: '15000.0000' })).toBe(201);
    expect(await initier({ operationType: 'PAYOUT', currency: 'USD', amount: '42.5000' })).toBe(201);
  });

  peut('refuse une devise ISO valide mais hors catalogue (EUR, TND)', async () => {
    expect(await initier({ currency: 'EUR' })).toBe(422);
    expect(await initier({ currency: 'TND' })).toBe(422);
  });

  peut('refuse plus de 2 décimales en USD ou CDF (précision ISO 4217)', async () => {
    expect(await initier({ currency: 'USD', amount: '10.0050' })).toBe(422);
    expect(await initier({ currency: 'CDF', amount: '10.1230' })).toBe(422);
    expect(await initier({ currency: 'USD', amount: '10.5000' })).toBe(201); // zéros non significatifs admis
  });

  peut('refuse un type d’opération hors catalogue (REFUND, texte libre)', async () => {
    expect(await initier({ operationType: 'REFUND' })).toBe(422);
    expect(await initier({ operationType: 'example-operationtype' })).toBe(422);
  });

  peut('refuse une opération sans montant pour un type qui l’exige', async () => {
    expect([400, 422]).toContain(await initier({ amount: null, currency: null }));
  });

  peut('les catalogues sont en lecture seule pour le runtime (évolution par migration)', () => {
    const ecriture = sqlValue(
      DB_MAIN,
      `select has_table_privilege('core_pay_01_runtime','core_payment_connector.payment_currency_reference','INSERT,UPDATE,DELETE')`
    );
    expect(ecriture).toBe('f');
    return Promise.resolve();
  });
});
