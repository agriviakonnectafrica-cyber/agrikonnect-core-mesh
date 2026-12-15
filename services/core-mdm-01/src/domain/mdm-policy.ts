import { Injectable } from '@nestjs/common';
import { ExternalConfigService, d08Error } from '@agrikonnect/core-common';
import { ITEM_STATUSES, ItemStatus, VersionStatus } from '../domain/reference.types';

/**
 * Politiques MDM dérivées STRICTEMENT de la configuration externe.
 *
 * `core.mdm.hierarchy_max_depth` (32) et `core.mdm.cache_ttl` (PT15M) sont des
 * paramètres approuvés du catalogue de 81 paramètres. Aucune de ces valeurs
 * n'est reprise littéralement dans le code : un changement de configuration
 * externe change le comportement sans redéploiement.
 *
 * `core.mdm.version_format` vaut « entier séquentiel par domaine » (MDM-01-D01) :
 * le format est une propriété structurelle du modèle physique (`version_number`
 * entier > 0, unique par domaine), donc vérifiée ici mais non paramétrable.
 */
@Injectable()
export class MdmPolicy {
  constructor(private readonly config: ExternalConfigService) {}

  get hierarchyMaxDepth(): number {
    const value = this.config.getInt('core.mdm.hierarchy_max_depth');
    if (value < 1 || value > 1000) throw d08Error(500, 'CONFIGURATION_INVALID', 'core.mdm.hierarchy_max_depth hors bornes.');
    return value;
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

  get versionFormat(): string {
    const format = this.config.get('core.mdm.version_format');
    if (!/entier\s+séquentiel/i.test(format)) throw d08Error(500, 'CONFIGURATION_INVALID', 'Format de version MDM non conforme à MDM-01-D01.');
    return format;
  }

  /**
   * Attributs JSONB encadrés (MDM-01-D02) : objet plat de valeurs scalaires ou
   * de tableaux de scalaires, borné en taille pour éviter tout déversement
   * documentaire. Le schéma détaillé par domaine reste une réserve déclarée
   * (`MDM-01-D02` — schémas de validation des attributs) : ce garde-fou est
   * structurel et ne prétend pas remplacer un schéma métier par domaine.
   */
  assertAttributesAttributes(attributes: Record<string, unknown>): void {
    const entries = Object.entries(attributes);
    if (entries.length > 64) throw d08Error(422, 'ATTRIBUTES_INVALID', 'attributes : 64 entrées maximum.');
    for (const [key, value] of entries) {
      if (!/^[a-z][a-z0-9_.-]{0,63}$/i.test(key)) throw d08Error(422, 'ATTRIBUTES_INVALID', `attributes : clé invalide ${key.slice(0, 40)}.`);
      if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) {
        if (typeof value === 'string' && value.length > 4096) throw d08Error(422, 'ATTRIBUTES_INVALID', `attributes.${key} : valeur trop longue.`);
        continue;
      }
      if (Array.isArray(value)) {
        if (value.length > 256) throw d08Error(422, 'ATTRIBUTES_INVALID', `attributes.${key} : 256 éléments maximum.`);
        for (const item of value) {
          if (item !== null && !['string', 'number', 'boolean'].includes(typeof item)) {
            throw d08Error(422, 'ATTRIBUTES_INVALID', `attributes.${key} : seules les valeurs scalaires sont admises.`);
          }
        }
        continue;
      }
      throw d08Error(422, 'ATTRIBUTES_INVALID', `attributes.${key} : objet imbriqué interdit (structure hybride MDM-01-D02).`);
    }
  }

  assertItemStatus(value: string): ItemStatus {
    if (!(ITEM_STATUSES as readonly string[]).includes(value)) {
      throw d08Error(422, 'ITEM_STATUS_INVALID', `Statut d'item inconnu : ${value.slice(0, 40)}.`);
    }
    return value as ItemStatus;
  }

  isFrozen(status: string): boolean {
    return status === 'PUBLISHED' || status === 'DEPRECATED' || status === 'RETIRED';
  }

  /** Un item n'est modifiable que si sa version est encore en travail. */
  assertVersionDraftForItems(status: VersionStatus, action: string): void {
    if (status !== 'DRAFT' && status !== 'VALIDATED') {
      throw d08Error(409, 'VERSION_IMMUTABLE', `Le contenu d'une version ${status} est immuable : ${action} interdit.`);
    }
  }
}
