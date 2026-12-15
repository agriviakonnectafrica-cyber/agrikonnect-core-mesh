/**
 * Résultats partiels, retry, backoff et DLQ — CORE-INT-01.
 *
 * ARBITRAGE D3 (`CORE-LOT8-BLOCKER-ARBITRAGE-001` + ADDENDUM-001, 11 déc. 2026) :
 *   `result_summary` = `{totalRecords, succeededRecords, failedRecords, errorCount, truncated}`
 *   avec contrainte explicite : **résumé minimisé, sans payload métier sensible**.
 *
 * Le Physical Design (ligne 195) dit : « résumé minimisé, sans payload métier
 * sensible » ; l'index GIN `idx_integration_execution_result_jsonb` prouve que la
 * forme est **interrogée**, donc contractuelle. D'où un schéma strict, fermé
 * (`additionalProperties: false`).
 *
 * RETRY / BACKOFF : entièrement pilotés par Vault §catalogue 81 :
 *   core.retry.max_attempts, core.retry.base_delay, core.retry.multiplier,
 *   core.retry.max_delay, core.retry.max_elapsed, core.retry.jitter.
 * Aucune valeur numérique n'est écrite en dur dans ce module.
 */

/** Schéma du résumé — exactement les 5 champs approuvés, aucun autre. */
export interface ResultSummary extends Record<string, unknown> {
  totalRecords: number;
  succeededRecords: number;
  failedRecords: number;
  errorCount: number;
  truncated: boolean;
}

export const RESULT_SUMMARY_FIELDS = [
  'totalRecords', 'succeededRecords', 'failedRecords', 'errorCount', 'truncated'
] as const;

/**
 * Champs INTERDITS dans un résumé : un résumé de résultat n'est PAS un
 * entrepôt. On refuse toute clé qui ressemblerait à une charge métier ou à
 * un secret — cohérent avec `ck_integration_execution_snapshot_no_inline_secret`.
 */
const FORBIDDEN_SUMMARY_KEYS = [
  'password', 'secret', 'token', 'private_key', 'privatekey', 'client_secret', 'clientsecret',
  'payload', 'records', 'rows', 'data', 'body', 'content', 'authorization', 'credential'
];

export class ResultSummaryError extends Error {}

/** Valide un résumé candidat. Lève `ResultSummaryError` au premier écart. */
export function validateResultSummary(value: unknown): ResultSummary {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ResultSummaryError('result_summary doit être un objet.');
  }
  const source = value as Record<string, unknown>;
  const keys = Object.keys(source);
  const unknownKeys = keys.filter((key) => !(RESULT_SUMMARY_FIELDS as readonly string[]).includes(key));
  if (unknownKeys.length > 0) {
    throw new ResultSummaryError(`result_summary : champ hors schéma approuvé (${unknownKeys.join(', ')}).`);
  }
  const lower = keys.map((k) => k.toLowerCase());
  const forbidden = lower.filter((key) => FORBIDDEN_SUMMARY_KEYS.includes(key));
  if (forbidden.length > 0) {
    throw new ResultSummaryError('result_summary : contenu métier ou secret interdit dans un résumé.');
  }
  for (const field of ['totalRecords', 'succeededRecords', 'failedRecords', 'errorCount'] as const) {
    const raw = source[field];
    if (raw === undefined) throw new ResultSummaryError(`result_summary : champ obligatoire absent (${field}).`);
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0) {
      throw new ResultSummaryError(`result_summary : ${field} doit être un entier positif ou nul.`);
    }
  }
  if (typeof source.truncated !== 'boolean') {
    throw new ResultSummaryError('result_summary : truncated doit être un booléen.');
  }
  const summary = source as ResultSummary;
  if (summary.succeededRecords + summary.failedRecords > summary.totalRecords) {
    throw new ResultSummaryError('result_summary : succès + échecs dépasse le total.');
  }
  if (summary.errorCount > summary.failedRecords) {
    // Une erreur sans échec de ligne serait incohérente ; une ligne peut échouer
    // avec plusieurs erreurs, mais pas l'inverse.
    throw new ResultSummaryError('result_summary : errorCount dépasse failedRecords.');
  }
  return Object.freeze({
    totalRecords: summary.totalRecords,
    succeededRecords: summary.succeededRecords,
    failedRecords: summary.failedRecords,
    errorCount: summary.errorCount,
    truncated: summary.truncated
  });
}

/** Construit un résumé sûr à partir de compteurs bruts. */
export function buildResultSummary(input: {
  totalRecords: number;
  succeededRecords: number;
  failedRecords: number;
  errorCount: number;
  truncated?: boolean;
}): ResultSummary {
  return validateResultSummary({
    totalRecords: input.totalRecords,
    succeededRecords: input.succeededRecords,
    failedRecords: input.failedRecords,
    errorCount: input.errorCount,
    truncated: input.truncated ?? false
  });
}

/**
 * Décision d'issue d'une exécution à partir du résumé.
 *
 * - échecs = 0                      → SUCCEEDED
 * - échecs > 0 mais succès > 0      → PARTIALLY_SUCCEEDED
 * - succès = 0 et échecs > 0        → FAILED
 *
 * Une exécution sans aucune ligne (totalRecords = 0) est SUCCEEDED : rien à
 * faire n'est pas un échec.
 */
