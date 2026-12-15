/**
 * Machine d'états B1 — CORE-PAY-01.
 *
 * Vérifie que le graphe de statuts est EXACTEMENT celui du catalogue
 * d'événements arbitré, sans état ni transition inventée.
 */
import {
  PAYMENT_OPERATION_STATUSES,
  INITIAL_STATUS,
  TERMINAL_STATUSES,
  allowedTransitions,
  catalogEventForStatus,
  isAllowedTransition,
  isPaymentOperationStatus
} from '../../src/domain/operation-status';

describe('B1 — statuts admis', () => {
  it('expose exactement les 5 statuts arbitrés', () => {
    expect([...PAYMENT_OPERATION_STATUSES]).toEqual(['REQUESTED', 'SUCCEEDED', 'FAILED', 'UNKNOWN', 'RECONCILED']);
  });

  it('le statut initial est REQUESTED', () => {
    expect(INITIAL_STATUS).toBe('REQUESTED');
  });

  it('rejette tout statut hors catalogue', () => {
    for (const invalid of ['PENDING', 'CANCELLED', 'REFUNDED', 'PARTIALLY_SETTLED', '', null, 42, {}]) {
      expect(isPaymentOperationStatus(invalid)).toBe(false);
    }
  });

  it('aucune annulation ni remboursement (exclusions B2)', () => {
    const forbidden = ['CANCELLED', 'CANCELED', 'REFUNDED', 'REVERSED', 'PARTIALLY_REFUNDED'];
    for (const status of forbidden) {
      expect(isPaymentOperationStatus(status)).toBe(false);
    }
  });
});

describe('B1 — transitions autorisées (catalogue)', () => {
  it('REQUESTED → SUCCEEDED | FAILED | UNKNOWN', () => {
    expect([...allowedTransitions('REQUESTED')].sort()).toEqual(['FAILED', 'SUCCEEDED', 'UNKNOWN']);
    expect(isAllowedTransition('REQUESTED', 'SUCCEEDED')).toBe(true);
    expect(isAllowedTransition('REQUESTED', 'FAILED')).toBe(true);
    expect(isAllowedTransition('REQUESTED', 'UNKNOWN')).toBe(true);
  });

  it('UNKNOWN → SUCCEEDED | FAILED | RECONCILED', () => {
    expect([...allowedTransitions('UNKNOWN')].sort()).toEqual(['FAILED', 'RECONCILED', 'SUCCEEDED']);
  });

  it('SUCCEEDED → RECONCILED uniquement', () => {
    expect([...allowedTransitions('SUCCEEDED')]).toEqual(['RECONCILED']);
  });

  it('FAILED → RECONCILED uniquement', () => {
    expect([...allowedTransitions('FAILED')]).toEqual(['RECONCILED']);
  });

  it('RECONCILED est terminal', () => {
    expect([...allowedTransitions('RECONCILED')]).toEqual([]);
  });
});

describe('B1 — transitions interdites', () => {
  it('REQUESTED ne peut jamais être re-atteint', () => {
    for (const from of PAYMENT_OPERATION_STATUSES) {
      if (from === 'REQUESTED') continue;
      expect(isAllowedTransition(from, 'REQUESTED')).toBe(false);
    }
  });

  it('aucun retour vers UNKNOWN depuis un état terminal', () => {
    expect(isAllowedTransition('SUCCEEDED', 'UNKNOWN')).toBe(false);
    expect(isAllowedTransition('FAILED', 'UNKNOWN')).toBe(false);
    expect(isAllowedTransition('RECONCILED', 'UNKNOWN')).toBe(false);
  });

  it('SUCCEEDED et FAILED ne commutent pas', () => {
    expect(isAllowedTransition('SUCCEEDED', 'FAILED')).toBe(false);
    expect(isAllowedTransition('FAILED', 'SUCCEEDED')).toBe(false);
  });

  it('aucune auto-transition', () => {
    for (const status of PAYMENT_OPERATION_STATUSES) {
      expect(isAllowedTransition(status, status)).toBe(false);
    }
  });

  it('RECONCILED ne sort vers rien', () => {
    for (const to of PAYMENT_OPERATION_STATUSES) {
      expect(isAllowedTransition('RECONCILED', to)).toBe(false);
    }
  });

  it('le graphe est acyclique (aucun retour arrière possible)', () => {
    const order = ['REQUESTED', 'UNKNOWN', 'SUCCEEDED', 'FAILED', 'RECONCILED'] as const;
    for (const from of PAYMENT_OPERATION_STATUSES) {
      for (const to of allowedTransitions(from)) {
        expect(order.indexOf(to as (typeof order)[number])).toBeGreaterThan(order.indexOf(from));
      }
    }
  });
});

describe('B1 — événement catalogue par statut', () => {
  it('chaque statut porte l’événement du catalogue', () => {
    expect(catalogEventForStatus('REQUESTED')).toBe('payment.operation.requested.v1');
    expect(catalogEventForStatus('SUCCEEDED')).toBe('payment.operation.succeeded.v1');
    expect(catalogEventForStatus('FAILED')).toBe('payment.operation.failed.v1');
    expect(catalogEventForStatus('UNKNOWN')).toBe('payment.operation.unknown.v1');
    expect(catalogEventForStatus('RECONCILED')).toBe('payment.operation.reconciled.v1');
  });

  it('aucun événement cancelled/refunded (6 événements réels seulement)', () => {
    const events = PAYMENT_OPERATION_STATUSES.map((s) => catalogEventForStatus(s));
    expect(events).not.toContain('payment.operation.cancelled.v1');
    expect(events).not.toContain('payment.operation.refunded.v1');
    expect(events.filter((e) => e !== null)).toHaveLength(5);
  });

  it('les statuts terminaux sont exactement SUCCEEDED/FAILED/RECONCILED', () => {
    expect([...TERMINAL_STATUSES].sort()).toEqual(['FAILED', 'RECONCILED', 'SUCCEEDED']);
  });
});
