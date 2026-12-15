import { ExternalConfigService } from '@agrikonnect/core-common';

/**
 * Politique de reprise — **100 % paramétrée par Vault** (RES-12).
 *
 * Aucun seuil n'est codé en dur : les 6 valeurs proviennent du catalogue des
 * 81 paramètres externes (`core.retry.*`). Le service refuse de démarrer si un
 * paramètre est absent, vide ou non interprétable.
 *
 * Politique retenue (paramètres du catalogue) :
 *   - `core.retry.max_attempts`        (10)
 *   - `core.retry.base_delay`          (PT2S)
 *   - `core.retry.multiplier`          (2)
 *   - `core.retry.max_delay`           (PT5M)
 *   - `core.retry.max_elapsed`         (PT30M)
 *   - `core.retry.jitter`              (`full`)
 */
export interface RetryPolicySnapshot {
  maxAttempts: number;
  baseDelayMs: number;
  multiplier: number;
  maxDelayMs: number;
  maxElapsedMs: number;
  jitter: 'full' | 'equal' | 'none';
}

export function readRetryPolicy(config: ExternalConfigService): RetryPolicySnapshot {
  const jitterRaw = config.get('core.retry.jitter').trim().toLowerCase();
  if (jitterRaw !== 'full' && jitterRaw !== 'equal' && jitterRaw !== 'none') {
    throw new Error(`Politique de jitter externe non interprétable : core.retry.jitter=${jitterRaw}`);
  }
  const multiplier = Number(config.get('core.retry.multiplier'));
  if (!Number.isFinite(multiplier) || multiplier < 1) {
    throw new Error('core.retry.multiplier doit être un nombre ≥ 1.');
  }
  const maxAttempts = config.getInt('core.retry.max_attempts');
  if (maxAttempts < 1) throw new Error('core.retry.max_attempts doit être ≥ 1.');
  return Object.freeze({
    maxAttempts,
    baseDelayMs: config.getDurationMs('core.retry.base_delay'),
    multiplier,
    maxDelayMs: config.getDurationMs('core.retry.max_delay'),
    maxElapsedMs: config.getDurationMs('core.retry.max_elapsed'),
    jitter: jitterRaw
  }) as RetryPolicySnapshot;
}

export interface RetryDecision {
  /** `false` ⇒ l'issue est définitive : bascule DLQ. */
  retry: boolean;
  /** Délai effectif (déjà jittéé) avant la prochaine tentative — 0 si non rejouable. */
  delayMs: number;
  /** Prochaine date de disponibilité, RFC 3339 UTC. */
  nextAttemptAt: string;
  /** Effort exponentiel non jitté (utile aux preuves et au diagnostic). */
  nominalDelayMs: number;
  attempt: number;
  reason: 'RETRYABLE' | 'MAX_ATTEMPTS' | 'MAX_ELAPSED';
}

/**
 * Calcule la décision de reprise pour une tentative qui vient d'échouer.
 *
 * @param attempt        numéro de la tentative qui a échoué (1-based)
 * @param startedAt      instant RFC 3339 du premier essai du job
 * @param now            instant RFC 3339 courant
 * @param random         source d'aléa injectable (testabilité déterministe)
 * @param policy         politique lue depuis Vault
 */
export function decideRetry(
  attempt: number,
  startedAt: Date,
  now: Date,
  random: () => number,
  policy: RetryPolicySnapshot
): RetryDecision {
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error('Numéro de tentative invalide.');
  const nextAttemptAt = (ms: number): string => new Date(now.getTime() + ms).toISOString();

  if (attempt >= policy.maxAttempts) {
    return { retry: false, delayMs: 0, nextAttemptAt: now.toISOString(), nominalDelayMs: 0, attempt, reason: 'MAX_ATTEMPTS' };
  }
  // Effort exponentiel borné : base × multiplier^(attempt-1), plafonné à maxDelay.
  const exponential = Math.min(policy.baseDelayMs * Math.pow(policy.multiplier, attempt - 1), policy.maxDelayMs);
  const elapsed = now.getTime() - startedAt.getTime();
  if (elapsed + exponential > policy.maxElapsedMs) {
    return {
      retry: false,
      delayMs: 0,
      nextAttemptAt: now.toISOString(),
      nominalDelayMs: Math.round(exponential),
      attempt,
      reason: 'MAX_ELAPSED'
    };
  }
  const delayMs = applyJitter(exponential, policy.jitter, random);
  return {
    retry: true,
    delayMs,
    nextAttemptAt: nextAttemptAt(delayMs),
    nominalDelayMs: Math.round(exponential),
    attempt,
    reason: 'RETRYABLE'
  };
}

/**
 * Jitter appliqué au délai nominal.
 *  - `full`  : uniforme sur [0, délai] (AWS « full jitter ») — dispersion maximale ;
 *  - `equal` : uniforme sur [délai/2, délai] ;
 *  - `none`  : délai nominal (déconseillé, conservé pour les campagnes de mesure).
 * Le résultat est toujours ≥ 0 et ≤ maxDelay, jamais négatif.
 */
export function applyJitter(nominalMs: number, jitter: RetryPolicySnapshot['jitter'], random: () => number): number {
  if (!Number.isFinite(nominalMs) || nominalMs < 0) throw new Error('Délai nominal invalide.');
  const r = Math.min(Math.max(random(), 0), 1 - Number.EPSILON);
  if (jitter === 'none') return Math.round(nominalMs);
  if (jitter === 'equal') return Math.round(nominalMs / 2 + r * (nominalMs / 2));
  return Math.round(r * nominalMs);
}
