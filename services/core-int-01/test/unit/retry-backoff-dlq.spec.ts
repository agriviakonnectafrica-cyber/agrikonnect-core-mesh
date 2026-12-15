/**
 * Retry / backoff / DLQ — politique bornée, déterministe sous jitter NONE.
 *
 * Le jitter est injecté (`random`) : les tests sont reproductibles sans
 * contrôler l'horloge ni le générateur global.
 */
import {
  clampDelayMs,
  computeBackoffMs,
  attemptsExhausted,
  elapsedExhausted,
  decideRetry,
  isErrorCategory,
  isNaturallyRetryable,
  ERROR_CATEGORIES,
  type RetryPolicy
} from '../../src/domain/execution-policy';

const base: RetryPolicy = {
  maxAttempts: 5,
  baseDelayMs: 1_000,
  multiplier: 2,
  maxDelayMs: 60_000,
  maxElapsedMs: 3_600_000,
  jitter: 'NONE'
};

describe('backoff exponentiel borné', () => {
  it('suit base * multiplier^(n-1)', () => {
    expect(computeBackoffMs(1, base)).toBe(1_000);
    expect(computeBackoffMs(2, base)).toBe(2_000);
    expect(computeBackoffMs(3, base)).toBe(4_000);
    expect(computeBackoffMs(4, base)).toBe(8_000);
  });

  it('ne dépasse jamais maxDelayMs', () => {
    // 2^(10-1) * 1000 = 512 000 > 60 000
    expect(computeBackoffMs(10, base)).toBe(60_000);
    expect(computeBackoffMs(50, base)).toBe(60_000);
  });

  it('refuse une tentative hors domaine (0, négative, non entière)', () => {
    expect(() => computeBackoffMs(0, base)).toThrow(RangeError);
    expect(() => computeBackoffMs(-3, base)).toThrow(RangeError);
    expect(() => computeBackoffMs(1.5, base)).toThrow(RangeError);
    expect(computeBackoffMs(1, base)).toBe(1_000);
  });

  it('clampDelayMs borne dans [0, maxDelayMs] et neutralise NaN/Infinity', () => {
    expect(clampDelayMs(-5, base)).toBe(0);
    expect(clampDelayMs(999_999, base)).toBe(60_000);
    expect(clampDelayMs(NaN, base)).toBe(60_000);
    expect(clampDelayMs(Infinity, base)).toBe(60_000);
  });

  it('jitter NONE est déterministe', () => {
    const a = computeBackoffMs(3, base);
    const b = computeBackoffMs(3, base);
    expect(a).toBe(b);
  });

  it('jitter FULL reste dans [0, délai borné]', () => {
    const full: RetryPolicy = { ...base, jitter: 'FULL' };
    for (const r of [0, 0.25, 0.5, 0.75, 0.999]) {
      const d = computeBackoffMs(3, full, () => r);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(4_000);
    }
  });

  it('jitter EQUAL reste dans [délai/2, délai]', () => {
    const equal: RetryPolicy = { ...base, jitter: 'EQUAL' };
    for (const r of [0, 0.5, 0.999]) {
      const d = computeBackoffMs(3, equal, () => r);
      expect(d).toBeGreaterThanOrEqual(2_000);
      expect(d).toBeLessThanOrEqual(4_000);
    }
  });

  it('le jitter ne fait jamais dépasser maxDelayMs', () => {
    const full: RetryPolicy = { ...base, jitter: 'FULL' };
    for (let i = 0; i < 100; i += 1) {
      expect(computeBackoffMs(20, full, () => Math.random())).toBeLessThanOrEqual(60_000);
    }
  });
});

describe('épuisement', () => {
  it('attemptsExhausted respecte maxAttempts', () => {
    expect(attemptsExhausted(4, base)).toBe(false);
    expect(attemptsExhausted(5, base)).toBe(true);
  });

  it('elapsedExhausted respecte maxElapsedMs', () => {
    expect(elapsedExhausted(3_599_999, base)).toBe(false);
    expect(elapsedExhausted(3_600_000, base)).toBe(true);
  });
});

describe('décision de retry', () => {
  it('REJET non-retryable → DEAD LETTER immédiate, sans consommer de tentative', () => {
    const d = decideRetry({ attemptCount: 0, elapsedMs: 0, retryable: false, policy: base });
    expect(d.kind).toBe('DEAD_LETTER');
  });

  it('retryable sous les plafonds → RETRY avec délai calculé et tentative incrémentée', () => {
    const d = decideRetry({ attemptCount: 2, elapsedMs: 0, retryable: true, policy: base });
    expect(d).toMatchObject({ kind: 'RETRY', nextAttempt: 3, nextDelayMs: 4_000 });
  });

  it('tentatives épuisées → DEAD LETTER / ATTEMPTS_EXHAUSTED', () => {
    const d = decideRetry({ attemptCount: 5, elapsedMs: 0, retryable: true, policy: base });
    expect(d).toMatchObject({ kind: 'DEAD_LETTER', reason: 'ATTEMPTS_EXHAUSTED' });
  });

  it('durée épuisée → DEAD LETTER / ELAPSED_EXHAUSTED', () => {
    const d = decideRetry({ attemptCount: 1, elapsedMs: 3_600_001, retryable: true, policy: base });
    expect(d).toMatchObject({ kind: 'DEAD_LETTER', reason: 'ELAPSED_EXHAUSTED' });
  });

  it('le plafond de tentatives prime sur le plafond de durée', () => {
    const d = decideRetry({ attemptCount: 9, elapsedMs: 9_999_999, retryable: true, policy: base });
    expect(d).toMatchObject({ kind: 'DEAD_LETTER', reason: 'ATTEMPTS_EXHAUSTED' });
  });
});

describe('catégories d’erreur', () => {
  it('vocabulaire fermé aligné sur integration_error.error_category', () => {
    expect([...ERROR_CATEGORIES].sort()).toEqual(
      ['AUTHENTICATION', 'CONNECTIVITY', 'INTERNAL', 'RATE_LIMIT', 'REMOTE', 'TIMEOUT', 'TRANSFORMATION', 'VALIDATION'].sort()
    );
    expect(isErrorCategory('RATE_LIMIT')).toBe(true);
    expect(isErrorCategory('rate_limit')).toBe(false);
    expect(isErrorCategory('UNKNOWN')).toBe(false);
  });

  it('les erreurs de validation/transformation ne sont pas retryables par nature', () => {
    expect(isNaturallyRetryable('VALIDATION')).toBe(false);
    expect(isNaturallyRetryable('TRANSFORMATION')).toBe(false);
    // INTERNAL n'est pas rejouable par nature : rejouee a l'identique,
    // elle echoue a l'identique et ne fait que bruler des tentatives.
    expect(isNaturallyRetryable('INTERNAL')).toBe(false);
  });

  it('les erreurs de transport sont retryables par nature', () => {
    for (const c of ['CONNECTIVITY', 'TIMEOUT', 'RATE_LIMIT', 'REMOTE'] as const) {
      expect(isNaturallyRetryable(c)).toBe(true);
    }
  });
});
