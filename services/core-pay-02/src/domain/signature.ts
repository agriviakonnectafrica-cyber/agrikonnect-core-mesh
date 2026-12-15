/**
 * Vérification cryptographique des signatures de webhooks fournisseur.
 *
 * PRINCIPES (non négociables) :
 *  - Aucune clé n'est écrite dans le workspace : la référence (`secret_ref`) est
 *    un CHEMIN Vault KV v2, résolu à l'exécution par `SecretResolver`.
 *  - La comparaison du sceau est à TEMPS CONSTANT (`timingSafeEqual`) : une
 *    comparaison naïve divulguerait la position du premier octet divergent.
 *  - Le corps signé est celui RÉELLEMENT reçu (octets bruts), jamais une
 *    re-sérialisation : un ordre de clés différent produirait un faux rejet.
 *  - Un fournisseur non déclaré au catalogue n'est JAMAIS « accepté par défaut » :
 *    il part en quarantaine (REJECTED_UNKNOWN_PROVIDER).
 *  - La fenêtre anti-rejeu temporelle est lue du catalogue
 *    (`core.webhook.timestamp_window` = PT5M) : aucune valeur codée en dur.
 *
 * Algorithme : HMAC-SHA256 (catalogue `core.webhook.signature_algorithm`).
 * Le message canonique signé est `<timestamp>.<corps brut>` — convention
 * d'horodatage signé qui empêche le rejeu d'un corps ancien sous une nouvelle
 * date d'envoi.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export type SignatureAlgorithm = 'HMAC_SHA256';

export interface ProviderSignaturePolicy {
  /** Code fournisseur tel qu'il apparaît dans l'URL. */
  readonly providerCode: string;
  /** Environnement fournisseur (`sandbox`, `production`, …). */
  readonly environment: string;
  /** Type de la ressource de clé : `VAULT_TRANSIT` ou `VAULT_KV_V2`. */
  readonly keyStorage: 'VAULT_TRANSIT' | 'VAULT_KV_V2';
  /**
   * Référence de clé.
   *  - `VAULT_KV_V2`   : chemin Vault KV v2, ex. `agrikonnect/test/pay-02/providers/xxx#webhook_secret`
   *  - `VAULT_TRANSIT` : nom de clé Transit, ex. `pay02-webhook-signing`
   */
  readonly secretReference: string;
  /** Algorithme attendu pour ce fournisseur. */
  readonly algorithm: SignatureAlgorithm;
  /**
   * Fenêtre d'acceptation du timestamp signé, en millisecondes.
   * Fournie par le catalogue (`core.webhook.timestamp_window`), jamais constante.
   */
  readonly timestampWindowMs: number;
  /** Tolérance de décalage d'horloge acceptable côté fournisseur (ms). */
  readonly clockSkewMs: number;
}

export interface SignatureVerificationInput {
  /** Corps brut reçu, octet pour octet. */
  readonly rawBody: Buffer;
  /** Valeur de l'en-tête `X-Provider-Signature`. */
  readonly providedSignature: string | null;
  /** Valeur de l'en-tête `X-Provider-Timestamp` (epoch secondes ou RFC 3339). */
  readonly providedTimestamp: string | null;
  /** Instant de référence (injectable pour les tests déterministes). */
  readonly nowMs: number;
}

export type SignatureVerdictCode =
  | 'VALID'
  | 'MISSING_SIGNATURE'
  | 'MISSING_TIMESTAMP'
  | 'MALFORMED_SIGNATURE'
  | 'MALFORMED_TIMESTAMP'
  | 'TIMESTAMP_OUT_OF_WINDOW'
  | 'ALGORITHM_MISMATCH'
  | 'SIGNATURE_MISMATCH'
  | 'UNKNOWN_PROVIDER'
  | 'KEY_UNAVAILABLE';

export interface SignatureVerdict {
  readonly valid: boolean;
  readonly code: SignatureVerdictCode;
  /** Message expurgé : ne contient jamais la clé, ni la signature reçue. */
  readonly message: string;
  /** Horodatage fournisseur normalisé (ISO) lorsque lisible. */
  readonly providerTimestamp: string | null;
}

/**
 * Valeur de clé prête à signer. Le matériel secret reste en mémoire du
 * processus : il n'est ni journalisé, ni sérialisé, ni retourné par l'API.
 */
