import { Inject, Injectable } from '@nestjs/common';
import { IdempotencyService, currentCorrelation, d08Error, formatUtcMicros, nowUtcMicros, uuidV7 } from '@agrikonnect/core-common';
import {
  IdentifierNamespaceResponse, Page, toNamespaceResponse
} from '../domain/mapping.types';
import { MappingPolicy } from '../domain/mapping-policy';
import { MappingRepository } from '../mapping/mapping.repository';
import { MappingAuditTrail } from '../audit/mapping-audit-trail';
import { markReplayed } from '../http/replay-context';

/**
 * Namespaces d'identifiants — MDM-02-D01/D02/D06/D15.
 *
 *  - D01 : identifiant interne stable (UUIDv7), code unique, propriétaire explicite ;
 *  - D02/D11 : les règles de normalisation sont dérivées du TYPE d'identifiant
 *    porté par le namespace (catalogue fermé `IDENTIFIER_TYPES`) ;
 *  - D15 : les namespaces référencent explicitement système ET environnement
 *    via le code (`<SYSTEM>_<ENV>_<TYPE>`) ; aucun mélange implicite.
 */
@Injectable()
export class NamespaceService {
  constructor(
    @Inject(MappingRepository) private readonly repository: MappingRepository,
    @Inject(MappingPolicy) private readonly policy: MappingPolicy,
    @Inject(MappingAuditTrail) private readonly audit: MappingAuditTrail,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService
  ) {}

  private now(): string {
    return formatUtcMicros(nowUtcMicros());
  }

  async create(input: {
    clientId: string; idempotencyKey: string;
    body: { namespaceCode: string; namespaceName: string; systemOwner: string; identifierType: string; status?: string };
    actor: string;
  }): Promise<IdentifierNamespaceResponse> {
    if (!/^[A-Z][A-Z0-9_]{2,63}$/.test(input.body.namespaceCode)) {
      throw d08Error(422, 'NAMESPACE_CODE_INVALID',
        'namespaceCode doit être en majuscules, 3 à 64 caractères [A-Z0-9_] (D01/D15).');
    }
    this.policy.assertIdentifierType(input.body.identifierType);
    const status = input.body.status ? this.policy.assertNamespaceStatus(input.body.status) : 'ACTIVE';
    const result = await this.idempotency.execute<IdentifierNamespaceResponse>({
      clientId: input.clientId, operationCode: 'CREATE_IDENTIFIER_NAMESPACE',
      idempotencyKey: input.idempotencyKey, request: input.body, responseStatus: 201,
      work: async (client) => {
        // D01 : le code est unique. Un namespace RETIRED libère son code (aucune
        // correspondance ACTIVE possible : le retrait est terminal et les
        // correspondances rattachées ont dû être révoquées).
        const existing = await this.repository.getNamespaceByCode(input.body.namespaceCode);
        if (existing && existing.status !== 'RETIRED') {
          throw d08Error(409, 'DUPLICATE_NAMESPACE', 'Ce code de namespace est déjà utilisé (D01).');
        }
        const row = await this.repository.insertNamespace(client, {
          id: uuidV7(), code: input.body.namespaceCode, name: input.body.namespaceName,
          owner: input.body.systemOwner, type: input.body.identifierType, status, at: this.now()
        });
        return toNamespaceResponse(row);
      }
    });
    if (result.replayed) markReplayed();
    if (!result.replayed) {
      void this.audit.record({
        actionCode: 'IDENTIFIER_NAMESPACE_CREATED', resourceReference: result.value.id,
        resourceType: 'IDENTIFIER_NAMESPACE', identitySubject: input.actor,
        correlationId: currentCorrelation()?.correlationId ?? uuidV7(),
        payload: { namespaceId: result.value.id, namespaceCode: result.value.namespaceCode, identifierType: result.value.identifierType }
      });
    }
    return result.value;
  }

  async get(id: string): Promise<IdentifierNamespaceResponse> {
    const row = await this.repository.getNamespace(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Namespace introuvable.');
    return toNamespaceResponse(row);
  }

  async list(query: Record<string, string | undefined>): Promise<Page<IdentifierNamespaceResponse>> {
    const { defaultLimit, maxLimit } = this.policy.paginationDefaults;
    const { normalizeLimit, decodeCursor, encodeCursor } = await import('@agrikonnect/core-common');
    const limit = normalizeLimit(query.limit, defaultLimit, maxLimit);
    let cursor: { code: string; id: string } | undefined;
    if (query.cursor) {
      const decoded = decodeCursor<{ code?: unknown; id?: unknown }>(query.cursor);
      if (typeof decoded.code !== 'string' || typeof decoded.id !== 'string') {
        throw d08Error(400, 'VALIDATION_FAILED', 'Curseur de pagination invalide.');
      }
      cursor = { code: decoded.code, id: decoded.id };
    }
    const result = await this.repository.listNamespaces({ limit, cursor, status: query.status });
    const last = result.rows.at(-1);
    return {
      items: result.rows.map(toNamespaceResponse),
      page: {
        hasMore: result.hasMore,
        nextCursor: result.hasMore && last ? encodeCursor({ code: last.namespace_code, id: last.id }) : null
      }
    };
  }

  async update(input: {
    clientId: string; idempotencyKey: string; id: string; ifMatch: string | null;
    body: { namespaceName?: string | null; systemOwner?: string | null; identifierType?: string | null; status?: string | null };
    actor: string;
  }): Promise<IdentifierNamespaceResponse> {
    if (input.body.identifierType) this.policy.assertIdentifierType(input.body.identifierType);
    if (input.body.status) this.policy.assertNamespaceStatus(input.body.status);
    const result = await this.idempotency.execute<IdentifierNamespaceResponse>({
      clientId: input.clientId, operationCode: 'UPDATE_IDENTIFIER_NAMESPACE',
      idempotencyKey: input.idempotencyKey, request: { id: input.id, ...input.body }, responseStatus: 200,
      work: async (client) => {
        // Verrou explicite : la ligne est relue dans la transaction, sans course.
        const namespaces = await this.repository.lockNamespaces(client, [input.id]);
        const current = namespaces.get(input.id.toLowerCase());
        if (!current) throw d08Error(404, 'NOT_FOUND', 'Namespace introuvable.');
        if (input.ifMatch && !input.ifMatch.includes(current.created_at)) {
          // L'ETag d'un namespace est adossé à son instant de création : invariant stable.
          throw d08Error(412, 'PRECONDITION_FAILED', 'If-Match ne correspond pas à la version courante.');
        }
        const row = await this.repository.updateNamespace(client, current.id, {
          name: input.body.namespaceName ?? undefined,
          owner: input.body.systemOwner ?? undefined,
          type: input.body.identifierType ?? undefined,
          status: input.body.status ?? undefined
        });
        return toNamespaceResponse(row);
      }
    });
    if (result.replayed) markReplayed();
    if (!result.replayed) {
      void this.audit.record({
        actionCode: 'IDENTIFIER_NAMESPACE_UPDATED', resourceReference: result.value.id,
        resourceType: 'IDENTIFIER_NAMESPACE', identitySubject: input.actor,
        correlationId: currentCorrelation()?.correlationId ?? uuidV7(),
        payload: { namespaceId: result.value.id, status: result.value.status }
      });
    }
    return result.value;
  }
}
