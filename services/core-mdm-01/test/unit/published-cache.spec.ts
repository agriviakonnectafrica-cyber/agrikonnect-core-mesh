import { PublishedReferenceCache } from '../../src/cache/published-cache';
import { MdmPolicy } from '../../src/domain/mdm-policy';

/**
 * Phase 3 — COMP-02 : cache des versions publiées (MDM-01-D11).
 * Vérifie l'expiration au TTL, l'isolement des versions et l'invalidation,
 * sans base ni configuration externe (politique réduite au seul TTL).
 */
describe('PublishedReferenceCache (MDM-01-D11)', () => {
  const TTL_MS = 15 * 60_000;
  const politique = { cacheTtlMs: TTL_MS } as unknown as MdmPolicy;
  let maintenant = 1_000_000;

  beforeEach(() => {
    maintenant = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => maintenant);
  });
  afterEach(() => jest.restoreAllMocks());

  it('CA-1 : sert la valeur avant le TTL, l’oublie à l’échéance exacte', () => {
    const cache = new PublishedReferenceCache(politique);
    cache.set('devises', 'v-1', 3, { codes: ['CDF', 'USD'] });
    maintenant += TTL_MS - 1;
    expect(cache.get('devises', 'v-1', 3)).toEqual({ codes: ['CDF', 'USD'] });
    maintenant += 1;
    expect(cache.get('devises', 'v-1', 3)).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it('CA-2 : deux versions publiées ne partagent jamais une entrée', () => {
    const cache = new PublishedReferenceCache(politique);
    cache.set('devises', 'v-1', 3, 'ancienne');
    cache.set('devises', 'v-2', 4, 'nouvelle');
    expect(cache.get('devises', 'v-1', 3)).toBe('ancienne');
    expect(cache.get('devises', 'v-2', 4)).toBe('nouvelle');
    expect(cache.get('devises', 'v-2', 3)).toBeUndefined();
  });

  it('CA-3 : invalidation ciblée et invalidation du domaine entier (transition de cycle de vie)', () => {
    const cache = new PublishedReferenceCache(politique);
    cache.set('devises', 'v-1', 3, 'a');
    cache.set('devises', 'v-2', 4, 'b');
    cache.set('pays', 'v-9', 1, 'c');
    cache.invalidate('devises', 'v-1', 3);
    expect(cache.get('devises', 'v-1', 3)).toBeUndefined();
    cache.invalidateDomain('devises');
    expect(cache.get('devises', 'v-2', 4)).toBeUndefined();
    expect(cache.get('pays', 'v-9', 1)).toBe('c');
    cache.clear();
    expect(cache.size).toBe(0);
  });
});
