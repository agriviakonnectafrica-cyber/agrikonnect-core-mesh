import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import {
  AuthenticatedIdentity, DatabaseService, IdempotencyService, currentCorrelation, d08Error, decodeCursor,
  encodeCursor, formatUtcMicros, nowUtcMicros, normalizeLimit, uuidV7
} from '@agrikonnect/core-common';
import { MdmPolicy } from '../domain/mdm-policy';
import { ReferenceRepository } from '../domain/reference.repository';
import {
  Page, ReferenceItemResponse, ReferenceItemRow, toItemResponse
} from '../domain/reference.types';
import { ReferenceEventPublisher } from '../outbox/reference-events';
import { MdmAuditTrail } from '../history/mdm-audit-trail';

export interface ItemCreateInput {
  itemCode: string;
  itemLabel: string;
  description?: string | null;
  attributes: Record<string, unknown>;
  parentItemId?: string | null;
  ancestors?: string[];
}

export interface ItemUpdateInput {
  itemLabel?: string | null;
  description?: string | null;
  attributes?: Record<string, unknown> | null;
  status?: string | null;
  parentItemId?: string | null;
}

@Injectable()
export class ReferenceItemService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ReferenceRepository) private readonly repository: ReferenceRepository,
    private readonly policy: MdmPolicy,
    private readonly idempotency: IdempotencyService,
    private readonly events: ReferenceEventPublisher,
    private readonly auditTrail: MdmAuditTrail
  ) {}

  async list(versionId: string, query: Record<string, string | undefined>): Promise<Page<ReferenceItemResponse>> {
    const version = await this.repository.getVersion(versionId);
    if (!version) throw d08Error(404, 'NOT_FOUND', 'Version de référentiel introuvable.');
    const { defaultLimit, maxLimit } = this.policy.paginationDefaults;
    const limit = normalizeLimit(query.limit, defaultLimit, maxLimit);
    let cursor: { itemCode: string; id: string } | undefined;
    if (query.cursor) {
      const decoded = decodeCursor<{ itemCode?: unknown; id?: unknown }>(query.cursor);
      if (typeof decoded.itemCode !== 'string' || typeof decoded.id !== 'string') {
        throw d08Error(400, 'VALIDATION_FAILED', 'Curseur de pagination invalide.');
      }
      cursor = { itemCode: decoded.itemCode, id: decoded.id };
    }
    const result = await this.repository.listItems(versionId, { limit, cursor, status: query.status });
    const last = result.rows.at(-1);
    return {
      items: result.rows.map(toItemResponse),
      page: {
        hasMore: result.hasMore,
        nextCursor: result.hasMore && last ? encodeCursor({ itemCode: last.item_code, id: last.id }) : null
      }
    };
  }

  async get(id: string): Promise<ReferenceItemResponse> {
    const row = await this.repository.getItem(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Item de référentiel introuvable.');
    return toItemResponse(row);
  }

  async create(versionId: string, input: ItemCreateInput, identity: AuthenticatedIdentity, idempotencyKey: string): Promise<{ response: ReferenceItemResponse; replayed: boolean }> {
    this.policy.assertAttributesAttributes(input.attributes);
    const result = await this.idempotency.execute<ReferenceItemResponse>({
      clientId: identity.clientId,
      operationCode: 'createReferenceItem',
      idempotencyKey,
      request: { versionId, ...input, ancestorTrail: input.ancestors ?? null },
      work: async (client) => this.createInTransaction(client, versionId, input, identity)
    });
    return { response: result.value, replayed: result.replayed };
  }

  private async createInTransaction(client: PoolClient, versionId: string, input: ItemCreateInput, identity: AuthenticatedIdentity): Promise<ReferenceItemResponse> {
    // Verrou de version : sérialise les créations concurrentes d'un même niveau.
    const version = await this.repository.lockVersion(versionId, client);
    if (!version) throw d08Error(404, 'NOT_FOUND', 'Version de référentiel introuvable.');
    this.policy.assertVersionDraftForItems(version.version_status as 'DRAFT', 'création d\'item');
    await this.assertHierarchy(client, version.domain_id, versionId, input.parentItemId ?? null, null, input.ancestors ?? []);
    const at = formatUtcMicros(nowUtcMicros());
    const id = uuidV7();
    const lineageId = await this.repository.ensureLineage(client, {
      id: uuidV7(), domainId: version.domain_id, itemCode: input.itemCode, at
    });
    const row = await this.repository.insertItem(client, {
      id, domainId: version.domain_id, referenceVersionId: versionId,
      parentItemId: input.parentItemId ?? null, lineageId,
      itemCode: input.itemCode, itemLabel: input.itemLabel, description: input.description ?? null,
      attributes: input.attributes, status: 'ACTIVE', at
    });
    await this.recordChange(client, row, 'ITEM_CREATED', null, {
      itemCode: row.item_code, itemLabel: row.item_label, status: row.status, parentItemId: row.parent_item_id, attributes: row.attributes
    }, identity, at);
    return toItemResponse(row);
  }

  async update(itemId: string, patch: ItemUpdateInput, identity: AuthenticatedIdentity, idempotencyKey: string): Promise<{ response: ReferenceItemResponse; replayed: boolean }> {
    if (patch.itemLabel === null || patch.description === null || patch.attributes === null || patch.status === null) {
      throw d08Error(400, 'VALIDATION_FAILED', 'Les champs de mise à jour ne peuvent pas être explicitement nuls.');
    }
    if (patch.attributes !== undefined) this.policy.assertAttributesAttributes(patch.attributes);
    if (patch.status !== undefined) this.policy.assertItemStatus(patch.status);
    if (patch.itemLabel !== undefined && patch.itemLabel.trim().length === 0) {
      throw d08Error(422, 'UNPROCESSABLE_ENTITY', 'itemLabel ne peut pas être vide.');
    }
    const requested = [patch.itemLabel, patch.description, patch.attributes, patch.status, patch.parentItemId];
    if (requested.every((value) => value === undefined)) throw d08Error(400, 'VALIDATION_FAILED', 'Aucun champ à mettre à jour.');
    const result = await this.idempotency.execute<ReferenceItemResponse>({
      clientId: identity.clientId,
      operationCode: 'updateReferenceItem',
      idempotencyKey,
      request: { itemId, ...patch },
      work: async (client) => this.updateInTransaction(client, itemId, patch, identity)
    });
    return { response: result.value, replayed: result.replayed };
  }

  private async updateInTransaction(client: PoolClient, itemId: string, patch: ItemUpdateInput, identity: AuthenticatedIdentity): Promise<ReferenceItemResponse> {
    const current = await this.repository.lockItem(itemId, client);
    if (!current) throw d08Error(404, 'NOT_FOUND', 'Item de référentiel introuvable.');
    const version = await this.repository.lockVersion(current.reference_version_id, client);
    if (!version) throw d08Error(404, 'NOT_FOUND', 'Version de référentiel introuvable.');
    this.policy.assertVersionDraftForItems(version.version_status as 'DRAFT', 'modification d\'item');
    if (patch.parentItemId !== undefined) {
      await this.assertHierarchy(client, current.domain_id, current.reference_version_id, patch.parentItemId, itemId, []);
    }
    const at = formatUtcMicros(nowUtcMicros());
    const row = await this.repository.updateItem(client, itemId, {
      itemLabel: patch.itemLabel ?? undefined,
      description: patch.description === undefined ? undefined : patch.description,
      attributes: patch.attributes ?? undefined,
      status: patch.status ?? undefined,
      parentItemId: patch.parentItemId === undefined ? undefined : patch.parentItemId,
      at
    });
    await this.recordChange(client, row, 'ITEM_UPDATED', {
      itemLabel: current.item_label, description: current.description, status: current.status,
      parentItemId: current.parent_item_id, attributes: current.attributes
    }, {
      itemLabel: row.item_label, description: row.description, status: row.status,
      parentItemId: row.parent_item_id, attributes: row.attributes
    }, identity, at);
    return toItemResponse(row);
  }

  /**
   * Hiérarchie MDM-01-D07 : parent et enfant dans la MÊME version, cycle
   * interdit, profondeur bornée par `core.mdm.hierarchy_max_depth` (externe).
   * La vérification est faite en application ET réappliquée par les triggers
   * PostgreSQL, ce qui rend la garantie indépendante du code applicatif.
   */
  private async assertHierarchy(client: PoolClient, domainId: string, versionId: string, parentItemId: string | null, selfId: string | null, requestedAncestors: string[]): Promise<void> {
    if (!parentItemId) return;
    const maxDepth = this.policy.hierarchyMaxDepth;
    if (selfId && parentItemId === selfId) throw d08Error(422, 'HIERARCHY_CYCLE', 'Un item ne peut pas être son propre parent.');
    if (requestedAncestors.includes(parentItemId)) {
      throw d08Error(422, 'HIERARCHY_CYCLE', 'Cycle de hiérarchie détecté dans la chaîne des ancêtres.');
    }
    if (requestedAncestors.length + 2 > maxDepth) {
      throw d08Error(422, 'HIERARCHY_DEPTH_EXCEEDED', `Profondeur de hiérarchie maximale dépassée (limite ${maxDepth}).`);
    }
    const parent = await this.repository.getItem(parentItemId, client);
    if (!parent) throw d08Error(422, 'HIERARCHY_PARENT_INVALID', 'Item parent introuvable.');
    if (parent.reference_version_id !== versionId || parent.domain_id !== domainId) {
      throw d08Error(422, 'HIERARCHY_PARENT_INVALID', 'Le parent doit appartenir à la même version et au même domaine.');
    }
    // Remontée bornée des ancêtres : détecte les cycles déjà en base et mesure
    // la profondeur effective du parent.
    let cursor: string | null = parent.parent_item_id;
    let depth = 1;
    const visited = new Set<string>([parent.id]);
    while (cursor) {
      if (selfId && cursor === selfId) throw d08Error(422, 'HIERARCHY_CYCLE', 'Cycle de hiérarchie : le parent descend de cet item.');
      if (visited.has(cursor)) throw d08Error(422, 'HIERARCHY_CYCLE', 'Cycle de hiérarchie détecté.');
      visited.add(cursor);
      depth += 1;
      if (depth + 1 > maxDepth) throw d08Error(422, 'HIERARCHY_DEPTH_EXCEEDED', `Profondeur de hiérarchie maximale dépassée (limite ${maxDepth}).`);
      const ancestor: ReferenceItemRow | null = await this.repository.getItem(cursor, client);
      if (!ancestor) break;
      cursor = ancestor.parent_item_id;
    }
  }

  private async recordChange(client: PoolClient, row: ReferenceItemRow, changeType: string, previous: unknown, next: unknown, identity: AuthenticatedIdentity, at: string): Promise<void> {
    const historyId = uuidV7();
    await this.repository.insertChangeHistory(client, {
      id: historyId, domainId: row.domain_id, referenceItemId: row.id, referenceVersionId: row.reference_version_id,
      changeType, previousValue: previous, newValue: next, changedBy: identity.subject, changedAt: at
    });
    const correlation = currentCorrelation();
    await this.events.itemChanged(client, {
      changeHistoryId: historyId, domainId: row.domain_id, referenceVersionId: row.reference_version_id,
      referenceItemId: row.id, itemCode: row.item_code, itemLabel: row.item_label, attributes: row.attributes,
      itemStatus: row.status, changeType, changedAt: at, changedBy: identity.subject,
      correlationId: correlation?.correlationId ?? uuidV7(), causationId: correlation?.causationId ?? null
    });
    void this.auditTrail.itemChanged({
      itemId: row.id, versionId: row.reference_version_id, changeType, changedBy: identity.subject, at
    });
  }
}
