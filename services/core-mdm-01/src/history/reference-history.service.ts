import { Inject, Injectable } from '@nestjs/common';
import { d08Error, decodeCursor, encodeCursor, normalizeLimit } from '@agrikonnect/core-common';
import { MdmPolicy } from '../domain/mdm-policy';
import { ReferenceRepository } from '../domain/reference.repository';
import {
  Page, ReferenceChangeHistoryResponse, toChangeHistoryResponse
} from '../domain/reference.types';

/**
 * Consultation IMMUABLE de l'historique — MDM-01-D08/D10/D14.
 *
 * Aucune opération d'écriture n'est exposée : la table est append-only en base
 * (trigger) et le service ne propose que la lecture. `previousValue` et
 * `newValue` ne sont jamais sérialisés vers l'appelant (exclusion contractuelle).
 */
@Injectable()
export class ReferenceHistoryService {
  constructor(
    @Inject(ReferenceRepository) private readonly repository: ReferenceRepository,
    private readonly policy: MdmPolicy
  ) {}

  async get(id: string): Promise<ReferenceChangeHistoryResponse> {
    const row = await this.repository.getChangeHistory(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Entrée d\'historique introuvable.');
    return toChangeHistoryResponse(row);
  }

  async list(query: Record<string, string | undefined>): Promise<Page<ReferenceChangeHistoryResponse>> {
    const { defaultLimit, maxLimit } = this.policy.paginationDefaults;
    const limit = normalizeLimit(query.limit, defaultLimit, maxLimit);
    let cursor: { changedAt: string; id: string } | undefined;
    if (query.cursor) {
      const decoded = decodeCursor<{ changedAt?: unknown; id?: unknown }>(query.cursor);
      if (typeof decoded.changedAt !== 'string' || typeof decoded.id !== 'string') {
        throw d08Error(400, 'VALIDATION_FAILED', 'Curseur de pagination invalide.');
      }
      cursor = { changedAt: decoded.changedAt, id: decoded.id };
    }
    const result = await this.repository.listChangeHistory({
      limit, cursor,
      domainId: query.domainId,
      referenceItemId: query.referenceItemId,
      referenceVersionId: query.referenceVersionId,
      changeType: query.changeType
    });
    const last = result.rows.at(-1);
    return {
      items: result.rows.map(toChangeHistoryResponse),
      page: {
        hasMore: result.hasMore,
        nextCursor: result.hasMore && last ? encodeCursor({ changedAt: last.changed_at, id: last.id }) : null
      }
    };
  }
}
