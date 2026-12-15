import { Inject, Injectable } from '@nestjs/common';
import { ExternalConfigService, d08Error } from '@agrikonnect/core-common';
import {
  IDENTIFIER_TYPES, IdentifierType, MAPPING_METHODS, MappingMethod, NamespaceStatus, VALIDATION_TYPES, ValidationType
} from '../domain/mapping.types';

/**
 * Politiques CORE-MDM-02 dérivées STRICTEMENT du catalogue des 81 paramètres.
 *
 * Paramètres exploités ici :
 *  - `core.mdm2.conflict_target` (5 jours ouvrés)      → SLA de traitement d'un conflit (D09/D10) ;
 *  - `core.mdm2.import_max_rows` (50 000 lignes)       → borne d'import (D14) ;
 *  - `core.mdm2.import_max_bytes` (26 214 400 octets)  → borne d'import (D14) ;
 *  - `core.pagination.default_limit` (50) / `max_limit` (200) → pagination RES-10 ;
 *  - `core.mdm.cache_ttl` (PT15M)                      → cache de résolution (résolution inverse performante) ;
 *  - `core.slo.api.read_p95_ms` / `write_p95_ms`       → budgets SLO exposés en readiness.
 *
 * Les catalogues de statuts et de types sont fermés par le modèle physique et les
 * décisions approuvées : ils sont vérifiés ici mais ne sont pas paramétrables.
 */
@Injectable()
export class MappingPolicy {
  constructor(private readonly config: ExternalConfigService) {}

  get conflictTargetBusinessDays(): number {
    const value = this.config.getInt('core.mdm2.conflict_target');
    if (value < 1 || value > 365) throw d08Error(500, 'CONFIGURATION_INVALID', 'core.mdm2.conflict_target hors bornes.');
    return value;
  }

  get importMaxRows(): number {
    const value = this.config.getInt('core.mdm2.import_max_rows');
    if (value < 1) throw d08Error(500, 'CONFIGURATION_INVALID', 'core.mdm2.import_max_rows hors bornes.');
    return value;
  }

  get importMaxBytes(): number {
    const value = this.config.getInt('core.mdm2.import_max_bytes');
    if (value < 1024) throw d08Error(500, 'CONFIGURATION_INVALID', 'core.mdm2.import_max_bytes hors bornes.');
    return value;
  }

  get maxIdentifierLength(): number {
    // Borne structurelle directement dérivée du plafond d'octets d'import (D14) :
    // un identifiant ne peut pas dépasser la charge utile d'un lot d'import.
    return this.importMaxBytes;
  }

  get cacheTtlMs(): number {
    return this.config.getDurationMs('core.mdm.cache_ttl');
  }

  get paginationDefaults(): { defaultLimit: number; maxLimit: number } {
    return {
      defaultLimit: this.config.getInt('core.pagination.default_limit'),
      maxLimit: this.config.getInt('core.pagination.max_limit')
    };
  }

  get slo(): { readP95Ms: number; writeP95Ms: number } {
    return {
      readP95Ms: Number(this.config.get('core.slo.api.read_p95_ms')),
      writeP95Ms: Number(this.config.get('core.slo.api.write_p95_ms'))
    };
  }

  assertNamespaceStatus(value: string): NamespaceStatus {
    if (!['ACTIVE', 'SUSPENDED', 'RETIRED'].includes(value)) {
      throw d08Error(422, 'NAMESPACE_STATUS_INVALID', `Statut de namespace inconnu : ${value.slice(0, 40)}.`);
    }
    return value as NamespaceStatus;
  }

  assertIdentifierType(value: string): IdentifierType {
    if (!(IDENTIFIER_TYPES as readonly string[]).includes(value)) {
      throw d08Error(422, 'IDENTIFIER_TYPE_INVALID', `Type d'identifiant inconnu : ${value.slice(0, 40)}.`);
    }
    return value as IdentifierType;
  }

