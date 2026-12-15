// ============================================================================
// REPRISE DES SYNCHRONISATIONS INTERROMPUES — politique de nouvelles tentatives
//
// Backoff exponentiel avec plafond et gigue (jitter). La gigue évite que
// plusieurs appareils d'un village reviennent tous en même temps sur un
// réseau rural étroit.
// ============================================================================

export const DEFAULT_RETRY = Object.freeze({
  maxAttempts: 8,
  baseDelayMs: 1_000,
  maxDelayMs: 5 * 60 * 1_000,
  jitterRatio: 0.3,
});

/**
 * Délai avant la prochaine tentative.
 * @param {number} attempt  numéro de tentative déjà consommée (1 = après le 1er échec)
 * @param {object} [policy]
 * @param {() => number} [random]
 */
export function nextDelay(attempt, policy = DEFAULT_RETRY, random = Math.random) {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const raw = policy.baseDelayMs * 2 ** (safeAttempt - 1);
  const capped = Math.min(raw, policy.maxDelayMs);
  const jitter = capped * policy.jitterRatio * (random() * 2 - 1);
  return Math.max(policy.baseDelayMs, Math.round(capped + jitter));
}

/** Décide s'il faut réessayer, ou abandonner (=> SYNC_FAILED). */
export function shouldRetry(attempt, error, policy = DEFAULT_RETRY) {
  if (attempt >= policy.maxAttempts) return false;
  // Ces erreurs ne guériront pas en réessayant : inutile de marteler le réseau.
  const fatal = ['AUTH_REQUIRED', 'PROFILE_REQUIRED', 'SCIENTIFIC_IMMUTABLE',
                 'UNKNOWN_ENTITY', 'UNKNOWN_KIND', 'MALFORMED_OPERATION', 'CONTRACT'];
  const code = error?.code ?? error?.reason ?? '';
  if (fatal.includes(code)) return false;
  // Erreur de transport connue : on réessaie.
  if (error?.kind === 'network' || error?.kind === 'server' || error?.kind === 'timeout') return true;
  // Par défaut : réseau incertain => réessai prudent.
  return true;
}

export function isFatal(error) {
  return !shouldRetry(DEFAULT_RETRY.maxAttempts, error);
}
