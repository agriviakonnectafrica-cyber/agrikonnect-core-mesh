/**
 * Résolution des références de secret (`secret_ref`) vers Vault KV v2.
 *
 * PRINCIPE ABSOLU (instruction clé du lot) :
 *   « Tu codes le paiement, mais les vraies clés, on les mettra après. »
 *
 * Conséquences appliquées ici :
 *  - AUCUNE clé n'est écrite en base : la colonne `credentials_reference`
 *    contient uniquement un CHEMIN Vault (`secret_ref`).
 *  - AUCUNE clé n'est écrite dans le workspace : ce module lit à l'exécution.
 *  - La valeur secrète ne quitte jamais la mémoire du processus : elle n'est
 *    ni journalisée, ni sérialisée, ni retournée par l'API.
 *  - Un `secret_ref` non résolvable produit une erreur D08 expurgée, jamais le
 *    contenu du chemin.
 *
 * Format de référence (chemin LOGIQUE, sans montage ni `data/`) :
 *   agrikonnect/pay/<provider>/<env>#api_key
 *   └──────────────┬───────────────┘ └───┬───┘
 *     chemin KV v2                      champ
 *
 * `VaultClient.readKvV2` ajoute le montage et l'API : `secret/data/<chemin>`.
 */
import { Injectable, Inject } from '@nestjs/common';
import { DomainError, VaultClient, d08Error } from '@agrikonnect/core-common';
import { createHash } from 'node:crypto';
import { redactCredentialReference } from '../domain/redaction';

export interface ResolvedCredentials {
  /** Valeurs secrètes — jamais journalisées, jamais sérialisées. */
  readonly values: Readonly<Record<string, string>>;
  /** Empreinte du contenu, pour tracer « quelle version du secret » sans le divulguer. */
  readonly contentDigest: string;
  /** Version KV v2 effectivement lue. */
  readonly version: number | null;
}

export interface ParsedSecretReference {
  readonly path: string;
  readonly field: string | null;
}

/**
 * Préfixes logiques autorisés. Le montage (`secret`) et l'API KV v2 (`data/`)
 * sont AJOUTÉS par `VaultClient.readKvV2` : la référence ne doit donc PAS les
 * contenir, sous peine de produire `secret/data/secret/data/...` (404).
 */
const ALLOWED_PREFIXES = Object.freeze(['agrikonnect/']);

/** Analyse et valide une référence de secret. */
export function parseSecretReference(reference: unknown): ParsedSecretReference {
  if (typeof reference !== 'string' || reference.trim().length === 0) {
    throw secretRefError('Référence de secret absente ou vide.');
  }
  const trimmed = reference.trim();
  if (trimmed.length > 512) throw secretRefError('Référence de secret trop longue.');
  // Interdit toute tentative d'injection de valeur en clair : la référence doit
  // être un CHEMIN, jamais une valeur (pas d'espaces, pas de « = », pas de JSON).
  if (/[\s={}[\]]/.test(trimmed)) {
    throw secretRefError('Référence de secret invalide : un chemin Vault est attendu, pas une valeur.');
  }
  const hashIndex = trimmed.indexOf('#');
  const path = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const field = hashIndex >= 0 ? trimmed.slice(hashIndex + 1) : null;
  // Tolérance de saisie : un chemin fourni avec « secret/data/ » est ramené à
  // sa forme logique. La valeur finale reste strictement un chemin.
  const logicalPath = path.replace(/^secret\/data\//, '');
  if (!ALLOWED_PREFIXES.some((prefix) => logicalPath.startsWith(prefix))) {
    throw secretRefError('Référence de secret hors du périmètre autorisé (`agrikonnect/…`).');
  }
  if (field !== null && (field.length === 0 || !/^[A-Za-z0-9_.-]+$/.test(field))) {
    throw secretRefError('Champ de secret invalide.');
  }
  return { path: logicalPath, field };
}

function secretRefError(message: string): DomainError {
  return d08Error(422, 'SECRET_REFERENCE_INVALID', message);
}

@Injectable()
export class SecretResolver {
  constructor(@Inject(VaultClient) private readonly vault: VaultClient) {}

  /**
   * Résout les credentials d'une configuration fournisseur.
   *
   * @param reference `credentials_reference` stockée en base (chemin Vault).
   * @returns credentials en mémoire, jamais persistés.
   */
  async resolve(reference: string): Promise<ResolvedCredentials> {
    const parsed = parseSecretReference(reference);
    let payload: Record<string, unknown>;
    try {
      payload = await this.vault.readKvV2(parsed.path);
    } catch {
      // Le message d'erreur Vault peut contenir le chemin : on ne le propage pas.
      throw d08Error(
        503,
        'SECRET_UNAVAILABLE',
        `Secret indisponible pour la référence ${redactCredentialReference(reference)}.`,
        true
      );
    }
    const values: Record<string, string> = {};
    for (const [key, value] of Object.entries(payload)) {
      if (value === null || value === undefined) continue;
      if (typeof value === 'object') continue;
      values[key] = String(value);
    }
    if (parsed.field !== null) {
      const single = values[parsed.field];
      if (single === undefined) {
        throw d08Error(
          503,
          'SECRET_FIELD_MISSING',
          `Le secret référencé ne contient pas le champ attendu « ${parsed.field} ».`,
          false
        );
      }
      return Object.freeze({
        values: Object.freeze({ [parsed.field]: single }),
        contentDigest: digestOf(`${parsed.field}:${single}`),
        version: null
      });
    }
    if (Object.keys(values).length === 0) {
      throw d08Error(503, 'SECRET_EMPTY', 'Le secret référencé ne contient aucun champ exploitable.', false);
    }
    return Object.freeze({
      values: Object.freeze(values),
      contentDigest: digestOf(canonicalize(values)),
      version: null
    });
  }
}

/** Digest non réversible, utilisé pour tracer la version d'un secret sans le divulguer. */
function digestOf(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function canonicalize(values: Readonly<Record<string, string>>): string {
  return Object.keys(values)
    .sort()
    .map((key) => `${key}=${values[key]}`)
    .join('\u0000');
}
