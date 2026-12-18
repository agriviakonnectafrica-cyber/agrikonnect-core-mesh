import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '@agrikonnect/core-common';
import { MdmPolicy } from './mdm-policy';
import {
  ReferenceChangeHistoryRow, ReferenceDomainRow, ReferenceItemRow, ReferenceVersionRow
} from './reference.types';

const DOMAIN_COLUMNS = `id,domain_code,domain_name,description,status,
  to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
  to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at`;

const VERSION_COLUMNS = `id,domain_id,version_number,version_status,
  to_char(effective_from,'YYYY-MM-DD') AS effective_from,
  to_char(effective_until,'YYYY-MM-DD') AS effective_until,
  CASE WHEN published_at IS NULL THEN NULL ELSE to_char(published_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS published_at,
  to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at`;

const ITEM_COLUMNS = `id,domain_id,reference_version_id,parent_item_id,item_lineage_id,item_code,item_label,description,
  attributes,status,
  to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,
  to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at`;

const HISTORY_COLUMNS = `id,domain_id,reference_item_id,reference_version_id,change_type,previous_value,new_value,
  changed_by,
  to_char(changed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS changed_at`;

export interface NewChangeHistory {
  id: string;
  domainId: string;
  referenceItemId: string | null;
  referenceVersionId: string | null;
  changeType: string;
  previousValue: unknown;
  newValue: unknown;
  changedBy: string;
  changedAt: string;
}

