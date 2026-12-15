import { Inject, Injectable } from '@nestjs/common';
import {
  AuthenticatedIdentity, IdempotencyService, currentCorrelation, d08Error, decodeCursor, encodeCursor,
  normalizeLimit, nowUtcMicros, formatUtcMicros, uuidV7
} from '@agrikonnect/core-common';
import { ReferenceRepository } from './reference.repository';
import {
  Page, ReferenceDomainResponse, ReferenceDomainRow, toDomainResponse
} from './reference.types';
import { MdmPolicy } from '../domain/mdm-policy';
import { MdmAuditTrail } from '../history/mdm-audit-trail';
import { ReferenceEventPublisher } from '../outbox/reference-events';
import { DatabaseService } from '@agrikonnect/core-common';
import { PoolClient } from 'pg';

export interface MutationResult<T> {
  value: T;
  replayed: boolean;
}

@Injectable()
export class ReferenceDomainService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ReferenceRepository) private readonly repository: ReferenceRepository,
    private readonly policy: MdmPolicy,
    private readonly idempotency: IdempotencyService,
    private readonly events: ReferenceEventPublisher,
    private readonly auditTrail: MdmAuditTrail
  ) {}

  async list(query: Record<string, string | undefined>): Promise<Page<ReferenceDomainResponse>> {
    const { defaultLimit, maxLimit } = this.policy.paginationDefaults;
    const limit = normalizeLimit(query.limit, defaultLimit, maxLimit);
    let cursor: { code: string; id: string } | undefined;
    if (query.cursor) {
      const decoded = decodeCursor<{ code?: unknown; id?: unknown }>(query.cursor);
      if (typeof decoded.code !== 'string' || typeof decoded.id !== 'string') {
        throw d08Error(400, 'VALIDATION_FAILED', 'Curseur de pagination invalide.');
      }
      cursor = { code: decoded.code, id: decoded.id };
    }
    const result = await this.repository.listDomains({ limit, cursor, status: query.status });
    const last = result.rows.at(-1);
    return {
      items: result.rows.map(toDomainResponse),
      page: {
        hasMore: result.hasMore,
        nextCursor: result.hasMore && last ? encodeCursor({ code: last.domain_code, id: last.id }) : null
      }
    };
  }

  async get(id: string): Promise<ReferenceDomainResponse> {
    const row = await this.repository.getDomain(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Domaine de référentiel introuvable.');
    return toDomainResponse(row);
  }

  async create(input: { domainCode: string; domainName: string; description?: string | null }, identity: AuthenticatedIdentity, idempotencyKey: string): Promise<MutationResult<ReferenceDomainResponse>> {
    if (input.description) this.assertText(input.description, 'description');
    this.assertText(input.domainName, 'domainName');
    const result = await this.idempotency.execute<ReferenceDomainResponse>({
      clientId: identity.clientId,
      operationCode: 'createReferenceDomain',
      idempotencyKey,
      request: { domainCode: input.domainCode, domainName: input.domainName, description: input.description ?? null },
      work: async (client) => this.createInTransaction(client, input, identity)
    });
    return { value: result.value, replayed: result.replayed };
  }

  private async createInTransaction(client: PoolClient, input: { domainCode: string; domainName: string; description?: string | null }, identity: AuthenticatedIdentity): Promise<ReferenceDomainResponse> {
    const existing = await this.repository.getDomainByCode(input.domainCode, client);
    if (existing) throw d08Error(409, 'CONFLICT', `Domaine ${input.domainCode} déjà existant.`);
    const at = formatUtcMicros(nowUtcMicros());
    const correlation = currentCorrelation();
    const id = uuidV7();
    const row = await this.repository.insertDomain(client, {
      id, domainCode: input.domainCode, domainName: input.domainName, description: input.description ?? null, status: 'ACTIVE', at
    });
    const historyId = uuidV7();
    await this.repository.insertChangeHistory(client, {
      id: historyId, domainId: id, referenceItemId: null, referenceVersionId: null,
      changeType: 'DOMAIN_CREATED', previousValue: null,
      newValue: { domainCode: row.domain_code, domainName: row.domain_name, status: row.status },
      changedBy: identity.subject, changedAt: at
    });
    await this.events.domainCreated(client, {
      domainId: id, domainCode: row.domain_code, domainName: row.domain_name, status: row.status,
      correlationId: correlation?.correlationId ?? uuidV7(), causationId: correlation?.causationId ?? null, occurredAt: at
    });
    return toDomainResponse(row);
  }

  async update(id: string, patch: {
    domainName?: string | null; description?: string | null; status?: string | null;
  }, identity: AuthenticatedIdentity, idempotencyKey: string): Promise<MutationResult<ReferenceDomainResponse>> {
    if (patch.domainName === null || patch.description === null || patch.status === null) {
      throw d08Error(400, 'VALIDATION_FAILED', 'Les champs de mise à jour ne peuvent pas être explicitement nuls.');
    }
    if (patch.domainName !== undefined) this.assertText(patch.domainName, 'domainName');
    if (patch.description !== undefined) this.assertText(patch.description, 'description');
    const request = { domainName: patch.domainName ?? null, description: patch.description ?? null, status: patch.status ?? null };
    if (!Object.values(request).some((value) => value !== null)) throw d08Error(400, 'VALIDATION_FAILED', 'Aucun champ à mettre à jour.');
    const result = await this.idempotency.execute<ReferenceDomainResponse>({
      clientId: identity.clientId,
      operationCode: 'updateReferenceDomain',
      idempotencyKey,
      request: { id, ...request },
      work: async (client) => this.updateInTransaction(client, id, patch, identity)
    });
    return { value: result.value, replayed: result.replayed };
  }

  private async updateInTransaction(client: PoolClient, id: string, patch: {
    domainName?: string | null; description?: string | null; status?: string | null;
  }, identity: AuthenticatedIdentity): Promise<ReferenceDomainResponse> {
    const current = await this.repository.lockDomain(id, client);
    if (!current) throw d08Error(404, 'NOT_FOUND', 'Domaine de référentiel introuvable.');
    const at = formatUtcMicros(nowUtcMicros());
    const row = await this.repository.updateDomain(client, id, {
      domainName: patch.domainName ?? undefined,
      description: patch.description === undefined ? undefined : patch.description,
      status: patch.status ?? undefined,
      at
    });
    await this.repository.insertChangeHistory(client, {
      id: uuidV7(), domainId: id, referenceItemId: null, referenceVersionId: null,
      changeType: 'DOMAIN_UPDATED', previousValue: {
        domainName: current.domain_name, description: current.description, status: current.status
      },
      newValue: { domainName: row.domain_name, description: row.description, status: row.status },
      changedBy: identity.subject, changedAt: at
    });
    await this.auditTrail.domainUpdated({ domainId: id, changedBy: identity.subject, at });
    return toDomainResponse(row);
  }

  private assertText(value: string, field: string): void {
    if (value.trim().length === 0) throw d08Error(422, 'UNPROCESSABLE_ENTITY', `${field} ne peut pas être vide.`);
    if (value.length > 500) throw d08Error(422, 'UNPROCESSABLE_ENTITY', `${field} dépasse 500 caractères.`);
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(value)) throw d08Error(422, 'UNPROCESSABLE_ENTITY', `${field} contient des caractères de contrôle.`);
  }

  async findRowOrThrow(id: string, client?: PoolClient): Promise<ReferenceDomainRow> {
    const row = await this.repository.getDomain(id, client);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Domaine de référentiel introuvable.');
    return row;
  }
}
