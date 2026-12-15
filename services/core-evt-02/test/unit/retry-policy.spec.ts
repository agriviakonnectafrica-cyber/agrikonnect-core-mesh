import { applyJitter, decideRetry, readRetryPolicy, RetryPolicySnapshot } from '../../src/domain/retry-policy';

/**
 * Politique de reprise — backoff exponentiel + jitter, **100 % paramétrée**.
 *
 * Les valeurs utilisées ici sont celles réellement servies par Vault ; le test
 * `lit les six paramètres de la politique depuis la configuration externe`
 * vérifie qu'aucun seuil n'est codé en dur : changer la configuration change
 * le comportement.
 */
const POLITIQUE: RetryPolicySnapshot = {
  maxAttempts: 10,
  baseDelayMs: 2_000,
  multiplier: 2,
  maxDelayMs: 300_000,
  maxElapsedMs: 1_800_000,
  jitter: 'full'
};

const NOW = new Date('2026-12-10T12:00:00.000Z');
const START = new Date('2026-12-10T11:59:00.000Z');

describe('Politique de reprise', () => {
  describe('effort exponentiel', () => {
    it('produit 2s, 4s, 8s, 16s pour les tentatives 1 à 4 (sans jitter)', () => {
      const attendus = [2_000, 4_000, 8_000, 16_000];
      attendus.forEach((attendu, index) => {
        const decision = decideRetry(index + 1, START, NOW, () => 0.5, { ...POLITIQUE, jitter: 'none' });
        expect(decision.retry).toBe(true);
        expect(decision.nominalDelayMs).toBe(attendu);
        expect(decision.delayMs).toBe(attendu);
        // nextAttemptAt = now + délai, en RFC 3339 UTC.
        expect(decision.nextAttemptAt).toBe(new Date(NOW.getTime() + attendu).toISOString());
      });
    });

    it('plafonne le délai nominal à max_delay (PT5M)', () => {
      const decision = decideRetry(9, START, NOW, () => 0, { ...POLITIQUE, jitter: 'none' });
      expect(decision.nominalDelayMs).toBe(300_000);
    });
  });

  describe('jitter', () => {
    it('« full » borne le délai dans [0, nominal]', () => {
      for (const tirage of [0, 0.25, 0.5, 0.999]) {
        const decision = decideRetry(3, START, NOW, () => tirage, POLITIQUE);
        expect(decision.delayMs).toBeGreaterThanOrEqual(0);
        expect(decision.delayMs).toBeLessThanOrEqual(decision.nominalDelayMs);
      }
      expect(decideRetry(3, START, NOW, () => 0, POLITIQUE).delayMs).toBe(0);
    });

    it('« equal » borne le délai dans [nominal/2, nominal]', () => {
      const bas = decideRetry(4, START, NOW, () => 0, { ...POLITIQUE, jitter: 'equal' });
      const haut = decideRetry(4, START, NOW, () => 0.999, { ...POLITIQUE, jitter: 'equal' });
      expect(bas.delayMs).toBe(bas.nominalDelayMs / 2);
      expect(haut.delayMs).toBeLessThanOrEqual(haut.nominalDelayMs);
      expect(haut.delayMs).toBeGreaterThan(bas.delayMs);
    });

    it('ne produit jamais de délai négatif, même avec un aléa hors bornes', () => {
      expect(applyJitter(1_000, 'full', () => -5)).toBeGreaterThanOrEqual(0);
      expect(applyJitter(1_000, 'full', () => 7)).toBeLessThanOrEqual(1_000);
      expect(applyJitter(0, 'full', () => 0.9)).toBe(0);
      expect(() => applyJitter(-1, 'full', () => 0.5)).toThrow('Délai nominal invalide.');
    });

    it('disperse effectivement les délais (jitter non nul)', () => {
      const tirages = [0.05, 0.35, 0.65, 0.95];
      const delais = tirages.map((tirage) => decideRetry(5, START, NOW, () => tirage, POLITIQUE).delayMs);
      expect(new Set(delais).size).toBe(4);
    });
  });

  describe('bornes de renoncement', () => {
    it('bascule en définitif au 10e essai (max_attempts)', () => {
      const decision = decideRetry(10, START, NOW, () => 0.5, POLITIQUE);
      expect(decision.retry).toBe(false);
      expect(decision.reason).toBe('MAX_ATTEMPTS');
      expect(decision.delayMs).toBe(0);
    });

    it('bascule en définitif quand l’enveloppe max_elapsed est dépassée', () => {
      // 1re tentative il y a 29 min ; le délai suivant (5 min) ferait dépasser 30 min.
      const debutAncien = new Date(NOW.getTime() - 29 * 60_000);
      const decision = decideRetry(6, debutAncien, NOW, () => 0.5, POLITIQUE);
      expect(decision.retry).toBe(false);
      expect(decision.reason).toBe('MAX_ELAPSED');
    });

    it('continue tant que l’enveloppe max_elapsed est respectée', () => {
      const debutRecent = new Date(NOW.getTime() - 60_000);
      const decision = decideRetry(2, debutRecent, NOW, () => 0.5, POLITIQUE);
      expect(decision.retry).toBe(true);
      expect(decision.reason).toBe('RETRYABLE');
    });

    it('refuse un numéro de tentative invalide', () => {
      expect(() => decideRetry(0, START, NOW, () => 0.5, POLITIQUE)).toThrow('Numéro de tentative invalide.');
      expect(() => decideRetry(1.5, START, NOW, () => 0.5, POLITIQUE)).toThrow('Numéro de tentative invalide.');
    });
  });

  describe('absence de seuil codé en dur', () => {
    /** Double minimal de `ExternalConfigService` : seules les 6 clés comptent. */
    const configFactice = (overrides: Record<string, string> = {}) => {
      const valeurs: Record<string, string> = {
        'core.retry.max_attempts': '10',
        'core.retry.base_delay': 'PT2S',
        'core.retry.multiplier': '2',
        'core.retry.max_delay': 'PT5M',
        'core.retry.max_elapsed': 'PT30M',
        'core.retry.jitter': 'full',
        ...overrides
      };
      return {
        get: (key: string) => valeurs[key],
        getInt: (key: string) => Number(valeurs[key]),
        getDurationMs: (key: string) => {
          const match = /^PT(\d+)([SMH])$/.exec(valeurs[key]);
          if (!match) throw new Error(`durée invalide ${valeurs[key]}`);
          const facteur = match[2] === 'S' ? 1_000 : match[2] === 'M' ? 60_000 : 3_600_000;
          return Number(match[1]) * facteur;
        }
      } as never;
    };

    it('lit les six paramètres de la politique depuis la configuration externe', () => {
      const policy = readRetryPolicy(configFactice());
      expect(policy).toEqual({
        maxAttempts: 10, baseDelayMs: 2_000, multiplier: 2,
        maxDelayMs: 300_000, maxElapsedMs: 1_800_000, jitter: 'full'
      });
    });

    it('change de comportement quand la configuration change (aucun seuil figé)', () => {
      const policy = readRetryPolicy(configFactice({
        'core.retry.max_attempts': '3',
        'core.retry.base_delay': 'PT1S',
        'core.retry.jitter': 'none'
      }));
      expect(policy.maxAttempts).toBe(3);
      expect(policy.baseDelayMs).toBe(1_000);
      // 3e essai = plafond → définitif, alors qu'avec max_attempts=10 il serait rejoué.
      expect(decideRetry(3, NOW, NOW, () => 0.5, policy).retry).toBe(false);
      // base 1s : la 2e tentative attend 2s.
      expect(decideRetry(2, NOW, NOW, () => 0.5, policy).delayMs).toBe(2_000);
    });

    it('refuse une politique illisible plutôt que d’appliquer un défaut', () => {
      expect(() => readRetryPolicy(configFactice({ 'core.retry.jitter': 'random' }))).toThrow(/jitter externe/);
      expect(() => readRetryPolicy(configFactice({ 'core.retry.multiplier': '0.5' }))).toThrow(/multiplier/);
      expect(() => readRetryPolicy(configFactice({ 'core.retry.max_attempts': '0' }))).toThrow(/max_attempts/);
    });
  });
});
