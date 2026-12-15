/**
 * Catalogue des fournisseurs de paiement — DONNÉE EXTERNE, jamais du code.
 *
 * Source : document JSON pointé par `CORE_PAY_02_PROVIDERS_FILE` (424 lignes
 * hors dépôt), produit par le provisioning. Chaque entrée déclare :
 *   providerCode, environment, signatureAlgorithm, secretRef (CHEMIN Vault),
 *   keyStorage (`VAULT_KV_V2` | `VAULT_TRANSIT`), notificationTypes connus.
 *
 * Règles appliquées :
 *  - Aucun secret dans le document : uniquement des `secretRef` (chemins).
 *  - Un `secretRef` qui ressemble à une valeur (espaces, `=`, JSON) est rejeté
 *    au chargement — le document est une donnée de configuration, pas un coffre.
 *  - Un fournisseur absent du catalogue n'est PAS « accepté par défaut » :
 *    la réception le met en quarantaine (UNKNOWN_PROVIDER).
 */
import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';
import { ExternalConfigService, writeStructuredLog } from '@agrikonnect/core-common';
import { SignatureAlgorithm, ProviderSignaturePolicy } from './signature';

/** Entrée brute telle que fournie par le document de configuration. */
export interface ProviderCatalogEntry {
  readonly providerCode: string;
  readonly environment: string;
  readonly signatureAlgorithm?: string;
  readonly secretRef: string;
  readonly keyStorage?: string;
  readonly notificationTypes?: readonly string[];
  readonly enabled?: boolean;
}

interface ProviderCatalogDocument {
  readonly providers?: readonly ProviderCatalogEntry[];
}

export interface ResolvedProvider {
  readonly policy: ProviderSignaturePolicy;
  readonly notificationTypes: readonly string[];
  readonly enabled: boolean;
}

/** Erreur de configuration : le service refuse de démarrer plutôt que de deviner. */
export class ProviderCatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderCatalogError';
  }
}

/**
 * Valide une référence de secret fournisseur.
 *
 * Le document ne doit contenir QUE des références. Une valeur ressemblant à un
 * secret (base64 long, préfixe `sk_`, espaces, JSON) est un défaut de
 * provisioning qui doit faire échouer le démarrage — jamais passer inaperçu.
 */
export function assertSecretReference(ref: unknown, providerCode: string): string {
  if (typeof ref !== 'string' || ref.trim().length === 0) {
    throw new ProviderCatalogError(`secretRef absent pour le fournisseur ${providerCode}.`);
  }
  const trimmed = ref.trim();
  if (trimmed.length > 512) throw new ProviderCatalogError(`secretRef trop long pour ${providerCode}.`);
  if (/[\s={}[\]]/.test(trimmed)) {
    throw new ProviderCatalogError(
      `secretRef de ${providerCode} ressemble à une VALEUR, pas à un chemin Vault : refusé.`
    );
  }
  if (!trimmed.startsWith('agrikonnect/') && !/^pay02-/.test(trimmed)) {
    throw new ProviderCatalogError(`secretRef de ${providerCode} hors périmètre (agrikonnect/… ou pay02-…).`);
  }
  return trimmed;
}

/** Normalise l'algorithme déclaré. Seul HMAC-SHA256 est supporté par ce service. */
export function parseAlgorithm(raw: string | undefined, providerCode: string): SignatureAlgorithm {
  const value = (raw ?? 'HMAC_SHA256').trim().toUpperCase();
  if (value === 'HMAC_SHA256' || value === 'HMAC-SHA256' || value === 'SHA256') return 'HMAC_SHA256';
  throw new ProviderCatalogError(`Algorithme de signature non supporté pour ${providerCode} : ${raw}.`);
}

@Injectable()
export class ProviderCatalog implements OnModuleInit {
  private readonly entries = new Map<string, ResolvedProvider>();
  private loaded = false;

