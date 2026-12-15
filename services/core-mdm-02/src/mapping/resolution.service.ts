import { Inject, Injectable } from '@nestjs/common';
import { d08Error } from '@agrikonnect/core-common';
import { IdentifierMappingResponse, toMappingResponse } from '../domain/mapping.types';
import { MappingPolicy } from '../domain/mapping-policy';
import { MappingRepository } from './mapping.repository';

/**
 * Résolution DIRECTE et INVERSE des identifiants (MDM-02-D03/D15).
 *
 *   direct  : (namespace source, valeur) → correspondances { cible }
 *   inverse : (namespace cible, valeur)  → correspondances { source }
 *
 * La résolution n'est PAS une fusion : elle restitue les correspondances
 * ACTIVES seulement, sans jamais créer ni modifier d'identifiant. Les états
 * CONFLICT/SUSPENDED/REVOKED/MERGED ne sont pas résolus (ils restent visibles
 * par la recherche administrative filtrée).
 *
 * Performance : le lookup s'appuie sur les index
 * `idx_identifier_mapping_source_lookup` / `_target_lookup` (V001) ; la
 * normalisation est une expression SQL déterministe par type de namespace.
 */
@Injectable()
export class ResolutionService {
  constructor(
    @Inject(MappingRepository) private readonly repository: MappingRepository,
    @Inject(MappingPolicy) private readonly policy: MappingPolicy
  ) {}

  async resolveDirect(input: { sourceNamespaceId: string; identifier: string }): Promise<IdentifierMappingResponse[]> {
    const namespace = await this.repository.getNamespace(input.sourceNamespaceId);
    if (!namespace) throw d08Error(404, 'NOT_FOUND', 'Namespace source introuvable.');
    const normalized = this.policy.normalizeForNamespace(input.identifier, namespace.identifier_type);
    const rows = await this.repository.findDirect(namespace.id, namespace.identifier_type, normalized);
    return rows.filter((row) => row.mapping_status === 'ACTIVE').map(toMappingResponse);
  }

  async resolveInverse(input: { targetNamespaceId: string; identifier: string }): Promise<IdentifierMappingResponse[]> {
    const namespace = await this.repository.getNamespace(input.targetNamespaceId);
    if (!namespace) throw d08Error(404, 'NOT_FOUND', 'Namespace cible introuvable.');
    const normalized = this.policy.normalizeForNamespace(input.identifier, namespace.identifier_type);
    const rows = await this.repository.findInverse(namespace.id, namespace.identifier_type, normalized);
    return rows.filter((row) => row.mapping_status === 'ACTIVE').map(toMappingResponse);
  }

  /**
   * Résolution d'un `localTempId` client/offline vers l'identifiant canonique.
   * Le couple (namespace LOCAL_TEMP_ID, UUID) matérialise nativement la
   * correspondance hors-ligne → canonique exigée par le périmètre.
   */
  async resolveLocalTempId(input: { namespaceId: string; localTempId: string }): Promise<IdentifierMappingResponse | null> {
    const rows = await this.resolveDirect({ sourceNamespaceId: input.namespaceId, identifier: input.localTempId });
    if (rows.length === 0) return null;
    if (rows.length > 1) {
      throw d08Error(409, 'AMBIGUOUS_RESOLUTION', 'Plusieurs correspondances actives pour ce localTempId (D03).');
    }
    return rows[0]!;
  }
}