export interface SignatureKeyMaterial {
  /** Secret HMAC (KV v2) — exclusif avec `transitKeyName`. */
  readonly secret: Buffer | null;
  /** Nom de clé Transit — exclusif avec `secret`. */
  readonly transitKeyName: string | null;
  /** Version de la clé, pour tracer la rotation sans divulguer le secret. */
  readonly keyVersion: string;
}

/** Séparateur du message canonique signé : `<timestamp>.<corps>`. */
export const SIGNATURE_MESSAGE_SEPARATOR = '.';

/** Construit le message canonique signé à partir du corps brut. */
export function canonicalSignatureMessage(timestamp: string, rawBody: Buffer): Buffer {
  return Buffer.concat([Buffer.from(`${timestamp}${SIGNATURE_MESSAGE_SEPARATOR}`, 'utf8'), rawBody]);
}

/**
 * Interprète l'en-tête de signature.
 *
 * Formats acceptés :
 *  - `sha256=<hex>`  (convention la plus répandue)
 *  - `<hex>`         (nu)
 * Tout autre préfixe d'algorithme est refusé (ALGORITHM_MISMATCH) : on
 * n'accepte pas silencieusement un algorithme faible annoncé par l'appelant.
 */
export function parseProvidedSignature(raw: string | null): { ok: true; hex: string } | { ok: false; code: SignatureVerdictCode } {
  if (raw === null || raw.trim().length === 0) return { ok: false, code: 'MISSING_SIGNATURE' };
  const trimmed = raw.trim();
  const match = /^(?:sha256=)?([0-9a-fA-F]{64})$/.exec(trimmed);
  if (!match) {
    // Un préfixe connu mais un digest invalide, ou un autre algorithme déclaré.
    if (/^[A-Za-z0-9_-]+=/.test(trimmed)) return { ok: false, code: 'ALGORITHM_MISMATCH' };
    return { ok: false, code: 'MALFORMED_SIGNATURE' };
  }
  return { ok: true, hex: match[1]!.toLowerCase() };
}

/**
 * Normalise l'horodatage fournisseur en millisecondes epoch.
 * Accepte : secondes epoch (10 chiffres), millisecondes epoch (13 chiffres)
 * ou RFC 3339.
 */
export function parseProviderTimestamp(raw: string | null): { ok: true; ms: number; iso: string } | { ok: false; code: SignatureVerdictCode } {
  if (raw === null || raw.trim().length === 0) return { ok: false, code: 'MISSING_TIMESTAMP' };
  const trimmed = raw.trim();
  if (/^\d{10}$/.test(trimmed)) {
    const ms = Number(trimmed) * 1000;
    return { ok: true, ms, iso: new Date(ms).toISOString() };
  }
  if (/^\d{13}$/.test(trimmed)) {
    const ms = Number(trimmed);
    return { ok: true, ms, iso: new Date(ms).toISOString() };
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(trimmed)) {
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) return { ok: true, ms, iso: new Date(ms).toISOString() };
  }
  return { ok: false, code: 'MALFORMED_TIMESTAMP' };
}

/**
 * Contrôle la fenêtre anti-rejeu.
 *
 * Une signature valide sur un corps ancien reste une signature valide : c'est
 * la fenêtre temporelle qui empêche le rejeu. On refuse donc tout horodatage
 * sorti de `[now - window - skew, now + skew]`.
 */
export function withinReplayWindow(
  providerMs: number,
  nowMs: number,
  windowMs: number,
  skewMs: number
): boolean {
  if (!Number.isFinite(providerMs) || !Number.isFinite(nowMs)) return false;
  if (windowMs <= 0) return false;
  const age = nowMs - providerMs;
  // Trop ancien : au-delà de la fenêtre augmentée de la tolérance d'horloge.
  if (age > windowMs + skewMs) return false;
  // Trop dans le futur : au-delà de la tolérance d'horloge.
  if (age < -skewMs) return false;
  return true;
}

/**
 * Compare deux sceaux HMAC à temps constant.
 * Les longueurs doivent coïncider : `timingSafeEqual` lève sinon, ce qui
 * constituerait en soi une fuite (oracle de longueur) — on normalise donc.
 */
