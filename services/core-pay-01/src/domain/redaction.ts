/**
 * Masquage intégral des données sensibles et financières.
 *
 * Exigences :
 *  - RES-04 / D01..D04 : aucun secret (clé API, mot de passe, jeton, clé privée)
 *    ne doit apparaître en clair dans une interaction, un log ou une erreur.
 *  - D08 : les enveloppes d'erreur ne divulguent ni secret ni donnée financière.
 *  - Le DDL interdit déjà ces clés dans `configuration_parameters` et
 *    `configuration_snapshot` (`ck_..._no_inline_secret`) ; ce module est la
 *    seconde barrière, côté application, avant toute sérialisation.
 */

/** Clés dont la valeur ne doit JAMAIS être sérialisée (comparaison insensible à la casse). */
const SECRET_KEY_TOKENS = Object.freeze([
  'password',
  'passwd',
  'secret',
  'token',
  'apikey',
  'api_key',
  'privatekey',
  'private_key',
  'clientsecret',
  'client_secret',
  'credential',
  'authorization',
  'auth_header',
  'bearer',
  'signature',
  'hmac',
  'pin',
  'cvv',
  'pan',
  'card_number',
  'cardnumber',
  'iban',
  'msisdn',
  'phone'
]);

/** Marqueur unique, jamais confondu avec une valeur métier. */
export const REDACTED = '[REDACTED]';

/** Longueur maximale d'une chaîne conservée dans un journal d'interaction. */
export const MAX_LOGGED_STRING = 512;

export interface RedactionLimits {
  readonly maxStringLength?: number;
  readonly maxDepth?: number;
  readonly maxKeys?: number;
}

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9_]/g, '');
}

/** Vrai si la clé désigne une donnée secrète. */
export function isSecretKey(key: string): boolean {
  const normalized = normalizeKey(key);
  return SECRET_KEY_TOKENS.some((token) => normalized.includes(token));
}

/** Vrai si la clé désigne une donnée financière (montant, IBAN, PAN, MSISDN…). */
export function isFinancialKey(key: string): boolean {
  const normalized = normalizeKey(key);
  return ['amount', 'currency', 'iban', 'pan', 'cardnumber', 'msisdn', 'balance'].some((token) => normalized.includes(token));
}

/**
 * Masque récursivement une structure.
 *
 * - Toute valeur dont la clé est secrète devient `[REDACTED]` (jamais tronquée,
 *   jamais partiellement divulguée).
 * - Les chaînes sont tronquées à `maxStringLength`.
 * - La profondeur et le nombre de clés sont bornés (protection contre les
 *   charges adversariales).
 */
export function redact(value: unknown, limits: RedactionLimits = {}): unknown {
  const maxStringLength = limits.maxStringLength ?? MAX_LOGGED_STRING;
  const maxDepth = limits.maxDepth ?? 8;
  const maxKeys = limits.maxKeys ?? 100;

  const walk = (node: unknown, depth: number): unknown => {
    if (node === null || node === undefined) return node;
    if (typeof node === 'string') return node.length > maxStringLength ? `${node.slice(0, maxStringLength)}…` : node;
    if (typeof node === 'number' || typeof node === 'boolean') return node;
    if (typeof node === 'bigint') return node.toString();
    if (depth >= maxDepth) return '[TRUNCATED_DEPTH]';
    if (Array.isArray(node)) return node.slice(0, maxKeys).map((entry) => walk(entry, depth + 1));
    if (typeof node === 'object') {
      const source = node as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      let count = 0;
      for (const [key, entry] of Object.entries(source)) {
        if (count >= maxKeys) {
          out._truncated = true;
          break;
        }
        count += 1;
        out[key] = isSecretKey(key) ? REDACTED : walk(entry, depth + 1);
      }
      return out;
    }
    return '[UNSERIALIZABLE]';
  };

  return walk(value, 0);
}

/** Masquage d'une chaîne destinée à un journal (troncature + neutralisation de motif). */
export function redactString(value: string, maxLength = MAX_LOGGED_STRING): string {
  const truncated = value.length > maxLength ? `${value.slice(0, maxLength)}…` : value;
  return truncated.replace(/(bearer\s+)[A-Za-z0-9._-]+/gi, `$1${REDACTED}`);
}

/**
 * Masque une référence de secret (`secret_ref`) : on conserve le préfixe de
 * chemin Vault (utile au diagnostic) mais jamais la valeur pointée.
 * Ex. `secret/data/agrikonnect/pay/psp-x#api_key` → `secret/data/…/psp-x#api_key`
 */
export function redactSecretReference(reference: string): string {
  const hashIndex = reference.indexOf('#');
  const path = hashIndex >= 0 ? reference.slice(0, hashIndex) : reference;
  const fragment = hashIndex >= 0 ? reference.slice(hashIndex) : '';
  const segments = path.split('/');
  if (segments.length <= 3) return `${path}${fragment}`;
  return `${segments[0]}/…/${segments[segments.length - 1]}${fragment}`;
}

/**
 * Vérifie qu'une structure ne contient aucune clé interdite par le DDL
 * (`ck_payment_connector_configuration_no_inline_secret` et son homologue sur
 * `configuration_snapshot`).
 */
export const DDL_FORBIDDEN_KEYS = Object.freeze(['password', 'secret', 'token', 'private_key', 'client_secret']);

export function hasDdlForbiddenKey(value: Record<string, unknown>): boolean {
  return Object.keys(value).some((key) => DDL_FORBIDDEN_KEYS.includes(key.toLowerCase()));
}