  assertMappingMethod(value: string): MappingMethod {
    if (!(MAPPING_METHODS as readonly string[]).includes(value)) {
      throw d08Error(422, 'MAPPING_METHOD_INVALID', `Méthode de correspondance inconnue : ${value.slice(0, 40)}.`);
    }
    return value as MappingMethod;
  }

  assertValidationType(value: string): ValidationType {
    if (!(VALIDATION_TYPES as readonly string[]).includes(value)) {
      throw d08Error(422, 'VALIDATION_TYPE_INVALID', `Type de validation inconnu : ${value.slice(0, 40)}.`);
    }
    return value as ValidationType;
  }

  /**
   * Normalisation D02/D11 — règles déterministes et propres au namespace :
   *  - `CaseSensitive` : aucune transformation hors trim ;
   *  - `CaseInsensitive` : trim + NFC + minuscules ;
   *  - `Uuid` : trim + minuscules, forme canonique vérifiée par l'appelant.
   * La valeur ORIGINALE est toujours conservée (D11/D15) ; la valeur normalisée
   * est stockée à part et n'écrase jamais la donnée source.
   */
  normalizeIdentifier(raw: string, type: IdentifierType): string {
    const trimmed = raw.trim();
    if (trimmed.length === 0) throw d08Error(422, 'IDENTIFIER_INVALID', 'Identifiant vide après normalisation.');
    if (Buffer.byteLength(trimmed, 'utf8') > this.maxIdentifierLength) {
      throw d08Error(422, 'IDENTIFIER_INVALID', 'Identifiant au-delà de la borne externe d\'import.');
    }
    if (type === 'UUID') {
      const lower = trimmed.toLowerCase();
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(lower)) {
        throw d08Error(422, 'IDENTIFIER_INVALID', 'Identifiant UUID non canonique.');
      }
      return lower;
    }
    if (type === 'LOCAL_TEMP_ID' || type === 'EXTERNAL_CODE' || type === 'PHONE' || type === 'EMAIL') {
      return trimmed.normalize('NFC').toLowerCase();
    }
    return trimmed.normalize('NFC');
  }

  /**
   * Normalisation par namespace : le type d'identifiant est porté par le
   * namespace (D06) ; un namespace inconnu ne peut pas normaliser.
   */
  normalizeForNamespace(raw: string, namespaceIdentifierType: string): string {
    return this.normalizeIdentifier(raw, this.assertIdentifierType(namespaceIdentifierType));
  }

  /**
   * D04 : plusieurs sources peuvent partager une cible UNIQUEMENT si la
   * politique du namespace l'autorise. Les politiques sont des DONNÉES
   * externes (table de provisioning, cf. `NamespacePolicyTable`) ; par défaut
   * le partage est REFUSÉ. Plusieurs cibles pour une source restent interdites
   * par défaut (D04/D05).
   */
  allowsSharedTarget(policy: string | null | undefined): boolean {
    if (!policy) return false;
    return /(?:^|;)SHARED_TARGET=true(?:;|$)/i.test(policy);
  }

  /** `confidenceScore` DecimalAmount — motif contractuel `^(0(\.[0-9]{1,4})?|1(\.0{1,4})?)$`. */
  assertConfidence(value: string | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    if (!/^(0(\.[0-9]{1,4})?|1(\.0{1,4})?)$/.test(value)) {
      throw d08Error(422, 'CONFIDENCE_INVALID', 'confidenceScore doit être un décimal de [0,1] (4 décimales maximum).');
    }
    return value;
  }

  /** Catalogue de validation résultat : objet plat, borné (structurel, D06 réservé). */
  assertValidationResult(result: Record<string, unknown> | null): void {
    if (result === null) return;
    const json = JSON.stringify(result);
    if (Buffer.byteLength(json, 'utf8') > 16_384) {
      throw d08Error(422, 'VALIDATION_RESULT_INVALID', 'validationResult dépasse la borne de 16 Kio.');
    }
  }
}