  constructor(@Inject(ExternalConfigService) private readonly config: ExternalConfigService) {}

  onModuleInit(): void {
    this.load();
  }

  /**
   * Charge le catalogue. Appelé explicitement par les tests pour rendre le
   * rechargement déterministe, et automatiquement au démarrage du module.
   */
  load(): void {
    const path = process.env.CORE_PAY_02_PROVIDERS_FILE;
    if (!path) {
      // Aucun catalogue = aucun fournisseur accepté. Ce n'est pas une erreur de
      // démarrage : le service répond 422/quarantaine sur tout webhook, ce qui
      // est le comportement sûr (fail-closed).
      writeStructuredLog({
        level: 'WARN',
        service: 'CORE-PAY-02',
        environment: process.env.NODE_ENV ?? 'test',
        instance: `CORE-PAY-02-${process.pid}`,
        operation: 'provider_catalog_load',
        outcome: 'FAILURE',
        message: 'CORE_PAY_02_PROVIDERS_FILE absent : aucun fournisseur accepté (fail-closed).',
        errorCode: 'PROVIDER_CATALOG_ABSENT'
      });
      this.loaded = true;
      return;
    }
    if (!existsSync(path)) {
      throw new ProviderCatalogError(`Catalogue fournisseur introuvable : ${path}`);
    }
    const raw = JSON.parse(readFileSync(path, 'utf8')) as ProviderCatalogDocument;
    const list = raw.providers ?? [];
    if (!Array.isArray(list)) throw new ProviderCatalogError('Le catalogue fournisseur doit exposer un tableau `providers`.');

    this.entries.clear();
    // Fenêtre anti-rejeu issue du CATALOGUE (core.webhook.timestamp_window).
    const windowMs = this.config.getDurationMs('core.webhook.timestamp_window');

    for (const entry of list) {
      if (!entry || typeof entry.providerCode !== 'string' || entry.providerCode.length === 0) {
        throw new ProviderCatalogError('Entrée fournisseur sans `providerCode`.');
      }
      if (typeof entry.environment !== 'string' || entry.environment.length === 0) {
        throw new ProviderCatalogError(`Entrée fournisseur ${entry.providerCode} sans \`environment\`.`);
      }
      const keyStorageRaw = (entry.keyStorage ?? 'VAULT_KV_V2').toUpperCase();
      if (keyStorageRaw !== 'VAULT_KV_V2' && keyStorageRaw !== 'VAULT_TRANSIT') {
        throw new ProviderCatalogError(`keyStorage inconnu pour ${entry.providerCode} : ${entry.keyStorage}.`);
      }
      const policy: ProviderSignaturePolicy = Object.freeze({
        providerCode: entry.providerCode,
        environment: entry.environment,
        keyStorage: keyStorageRaw,
        secretReference: assertSecretReference(entry.secretRef, entry.providerCode),
        algorithm: parseAlgorithm(entry.signatureAlgorithm, entry.providerCode),
        timestampWindowMs: windowMs,
        // Dérivé de la fenêtre : jamais une constante indépendante.
        clockSkewMs: Math.min(Math.round(windowMs / 10), 60_000)
      });
      this.entries.set(`${entry.providerCode}/${entry.environment}`, Object.freeze({
        policy,
        notificationTypes: Object.freeze([...(entry.notificationTypes ?? [])]),
        enabled: entry.enabled !== false
      }));
    }
    this.loaded = true;
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  /** Résout un fournisseur ; `null` si inconnu (→ quarantaine, jamais acceptation). */
  resolve(providerCode: string, environment: string): ResolvedProvider | null {
    return this.entries.get(`${providerCode}/${environment}`) ?? null;
  }

  /** Liste les types de notification déclarés pour un fournisseur. */
  knownNotificationTypes(providerCode: string, environment: string): readonly string[] {
    return this.resolve(providerCode, environment)?.notificationTypes ?? [];
  }

  get size(): number {
    return this.entries.size;
  }
}
