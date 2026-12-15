import { Inject, Injectable } from '@nestjs/common';
import { d08Error, decodeCursor, encodeCursor, normalizeLimit } from '@agrikonnect/core-common';
import {
  IdentifierMappingHistoryResponse, Page, toHistoryResponse, toValidationResponse,
  IdentifierMappingValidationResponse
} from '../domain/mapping.types';
import { MappingPolicy } from '../domain/mapping-policy';
import { MappingRepository } from './mapping.repository';

/**
 * Consultation IMMUABLE de l'historique et des validations — MDM-02-D13.
 *
 * Les tables `identifier_mapping_history` et `identifier_mapping_validation`
 * sont append-only en base (triggers V001) ; le service n'expose QUE la
 * lecture. `previousState`/`newState` ne sont jamais sérialisés (exclusion
 * contractuelle `x-excluded-sensitive-fields`).
 */
@Injectable()
export class HistoryService {
  constructor(
    @Inject(MappingRepository) private readonly repository: MappingRepository,
    @Inject(MappingPolicy) private readonly policy: MappingPolicy
  ) {}

  async listForMapping(mappingId: string, query: Record<string, string | undefined>): Promise<Page<IdentifierMappingHistoryResponse>> {
    const mapping = await this.repository.getMapping(mappingId);
    if (!mapping) throw d08Error(404, 'NOT_FOUND', 'Correspondance introuvable.');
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
    const result = await this.repository.listHistoryForMapping(mapping.id.toLowerCase(), {
      limit, cursor, actionType: query.actionType
    });
    const last = result.rows.at(-1);
    return {
      items: result.rows.map(toHistoryResponse),
      page: {
        hasMore: result.hasMore,
        nextCursor: result.hasMore && last ? encodeCursor({ changedAt: last.changed_at, id: last.id }) : null
      }
    };
  }

  async getHistory(id: string): Promise<IdentifierMappingHistoryResponse> {
    const row = await this.repository.getHistory(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Entrée d\'historique introuvable.');
    return toHistoryResponse(row);
  }

  async getValidation(id: string): Promise<IdentifierMappingValidationResponse> {
    const row = await this.repository.getValidation(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Validation introuvable.');
    return toValidationResponse(row);
  }

  async listValidations(mappingId: string, query: Record<string, string | undefined>): Promise<Page<IdentifierMappingValidationResponse>> {
    const mapping = await this.repository.getMapping(mappingId);
    if (!mapping) throw d08Error(404, 'NOT_FOUND', 'Correspondance introuvable.');
    const { defaultLimit, maxLimit } = this.policy.paginationDefaults;
    const limit = normalizeLimit(query.limit, defaultLimit, maxLimit);
    let cursor: { validatedAt: string; id: string } | undefined;
    if (query.cursor) {
      const decoded = decodeCursor<{ validatedAt?: unknown; id?: unknown }>(query.cursor);
      if (typeof decoded.validatedAt !== 'string' || typeof decoded.id !== 'string') {
        throw d08Error(400, 'VALIDATION_FAILED', 'Curseur de pagination invalide.');
      }
      cursor = { validatedAt: decoded.validatedAt, id: decoded.id };
    }
    const result = await this.repository.listValidationsForMapping(mapping.id.toLowerCase(), {
      limit, cursor, validationStatus: query.validationStatus, validationType: query.validationType
    });
    const last = result.rows.at(-1);
    return {
      items: result.rows.map(toValidationResponse),
      page: {
        hasMore: result.hasMore,
        nextCursor: result.hasMore && last ? encodeCursor({ validatedAt: last.validated_at ?? '-infinity', id: last.id }) : null
      }
    };
  }
}
