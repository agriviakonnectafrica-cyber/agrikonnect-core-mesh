/**
 * Expurgation et empreintes de payload.
 *
 * Le contrat interdit qu'un secret ou qu'un corps fournisseur brut soit
 * persisté ou publié (`x-payload-persistence` : « Le corps brut n'est pas
 * stocké dans PostgreSQL ; une référence protégée est conservée »).
 *
 * Ce module fournit :
 *  - `payloadSha256` : empreinte stable du corps reçu, utilisée comme
 *    `payload_hash` (64 hex, contrainte DDL `ck_technical_idempotency_record_hash`
 *    n'existe que sur l'idempotence REST, mais l'uniformité est préférée) ;
 *  - `payloadReferenceOf` : référence protégée déterministe (jamais le corps) ;
 *  - `redact` : masquage récursif des champs sensibles avant toute journalisation
 *    ou transmission d'audit.
 */
import { createHash } from 'node:crypto';

/** Champs dont la valeur ne doit JAMAIS sortir du processus. */
const SENSITIVE_KEYS = Object.freeze([
  'password',
  'passwd',
  'secret',
  'client_secret',
  'clientsecret',
  'token',
  'access_token',
  'refresh_token',
  'authorization',
  'apikey',
  'api_key',
  'private_key',
  'privatekey',
  'signature',
  'x-provider-signature',
  'card_number',
  'cardnumber',
  'cvv',
  'cvc',
  'pan',
  'iban',
  'account_number'
]);

const MASK = '[REDACTED]';

/** Empreinte SHA-256 hexadécimale d'un corps brut. */
export function payloadSha256(rawBody: Buffer): string {
  return createHash('sha256').update(rawBody).digest('hex');
}

/**
 * Référence protégée d'un payload.
 *
 * Le corps n'est pas stocké : on conserve une référence stable et non
 * réversible qui permet de CORRÉLER sans révéler. Format :
 *   `vault://payments/webhooks/<provider>/<env>/<sha256>` (non résolvable par
 *   ce service ; le stockage protégé est hors périmètre du lot).
 */
export function payloadReferenceOf(providerCode: string, environment: string, hash: string): string {
  // Les points sont eux-mêmes neutralisés : une référence ne doit jamais
  // pouvoir contenir une séquence de traversée, même inerte.
  const safe = (value: string): string => value.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64);
  return `vault://payments/webhooks/${safe(providerCode)}/${safe(environment)}/${hash}`;
}

/** Vrai si la clé désigne un champ sensible (comparaison insensible à la casse). */
export function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[-_\s]/g, '');
  return SENSITIVE_KEYS.some((candidate) => normalized === candidate.replace(/[-_\s]/g, ''));
}

/**
 * Masque récursivement les champs sensibles.
 *
 * On conserve la FORME (clés présentes) pour que la corrélation reste possible,
 * mais jamais la valeur. Les tableaux sont parcourus ; la profondeur est bornée
 * pour éviter une charge hostile (payload imbriqué très profond).
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 8) return MASK;
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => redact(item, depth + 1));
  if (typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(source)) {
      output[key] = isSensitiveKey(key) ? MASK : redact(item, depth + 1);
    }
    return output;
  }
  if (typeof value === 'string') {
    // Une valeur qui ressemble à un jeton/une clé est masquée même si la clé
    // du champ est anodine (ex. `note: "Bearer eyJ…"`).
    if (/^(Bearer|Basic)\s+\S+/i.test(value) || /^sk_(live|test)_/.test(value) || /^eyJ[A-Za-z0-9_-]{10,}/.test(value)) {
      return MASK;
    }
    return value.length > 2000 ? `${value.slice(0, 2000)}…[tronqué]` : value;
  }
  return value;
}

/**
 * Extrait les références d'opération externes/internes d'un corps fournisseur
 * SANS jamais persister le corps lui-même.
 *
 * Le catalogue exige qu'au moins l'une des deux références soit présente
 * (`ck_payment_webhook_event_reference_operation`). On lit donc des champs
 * connus, avec une liste de repli explicite — aucune heuristique silencieuse.
 */
export function extractOperationReferences(body: Record<string, unknown>): {
  external: string | null;
  internal: string | null;
} {
  const externalKeys = ['externalOperationReference', 'external_operation_reference', 'providerTransactionId', 'transactionId', 'operationReference', 'reference'];
  const internalKeys = ['internalOperationReference', 'internal_operation_reference', 'paymentOperationId', 'operationId'];
  const pick = (keys: readonly string[]): string | null => {
    for (const key of keys) {
      const value = body[key];
      if (typeof value === 'string' && value.trim().length > 0 && value.length <= 512) return value.trim();
    }
    return null;
  };
  return { external: pick(externalKeys), internal: pick(internalKeys) };
}

/**
 * Déduit le type de notification du corps fournisseur.
 * Un corps sans type exploitable est refusé en quarantaine : on n'invente pas.
 */
export function extractNotificationType(body: Record<string, unknown>, fallback: string | null): string | null {
  const keys = ['notificationType', 'notification_type', 'eventType', 'event_type', 'type'];
  for (const key of keys) {
    const value = body[key];
    if (typeof value === 'string' && value.trim().length > 0 && value.length <= 128) return value.trim();
  }
  return fallback;
}

/**
 * Référence de secret expurgée, sûre à journaliser.
 * On ne conserve que le préfixe de chemin (montage + 3 segments) et le champ,
 * jamais un segment qui pourrait porter un identifiant exploitable.
 */
export function redactSecretReference(reference: string): string {
  const trimmed = String(reference).trim();
  const hashIndex = trimmed.indexOf('#');
  const path = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const field = hashIndex >= 0 ? trimmed.slice(hashIndex + 1) : null;
  const segments = path.split('/').filter(Boolean);
  const head = segments.slice(0, 2).join('/');
  const tail = segments.length > 3 ? `…/${segments[segments.length - 1]}` : '';
  return `${head}${tail}${field ? `#${field}` : ''}`;
}
