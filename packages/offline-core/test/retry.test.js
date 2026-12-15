import test from 'node:test';
import assert from 'node:assert/strict';
import { nextDelay, shouldRetry, DEFAULT_RETRY } from '../src/index.js';

test('le délai croît de façon exponentielle', () => {
  const noJitter = { ...DEFAULT_RETRY, jitterRatio: 0 };
  assert.equal(nextDelay(1, noJitter), 1000);
  assert.equal(nextDelay(2, noJitter), 2000);
  assert.equal(nextDelay(3, noJitter), 4000);
  assert.equal(nextDelay(4, noJitter), 8000);
});

test('le délai est plafonné', () => {
  const noJitter = { ...DEFAULT_RETRY, jitterRatio: 0 };
  assert.equal(nextDelay(20, noJitter), DEFAULT_RETRY.maxDelayMs);
});

test('la gigue reste dans les bornes', () => {
  for (const r of [0, 0.25, 0.5, 0.75, 1]) {
    const d = nextDelay(1, DEFAULT_RETRY, () => r);
    assert.ok(d >= 0, 'délai négatif interdit');
    assert.ok(d <= DEFAULT_RETRY.baseDelayMs * 1.3 + 1, `délai hors bornes: ${d}`);
  }
});

test('la gigue désynchronise deux appareils', () => {
  const a = nextDelay(3, DEFAULT_RETRY, () => 0.1);
  const b = nextDelay(3, DEFAULT_RETRY, () => 0.9);
  assert.notEqual(a, b, 'deux appareils ne doivent pas retenter au même instant');
});

test('les erreurs fatales ne sont pas réessayées', () => {
  for (const code of ['AUTH_REQUIRED', 'SCIENTIFIC_IMMUTABLE', 'UNKNOWN_ENTITY']) {
    assert.equal(shouldRetry(1, { code }), false, `${code} ne doit pas être réessayé`);
  }
});

test('les erreurs réseau sont réessayées', () => {
  assert.equal(shouldRetry(1, { kind: 'network' }), true);
  assert.equal(shouldRetry(1, { kind: 'timeout' }), true);
  assert.equal(shouldRetry(1, { kind: 'server' }), true);
});

test('on abandonne après le nombre maximal de tentatives', () => {
  assert.equal(shouldRetry(DEFAULT_RETRY.maxAttempts, { kind: 'network' }), false);
  assert.equal(shouldRetry(DEFAULT_RETRY.maxAttempts - 1, { kind: 'network' }), true);
});
