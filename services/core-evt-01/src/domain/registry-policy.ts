import { Inject, Injectable } from '@nestjs/common';
import { ExternalConfigService, d08Error } from '@agrikonnect/core-common';
import { CompatibilityMode, COMPATIBILITY_MODES, SCHEMA_FORMATS } from './event.types';

/**
 * Politiques CORE-EVT-01 dérivées STRICTEMENT du catalogue des 81 paramètres
 * externes (Vault KV v2) — aucune valeur métier codée en dur.
 *
 * Paramètres exploités :
 *   - `core.pagination.default_limit` (50) / `core.pagination.max_limit` (200) → pagination RES-10 ;
 *   - `core.event.inline_payload_max_bytes` (262 144)  → bornes de payload inline (RES-16) ;
 *   - `core.event.object_payload_max_bytes` (5 242 880) → borne de référence externe ;
 *   - `core.slo.api.read_p95_ms` / `write_p95_ms`       → budgets SLO exposés en readiness ;
 *   - `core.retention.rest_idempotency` (P7D)           → fenêtre d'idempotence REST ;
 *   - `core.retry.*`                                    → politique de relance (exposée au relayeur).
 *
 * Les catalogues fermés (statuts, formats de schéma, modes de compatibilité)
 * sont imposés par les décisions approuvées : vérifiés ici, non paramétrables.
 */
@Injectable()
export class RegistryPolicy {
  constructor(@Inject(ExternalConfigService) private readonly config: ExternalConfigService) {}

  get paginationDefault(): number {
    return this.config.getInt('core.pagination.default_limit');
  }

  get paginationMax(): number {
    return this.config.getInt('core.pagination.max_limit');
  }

  get inlinePayloadMaxBytes(): number {
    return this.config.getInt('core.event.inline_payload_max_bytes');
  }

  get objectPayloadMaxBytes(): number {
    return this.config.getInt('core.event.object_payload_max_bytes');
  }

  get readSloMs(): number {
    return this.config.getInt('core.slo.api.read_p95_ms');
  }

  get writeSloMs(): number {
    return this.config.getInt('core.slo.api.write_p95_ms');
  }

  get idempotencyRetentionMs(): number {
    return this.config.getDurationMs('core.retention.rest_idempotency');
  }

  /** Format de schéma accepté : seul JSON Schema 2020-12 est ouvert au registre. */
  assertSchemaFormat(value: string): string {
    if (!SCHEMA_FORMATS.includes(value as never)) {
      throw d08Error(422, 'SCHEMA_FORMAT_UNSUPPORTED',
        `schemaFormat « ${value} » non supporté (acceptés : ${SCHEMA_FORMATS.join(', ')}).`);
    }
    return value;
  }

  /** Mode de compatibilité ; `BACKWARD` par défaut (RES-15). */
  compatibilityMode(value: string | null | undefined): CompatibilityMode {
    if (value === null || value === undefined) return 'BACKWARD';
    if (!COMPATIBILITY_MODES.includes(value as never)) {
      throw d08Error(422, 'COMPATIBILITY_MODE_INVALID',
        `compatibilityMode « ${value} » inconnu (acceptés : ${COMPATIBILITY_MODES.join(', ')}).`);
    }
    return value as CompatibilityMode;
  }

  /**
   * Borne de taille du schéma : un `schemaDefinition` est un document INLINE
   * (les versions de schémas ne sont pas stockées hors base) : la borne
   * `core.event.inline_payload_max_bytes` s'applique en octets UTF-8 réels.
   */
  assertSchemaSize(schemaDefinition: Record<string, unknown>): number {
    const bytes = Buffer.byteLength(JSON.stringify(schemaDefinition), 'utf8');
    const limit = this.inlinePayloadMaxBytes;
    if (bytes > limit) {
      throw d08Error(422, 'SCHEMA_TOO_LARGE',
        `schemaDefinition de ${bytes} octets dépasse core.event.inline_payload_max_bytes (${limit}).`);
    }
    return bytes;
  }

  /** Vérifie que le service est bien connu du maillage (aucun code inventé). */
  assertOwningService(service: string, known: readonly string[]): string {
    const normalized = service.trim().toUpperCase();
    if (!known.includes(normalized)) {
      throw d08Error(422, 'OWNING_SERVICE_UNKNOWN',
        `owningService « ${service} » ne fait pas partie du maillage (${known.join(', ')}).`);
    }
    return normalized;
  }
}