export function outcomeFromSummary(summary: ResultSummary): 'SUCCEEDED' | 'PARTIALLY_SUCCEEDED' | 'FAILED' {
  if (summary.failedRecords === 0) return 'SUCCEEDED';
  if (summary.succeededRecords > 0) return 'PARTIALLY_SUCCEEDED';
  return 'FAILED';
}

// ─────────────────────────── retry / backoff / DLQ ───────────────────────────

/** Paramètres de reprise — **tous** issus de Vault (catalogue 81). */
export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly multiplier: number;
  readonly maxDelayMs: number;
  readonly maxElapsedMs: number;
  readonly jitter: 'NONE' | 'FULL' | 'EQUAL';
}

/** Borne le délai calculé : jamais sous base, jamais au-delà de max_delay. */
export function clampDelayMs(delayMs: number, policy: RetryPolicy): number {
  if (!Number.isFinite(delayMs)) return policy.maxDelayMs;
  return Math.min(Math.max(0, delayMs), policy.maxDelayMs);
}

/**
 * Délai avant la tentative `attempt + 1`.
 *
 * Formule exponentielle : `base * multiplier^(attempt-1)`, bornée par
 * `max_delay`. Le jitter est appliqué **après** bornage pour ne jamais
 * dépasser `max_delay`.
 *
 * `random` est injecté pour rendre le calcul testable sans flakiness.
 */
export function computeBackoffMs(
  attempt: number,
  policy: RetryPolicy,
  random: () => number = Math.random
): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new RangeError('attempt doit être un entier >= 1.');
  }
  const raw = policy.baseDelayMs * Math.pow(policy.multiplier, attempt - 1);
  const bounded = clampDelayMs(raw, policy);
  switch (policy.jitter) {
    case 'NONE':
      return Math.round(bounded);
    case 'FULL':
      // Jitter complet : uniforme dans [0, bounded].
      return Math.round(bounded * random());
    case 'EQUAL':
      // Jitter égal : uniforme dans [bounded/2, bounded].
      return Math.round(bounded / 2 + (bounded / 2) * random());
    default:
      return Math.round(bounded);
  }
}

/** Vrai si le budget de tentatives est épuisé. */
export function attemptsExhausted(attemptCount: number, policy: RetryPolicy): boolean {
  return attemptCount >= policy.maxAttempts;
}

/** Vrai si le budget de temps écoulé est épuisé. */
export function elapsedExhausted(elapsedMs: number, policy: RetryPolicy): boolean {
  return elapsedMs >= policy.maxElapsedMs;
}

/**
 * Issue d'une tentative en échec : reprise planifiée ou mise en DLQ.
 *
 * La DLQ n'est pas une table dédiée : elle est matérialisée par
 * `execution_status = 'FAILED'` **après épuisement**, conformément au CHECK
 * des états (il n'existe pas d'état `DEAD_LETTER` pour une exécution — cet
 * état n'existe que pour l'Outbox, `ck_technical_outbox_event_status`).
 */
export type RetryDecision =
  | { kind: 'RETRY'; nextDelayMs: number; nextAttempt: number }
  | { kind: 'DEAD_LETTER'; reason: 'ATTEMPTS_EXHAUSTED' | 'ELAPSED_EXHAUSTED'; attempts: number };

export function decideRetry(input: {
  attemptCount: number;
  elapsedMs: number;
  retryable: boolean;
  policy: RetryPolicy;
  random?: () => number;
}): RetryDecision {
  const { attemptCount, elapsedMs, retryable, policy } = input;
  if (!retryable) {
    return { kind: 'DEAD_LETTER', reason: 'ATTEMPTS_EXHAUSTED', attempts: attemptCount };
  }
  if (attemptsExhausted(attemptCount, policy)) {
    return { kind: 'DEAD_LETTER', reason: 'ATTEMPTS_EXHAUSTED', attempts: attemptCount };
  }
  if (elapsedExhausted(elapsedMs, policy)) {
    return { kind: 'DEAD_LETTER', reason: 'ELAPSED_EXHAUSTED', attempts: attemptCount };
  }
  const nextAttempt = attemptCount + 1;
  const nextDelayMs = computeBackoffMs(nextAttempt, policy, input.random);
  return { kind: 'RETRY', nextDelayMs, nextAttempt };
}

/** Catégories d'erreur acceptées par `integration_error.error_category`. */
export const ERROR_CATEGORIES = [
  'CONNECTIVITY',
  'AUTHENTICATION',
  'VALIDATION',
  'TRANSFORMATION',
  'TIMEOUT',
  'RATE_LIMIT',
  'REMOTE',
  'INTERNAL'
] as const;

export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

export function isErrorCategory(value: string): value is ErrorCategory {
  return (ERROR_CATEGORIES as readonly string[]).includes(value);
}

/** Une erreur est-elle retryable par nature ? (bornée par erreur, pas par config) */
export function isNaturallyRetryable(category: ErrorCategory): boolean {
  switch (category) {
    case 'CONNECTIVITY':
    case 'TIMEOUT':
    case 'RATE_LIMIT':
    case 'REMOTE':
      return true;
    case 'AUTHENTICATION':
    case 'VALIDATION':
    case 'TRANSFORMATION':
    case 'INTERNAL':
      return false;
    default:
      return false;
  }
}