export function constantTimeEqual(expectedHex: string, providedHex: string): boolean {
  if (expectedHex.length !== providedHex.length) return false;
  const expected = Buffer.from(expectedHex, 'hex');
  const provided = Buffer.from(providedHex, 'hex');
  if (expected.length !== provided.length) return false;
  return timingSafeEqual(expected, provided);
}

/** Calcule le sceau HMAC-SHA256 d'un message avec un secret KV v2. */
export function computeHmacSha256(secret: Buffer, message: Buffer): string {
  return createHmac('sha256', secret).update(message).digest('hex');
}

/**
 * Évalue une signature à partir du matériel de clé déjà résolu.
 *
 * Séparé de la résolution Vault pour rendre la logique testable sans réseau —
 * mais l'intégration, elle, passe bien par Vault réel.
 */
export function verifySignatureWithKey(
  policy: ProviderSignaturePolicy,
  key: SignatureKeyMaterial,
  input: SignatureVerificationInput
): SignatureVerdict {
  const parsedSignature = parseProvidedSignature(input.providedSignature);
  if (!parsedSignature.ok) {
    return verdict(false, parsedSignature.code, messageFor(parsedSignature.code), null);
  }

  const parsedTimestamp = parseProviderTimestamp(input.providedTimestamp);
  if (!parsedTimestamp.ok) {
    return verdict(false, parsedTimestamp.code, messageFor(parsedTimestamp.code), null);
  }

  // Fenêtre AVANT le calcul : un rejeu ne doit pas consommer de ressource crypto.
  if (!withinReplayWindow(parsedTimestamp.ms, input.nowMs, policy.timestampWindowMs, policy.clockSkewMs)) {
    return verdict(false, 'TIMESTAMP_OUT_OF_WINDOW', messageFor('TIMESTAMP_OUT_OF_WINDOW'), parsedTimestamp.iso);
  }

  if (policy.algorithm !== 'HMAC_SHA256') {
    return verdict(false, 'ALGORITHM_MISMATCH', messageFor('ALGORITHM_MISMATCH'), parsedTimestamp.iso);
  }

  // La signature Transit n'est pas calculée localement : elle est déléguée.
  if (key.transitKeyName !== null) {
    return verdict(false, 'KEY_UNAVAILABLE', 'Signature Transit non vérifiable localement.', parsedTimestamp.iso);
  }
  if (key.secret === null) {
    return verdict(false, 'KEY_UNAVAILABLE', messageFor('KEY_UNAVAILABLE'), parsedTimestamp.iso);
  }

  // Le timestamp signé est la valeur BRUTE reçue, pas la forme normalisée :
  // le fournisseur a signé exactement ce qu'il a envoyé.
  const message = canonicalSignatureMessage(input.providedTimestamp!.trim(), input.rawBody);
  const expected = computeHmacSha256(key.secret, message);

  if (!constantTimeEqual(expected, parsedSignature.hex)) {
    return verdict(false, 'SIGNATURE_MISMATCH', messageFor('SIGNATURE_MISMATCH'), parsedTimestamp.iso);
  }
  return verdict(true, 'VALID', 'Signature vérifiée.', parsedTimestamp.iso);
}

function verdict(valid: boolean, code: SignatureVerdictCode, message: string, providerTimestamp: string | null): SignatureVerdict {
  return Object.freeze({ valid, code, message, providerTimestamp });
}

function messageFor(code: SignatureVerdictCode): string {
  switch (code) {
    case 'MISSING_SIGNATURE':
      return "En-tête de signature absent.";
    case 'MISSING_TIMESTAMP':
      return "En-tête d'horodatage fournisseur absent.";
    case 'MALFORMED_SIGNATURE':
      return 'Signature de forme invalide.';
    case 'MALFORMED_TIMESTAMP':
      return 'Horodatage fournisseur illisible.';
    case 'TIMESTAMP_OUT_OF_WINDOW':
      return 'Horodatage hors de la fenêtre anti-rejeu.';
    case 'ALGORITHM_MISMATCH':
      return 'Algorithme de signature non supporté.';
    case 'SIGNATURE_MISMATCH':
      return 'Signature invalide.';
    case 'UNKNOWN_PROVIDER':
      return 'Fournisseur non déclaré au catalogue.';
    case 'KEY_UNAVAILABLE':
      return 'Matériel de clé indisponible pour ce fournisseur.';
    case 'VALID':
      return 'Signature vérifiée.';
    default:
      return 'Signature non vérifiée.';
  }
}