@Injectable()
export class ReferenceRepository {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(MdmPolicy) private readonly policy: MdmPolicy
  ) {}

  /**
   * Profondeur maximale de hiérarchie pour le déclencheur SQL
   * `fn_reference_item_hierarchy_guard` (V002, scellée), qui lit
   * `app.mdm_hierarchy_max_depth` sans valeur par défaut.
   *
   * Option B1 (arbitrage du fondateur, 2026-12-18) : la valeur est posée dans
   * CHAQUE transaction d'écriture de `reference_item`, avec une portée locale à la
   * transaction (`set_config(..., true)`), à partir du paramètre externe
   * `core.mdm.hierarchy_max_depth` (source unique, 32). Aucun réglage n'est requis
   * sur les rôles PostgreSQL : Render, comme tout PostgreSQL géré sans
   * superutilisateur, refuse `ALTER ROLE … SET app.…`.
   */
  async appliquerProfondeurHierarchie(client: PoolClient): Promise<void> {
    await this.db.transactionQuery(client, `SELECT set_config('app.mdm_hierarchy_max_depth', $1, true)`,
      [String(this.policy.hierarchyMaxDepth)]);
  }

  private get schema(): string {
    return this.db.schema;
  }

  // ---------------------------------------------------------------- domains

  async getDomain(id: string, client?: PoolClient): Promise<ReferenceDomainRow | null> {
    const sql = `SELECT ${DOMAIN_COLUMNS} FROM ${this.schema}.reference_domain WHERE id=$1`;
    const result = client ? await this.db.transactionQuery<ReferenceDomainRow>(client, sql, [id]) : await this.db.query<ReferenceDomainRow>(sql, [id]);
    return result.rows[0] ?? null;
  }

  async getDomainByCode(code: string, client?: PoolClient): Promise<ReferenceDomainRow | null> {
    const sql = `SELECT ${DOMAIN_COLUMNS} FROM ${this.schema}.reference_domain WHERE domain_code=$1`;
    const result = client ? await this.db.transactionQuery<ReferenceDomainRow>(client, sql, [code]) : await this.db.query<ReferenceDomainRow>(sql, [code]);
    return result.rows[0] ?? null;
  }

  async lockDomain(id: string, client: PoolClient): Promise<ReferenceDomainRow | null> {
    const result = await this.db.transactionQuery<ReferenceDomainRow>(client, `SELECT ${DOMAIN_COLUMNS} FROM ${this.schema}.reference_domain WHERE id=$1 FOR UPDATE`, [id]);
    return result.rows[0] ?? null;
  }

  async listDomains(filters: {
    limit: number; cursor?: { code: string; id: string } | undefined; status?: string | undefined;
  }): Promise<{ rows: ReferenceDomainRow[]; hasMore: boolean }> {
    const params: unknown[] = [];
    const where: string[] = [];
    if (filters.status) { params.push(filters.status); where.push(`status=$${params.length}`); }
    if (filters.cursor) {
      params.push(filters.cursor.code, filters.cursor.code, filters.cursor.id);
      where.push(`(domain_code > $${params.length - 2} OR (domain_code = $${params.length - 1} AND id > $${params.length}))`);
    }
    params.push(filters.limit + 1);
    const sql = `SELECT ${DOMAIN_COLUMNS} FROM ${this.schema}.reference_domain
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY domain_code, id LIMIT $${params.length}`;
    const result = await this.db.query<ReferenceDomainRow>(sql, params);
    const hasMore = result.rows.length > filters.limit;
    return { rows: hasMore ? result.rows.slice(0, filters.limit) : result.rows, hasMore };
  }

  async insertDomain(client: PoolClient, input: {
    id: string; domainCode: string; domainName: string; description: string | null; status: string; at: string;
  }): Promise<ReferenceDomainRow> {
    const result = await this.db.transactionQuery<ReferenceDomainRow>(client, `INSERT INTO ${this.schema}.reference_domain
      (id,domain_code,domain_name,description,status,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$6) RETURNING ${DOMAIN_COLUMNS}`,
    [input.id, input.domainCode, input.domainName, input.description, input.status, input.at]);
    return result.rows[0]!;
  }

  async updateDomain(client: PoolClient, id: string, input: {
    domainName?: string | undefined; description?: string | null | undefined; status?: string | undefined; at: string;
  }): Promise<ReferenceDomainRow> {
    const sets: string[] = [];
    const params: unknown[] = [id];
    if (input.domainName !== undefined) { params.push(input.domainName); sets.push(`domain_name=$${params.length}`); }
    if (input.description !== undefined) { params.push(input.description); sets.push(`description=$${params.length}`); }
    if (input.status !== undefined) { params.push(input.status); sets.push(`status=$${params.length}`); }
    params.push(input.at);
    sets.push(`updated_at=$${params.length}`);
    const result = await this.db.transactionQuery<ReferenceDomainRow>(client,
      `UPDATE ${this.schema}.reference_domain SET ${sets.join(',')} WHERE id=$1 RETURNING ${DOMAIN_COLUMNS}`, params);
    return result.rows[0]!;
  }

  // --------------------------------------------------------------- versions

  async getVersion(id: string, client?: PoolClient): Promise<ReferenceVersionRow | null> {
    const sql = `SELECT ${VERSION_COLUMNS} FROM ${this.schema}.reference_version WHERE id=$1`;
    const result = client ? await this.db.transactionQuery<ReferenceVersionRow>(client, sql, [id]) : await this.db.query<ReferenceVersionRow>(sql, [id]);
    return result.rows[0] ?? null;
  }

  async lockVersion(id: string, client: PoolClient): Promise<ReferenceVersionRow | null> {
    const result = await this.db.transactionQuery<ReferenceVersionRow>(client, `SELECT ${VERSION_COLUMNS} FROM ${this.schema}.reference_version WHERE id=$1 FOR UPDATE`, [id]);
    return result.rows[0] ?? null;
  }

  async listVersions(domainId: string, filters: {
    limit: number; cursor?: { versionNumber: number; id: string } | undefined; status?: string | undefined;
  }): Promise<{ rows: ReferenceVersionRow[]; hasMore: boolean }> {
    const params: unknown[] = [domainId];
    const where: string[] = ['domain_id=$1'];
    if (filters.status) { params.push(filters.status); where.push(`version_status=$${params.length}`); }
    if (filters.cursor) {
      params.push(filters.cursor.versionNumber, filters.cursor.versionNumber, filters.cursor.id);
      where.push(`(version_number > $${params.length - 2} OR (version_number = $${params.length - 1} AND id > $${params.length}))`);
    }
    params.push(filters.limit + 1);
    const result = await this.db.query<ReferenceVersionRow>(`SELECT ${VERSION_COLUMNS} FROM ${this.schema}.reference_version
      WHERE ${where.join(' AND ')} ORDER BY version_number, id LIMIT $${params.length}`, params);
    const hasMore = result.rows.length > filters.limit;
    return { rows: hasMore ? result.rows.slice(0, filters.limit) : result.rows, hasMore };
  }

  /**
   * Numérotation séquentielle par domaine (MDM-01-D01) : la prochaine version
   * est le successeur du maximum observé dans la transaction. Le verrou de
   * domaine pris par l'appelant sérialise les créations concurrentes, et la
   * contrainte UNIQUE (domain_id, version_number) constitue le dernier rempart.
   */
  async nextVersionNumber(client: PoolClient, domainId: string): Promise<number> {
    const result = await this.db.transactionQuery<{ next: string }>(client,
      `SELECT COALESCE(MAX(version_number),0)+1 AS next FROM ${this.schema}.reference_version WHERE domain_id=$1`, [domainId]);
    return Number(result.rows[0]?.next ?? 1);
  }

  async maxVersionNumber(client: PoolClient, domainId: string): Promise<number> {
    const result = await this.db.transactionQuery<{ max: string }>(client,
      `SELECT COALESCE(MAX(version_number),0) AS max FROM ${this.schema}.reference_version WHERE domain_id=$1`, [domainId]);
    return Number(result.rows[0]?.max ?? 0);
  }

  async insertVersion(client: PoolClient, input: {
    id: string; domainId: string; versionNumber: number; status: string;
    effectiveFrom: string | null; effectiveUntil: string | null; at: string;
  }): Promise<ReferenceVersionRow> {
    const result = await this.db.transactionQuery<ReferenceVersionRow>(client, `INSERT INTO ${this.schema}.reference_version
      (id,domain_id,version_number,version_status,effective_from,effective_until,published_at,created_at)
      VALUES ($1,$2,$3,$4,$5::date,$6::date,NULL,$7) RETURNING ${VERSION_COLUMNS}`,
    [input.id, input.domainId, input.versionNumber, input.status, input.effectiveFrom, input.effectiveUntil, input.at]);
    return result.rows[0]!;
  }

  async updateVersionStatus(client: PoolClient, id: string, input: {
    status: string; publishedAt?: string | null | undefined;
  }): Promise<ReferenceVersionRow> {
    const result = await this.db.transactionQuery<ReferenceVersionRow>(client, `UPDATE ${this.schema}.reference_version
      SET version_status=$2, published_at=COALESCE($3::timestamptz, published_at)
      WHERE id=$1 RETURNING ${VERSION_COLUMNS}`, [id, input.status, input.publishedAt ?? null]);
    return result.rows[0]!;
  }

  /** Chevauchement temporel entre versions publiées (MDM-01-D06/D14). */
  async findOverlappingPublished(client: PoolClient, input: {
    domainId: string; excludeId: string; effectiveFrom: string | null; effectiveUntil: string | null;
  }): Promise<ReferenceVersionRow | null> {
    if (!input.effectiveFrom) return null;
    const result = await this.db.transactionQuery<ReferenceVersionRow>(client, `SELECT ${VERSION_COLUMNS}
      FROM ${this.schema}.reference_version
      WHERE domain_id=$1 AND id<>$2 AND version_status IN ('PUBLISHED','DEPRECATED')
        AND effective_from IS NOT NULL
        AND daterange(effective_from, COALESCE(effective_until,'infinity'::date), '[]')
            && daterange($3::date, COALESCE($4::date,'infinity'::date), '[]')
      ORDER BY version_number LIMIT 1`, [input.domainId, input.excludeId, input.effectiveFrom, input.effectiveUntil]);
    return result.rows[0] ?? null;
  }

  async countPublishedExcluding(client: PoolClient, domainId: string, excludeId: string): Promise<number> {
    const result = await this.db.transactionQuery<{ count: string }>(client, `SELECT count(*) AS count FROM ${this.schema}.reference_version
      WHERE domain_id=$1 AND id<>$2 AND version_status IN ('PUBLISHED','DEPRECATED')`, [domainId, excludeId]);
    return Number(result.rows[0]?.count ?? 0);
  }

  // ------------------------------------------------------------------ items

  async getItem(id: string, client?: PoolClient): Promise<ReferenceItemRow | null> {
    const sql = `SELECT ${ITEM_COLUMNS} FROM ${this.schema}.reference_item WHERE id=$1`;
    const result = client ? await this.db.transactionQuery<ReferenceItemRow>(client, sql, [id]) : await this.db.query<ReferenceItemRow>(sql, [id]);
    return result.rows[0] ?? null;
  }

  async lockItem(id: string, client: PoolClient): Promise<ReferenceItemRow | null> {
    const result = await this.db.transactionQuery<ReferenceItemRow>(client, `SELECT ${ITEM_COLUMNS} FROM ${this.schema}.reference_item WHERE id=$1 FOR UPDATE`, [id]);
    return result.rows[0] ?? null;
  }

  async listItems(referenceVersionId: string, filters: {
    limit: number; cursor?: { itemCode: string; id: string } | undefined; status?: string | undefined;
  }): Promise<{ rows: ReferenceItemRow[]; hasMore: boolean }> {
    const params: unknown[] = [referenceVersionId];
    const where: string[] = ['reference_version_id=$1'];
    if (filters.status) { params.push(filters.status); where.push(`status=$${params.length}`); }
    if (filters.cursor) {
      params.push(filters.cursor.itemCode, filters.cursor.itemCode, filters.cursor.id);
      where.push(`(item_code > $${params.length - 2} OR (item_code = $${params.length - 1} AND id > $${params.length}))`);
    }
    params.push(filters.limit + 1);
    const result = await this.db.query<ReferenceItemRow>(`SELECT ${ITEM_COLUMNS} FROM ${this.schema}.reference_item
      WHERE ${where.join(' AND ')} ORDER BY item_code, id LIMIT $${params.length}`, params);
    const hasMore = result.rows.length > filters.limit;
    return { rows: hasMore ? result.rows.slice(0, filters.limit) : result.rows, hasMore };
  }

  async listItemsByVersion(referenceVersionId: string, client?: PoolClient): Promise<ReferenceItemRow[]> {
    const sql = `SELECT ${ITEM_COLUMNS} FROM ${this.schema}.reference_item WHERE reference_version_id=$1 ORDER BY item_code,id`;
    const result = client ? await this.db.transactionQuery<ReferenceItemRow>(client, sql, [referenceVersionId]) : await this.db.query<ReferenceItemRow>(sql, [referenceVersionId]);
    return result.rows;
  }

  async countItems(referenceVersionId: string, client: PoolClient): Promise<number> {
    const result = await this.db.transactionQuery<{ count: string }>(client,
      `SELECT count(*) AS count FROM ${this.schema}.reference_item WHERE reference_version_id=$1`, [referenceVersionId]);
    return Number(result.rows[0]?.count ?? 0);
  }

  async getLineage(domainId: string, itemCode: string, client: PoolClient): Promise<{ id: string } | null> {
    const result = await this.db.transactionQuery<{ id: string }>(client,
      `SELECT id FROM ${this.schema}.reference_item_lineage WHERE domain_id=$1 AND item_code=$2`, [domainId, itemCode]);
    return result.rows[0] ?? null;
  }

  /**
   * Lignée stable (MDM-01-D03) : `item_code` est unique par domaine pour toute
   * la durée de vie du référentiel. La lignée n'est créée qu'une fois puis
   * réutilisée par les versions suivantes.
   */
  async ensureLineage(client: PoolClient, input: { id: string; domainId: string; itemCode: string; at: string }): Promise<string> {
    const existing = await this.getLineage(input.domainId, input.itemCode, client);
    if (existing) return existing.id;
    await this.db.transactionQuery(client, `INSERT INTO ${this.schema}.reference_item_lineage (id,domain_id,item_code,created_at)
      VALUES ($1,$2,$3,$4)`, [input.id, input.domainId, input.itemCode, input.at]);
    return input.id;
  }

  async insertItem(client: PoolClient, input: {
    id: string; domainId: string; referenceVersionId: string; parentItemId: string | null; lineageId: string;
    itemCode: string; itemLabel: string; description: string | null; attributes: Record<string, unknown>; status: string; at: string;
  }): Promise<ReferenceItemRow> {
    // Le déclencheur de hiérarchie s'exécute sur tout INSERT : profondeur posée d'abord (option B1).
    await this.appliquerProfondeurHierarchie(client);
    const result = await this.db.transactionQuery<ReferenceItemRow>(client, `INSERT INTO ${this.schema}.reference_item
      (id,domain_id,reference_version_id,parent_item_id,item_lineage_id,item_code,item_label,description,attributes,status,created_at,updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$11) RETURNING ${ITEM_COLUMNS}`,
    [input.id, input.domainId, input.referenceVersionId, input.parentItemId, input.lineageId, input.itemCode,
      input.itemLabel, input.description, JSON.stringify(input.attributes), input.status, input.at]);
    return result.rows[0]!;
  }

  async updateItem(client: PoolClient, id: string, input: {
    itemLabel?: string | undefined; description?: string | null | undefined;
    attributes?: Record<string, unknown> | undefined; status?: string | undefined; parentItemId?: string | null | undefined; at: string;
  }): Promise<ReferenceItemRow> {
    const sets: string[] = [];
    const params: unknown[] = [id];
    if (input.itemLabel !== undefined) { params.push(input.itemLabel); sets.push(`item_label=$${params.length}`); }
    if (input.description !== undefined) { params.push(input.description); sets.push(`description=$${params.length}`); }
    if (input.attributes !== undefined) { params.push(JSON.stringify(input.attributes)); sets.push(`attributes=$${params.length}::jsonb`); }
    if (input.status !== undefined) { params.push(input.status); sets.push(`status=$${params.length}`); }
    if (input.parentItemId !== undefined) { params.push(input.parentItemId); sets.push(`parent_item_id=$${params.length}`); }
    params.push(input.at);
    sets.push(`updated_at=$${params.length}`);
    // Le déclencheur ne s'exécute que sur UPDATE OF parent_item_id : profondeur posée dans ce seul cas (option B1).
    if (input.parentItemId !== undefined) await this.appliquerProfondeurHierarchie(client);
    const result = await this.db.transactionQuery<ReferenceItemRow>(client,
      `UPDATE ${this.schema}.reference_item SET ${sets.join(',')} WHERE id=$1 RETURNING ${ITEM_COLUMNS}`, params);
    return result.rows[0]!;
  }

  /** Profondeur existante d'un sous-arbre, calculée en base (pas en mémoire). */
  async itemDepth(id: string, client: PoolClient): Promise<number> {
    const result = await this.db.transactionQuery<{ depth: number }>(client, `
      WITH RECURSIVE ancestors AS (
        SELECT i.id, i.parent_item_id, 1 AS depth
        FROM ${this.schema}.reference_item i WHERE i.id = (SELECT parent_item_id FROM ${this.schema}.reference_item WHERE id=$1)
        UNION ALL
        SELECT i.id, i.parent_item_id, a.depth+1 FROM ${this.schema}.reference_item i
        JOIN ancestors a ON i.id = a.parent_item_id WHERE NOT i.id = ANY(ARRAY[a.id])
      ) SELECT COALESCE(max(depth),0) AS depth FROM ancestors`, [id]);
    return Number(result.rows[0]?.depth ?? 0);
  }

  // ---------------------------------------------------------------- history

  async insertChangeHistory(client: PoolClient, entry: NewChangeHistory): Promise<void> {
    await this.db.transactionQuery(client, `INSERT INTO ${this.schema}.reference_change_history
      (id,domain_id,reference_item_id,reference_version_id,change_type,previous_value,new_value,changed_by,changed_at)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9)`, [
      entry.id, entry.domainId, entry.referenceItemId, entry.referenceVersionId, entry.changeType,
      entry.previousValue === null ? null : JSON.stringify(entry.previousValue),
      entry.newValue === null ? null : JSON.stringify(entry.newValue),
      entry.changedBy, entry.changedAt
    ]);
  }

  async getChangeHistory(id: string): Promise<ReferenceChangeHistoryRow | null> {
    const result = await this.db.query<ReferenceChangeHistoryRow>(`SELECT ${HISTORY_COLUMNS} FROM ${this.schema}.reference_change_history WHERE id=$1`, [id]);
    return result.rows[0] ?? null;
  }

  async listChangeHistory(filters: {
    limit: number;
    cursor?: { changedAt: string; id: string } | undefined;
    domainId?: string | undefined;
    referenceItemId?: string | undefined;
    referenceVersionId?: string | undefined;
    changeType?: string | undefined;
  }): Promise<{ rows: ReferenceChangeHistoryRow[]; hasMore: boolean }> {
    const params: unknown[] = [];
    const where: string[] = [];
    if (filters.domainId) { params.push(filters.domainId); where.push(`domain_id=$${params.length}`); }
    if (filters.referenceItemId) { params.push(filters.referenceItemId); where.push(`reference_item_id=$${params.length}`); }
    if (filters.referenceVersionId) { params.push(filters.referenceVersionId); where.push(`reference_version_id=$${params.length}`); }
    if (filters.changeType) { params.push(filters.changeType); where.push(`change_type=$${params.length}`); }
    if (filters.cursor) {
      params.push(filters.cursor.changedAt, filters.cursor.changedAt, filters.cursor.id);
      where.push(`(changed_at < $${params.length - 2}::timestamptz OR (changed_at = $${params.length - 1}::timestamptz AND id < $${params.length}))`);
    }
    params.push(filters.limit + 1);
    const result = await this.db.query<ReferenceChangeHistoryRow>(`SELECT ${HISTORY_COLUMNS} FROM ${this.schema}.reference_change_history
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY changed_at DESC, id DESC LIMIT $${params.length}`, params);
    const hasMore = result.rows.length > filters.limit;
    return { rows: hasMore ? result.rows.slice(0, filters.limit) : result.rows, hasMore };
  }

  /**
   * Acteurs ayant modifié le CONTENU d'une version (création / modification
   * d'item) : source de la séparation des tâches côté paternité (MDM-01-D13).
   */
  async contentAuthors(referenceVersionId: string, client: PoolClient): Promise<string[]> {
    const result = await this.db.transactionQuery<{ changed_by: string }>(client,
      `SELECT DISTINCT changed_by FROM ${this.schema}.reference_change_history
       WHERE reference_version_id=$1 AND change_type IN ('ITEM_CREATED','ITEM_UPDATED','ITEM_RETIRED')
       ORDER BY changed_by`, [referenceVersionId]);
    return result.rows.map((row) => row.changed_by);
  }

  /** Dernier franchissement enregistré pour une version (source de la SoD). */
  async latestTransitionActor(referenceVersionId: string, client: PoolClient): Promise<{ changeType: string; changedBy: string } | null> {
    const result = await this.db.transactionQuery<{ change_type: string; changed_by: string }>(client,
      `SELECT change_type, changed_by FROM ${this.schema}.reference_change_history
       WHERE reference_version_id=$1 AND change_type IN ('VERSION_VALIDATED','VERSION_PUBLISHED','VERSION_DEPRECATED','VERSION_RETIRED')
       ORDER BY changed_at DESC, id DESC LIMIT 1`, [referenceVersionId]);
    const row = result.rows[0];
    return row ? { changeType: row.change_type, changedBy: row.changed_by } : null;
  }
}
