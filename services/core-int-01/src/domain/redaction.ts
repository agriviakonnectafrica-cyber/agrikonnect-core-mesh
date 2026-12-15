/**
 * Expurgation des secrets avant journalisation, audit et persistance — CORE-INT-01.
 *
 * RÈGLE ABSOLUE : zéro secret en clair, où que ce soit.
 * La base elle-même refuse les clés sensibles dans les snapshots et les
 * paramètres de connecteur (`ck_connector_configuration_no_inline_secret`,
 * `ck_integration_execution_snapshot_no_inline_secret`). Cette couche est la
 * seconde barrière : elle agit AVANT la base, sur le journal, l'audit et les
 * charges d'événements.
 */

const SECRET_KEY_PATTERN = /(pass(?:word|wd)?|secret|token|api[-_]?key|private[-_]?key|client[-_]?secret|credential|authorization|bearer|signature|dsn|connection[-_]?string)/i;

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /^Bearer\s+\S+/i,
  /^Basic\s+\S+/i,
  /^sk_(?:live|test)_[A-Za-z0-9]+/,
  /^eyJ[A-Za-z0-9_-]{10,}\./,
  /^vault:v\d+:/,
  /^https?:\/\/[^\s:@]+:[^\s:@]+@/i,
  /^-----BEGIN [A-Z ]*PRIVATE KEY-----/
];

export const REDACTED = '[REDACTED]';

function looksLikeSecretValue(value: string): boolean {
  return SECRET_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

function isSecretKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

/**
 * Expurge récursivement. Profondeur bornée : au-delà, la valeur est remplacée
 * par un marqueur — une structure trop profonde est elle-même suspecte.
 */
export function redact(value: unknown, depth = 0, key = ''): unknown {
  if (depth > 8) return REDACTED;
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    if (key && isSecretKey(key)) return REDACTED;
    return looksLikeSecretValue(value) ? REDACTED : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return key && isSecretKey(key) ? REDACTED : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item, depth + 1, key));
  }
  if (typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(source)) {
      if (isSecretKey(childKey)) {
        output[childKey] = REDACTED;
        continue;
      }
      output[childKey] = redact(childValue, depth + 1, childKey);
    }
    return output;
  }
  return value;
}

/**
 * Vrai si l'objet contient une clé interdite à la persistance.
 * Miroir applicatif des CHECK PostgreSQL : on refuse AVANT d'atteindre la base,
 * pour produire une erreur métier lisible plutôt qu'une violation de contrainte.
 */
export const FORBIDDEN_PERSISTENCE_KEYS = [
  'password', 'secret', 'token', 'private_key', 'client_secret'
] as const;

export function containsForbiddenKey(value: unknown, depth = 0): boolean {
  if (depth > 8) return true;
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.some((item) => containsForbiddenKey(item, depth + 1));
  if (typeof value === 'object') {
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      if ((FORBIDDEN_PERSISTENCE_KEYS as readonly string[]).includes(childKey.toLowerCase())) return true;
      if (containsForbiddenKey(childValue, depth + 1)) return true;
    }
  }
  return false;
}

/**
 * Redige une référence de credential pour affichage. Une `credentials_reference`
 * pointe vers Vault : elle n'est pas un secret, mais on n'expose que son préfixe.
 */
export function redactCredentialReference(reference: string | null | undefined): string | null {
  if (!reference) return null;
  const trimmed = reference.trim();
  if (trimmed.length <= 4) return '***';
  return `${trimmed.slice(0, 4)}…`;
}
