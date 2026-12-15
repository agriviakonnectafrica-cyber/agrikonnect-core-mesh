import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '@agrikonnect/core-common';
import {
  IdentifierMappingHistoryRow, IdentifierMappingRow, IdentifierMappingValidationRow, IdentifierNamespaceRow
} from '../domain/mapping.types';

/**
 * Accès PostgreSQL confiné au schéma `core_identifier_mapping`.
 *
 * Toutes les requêtes passent par `DatabaseService`, qui refuse par construction
 * toute référence à un autre schéma (`assertOwnSchema`) : aucun accès SQL croisé
 * V1–V10 n'est possible depuis ce service.
 */
const TS = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const NAMESPACE_COLUMNS = `id,namespace_code,namespace_name,system_owner,identifier_type,status,${TS('created_at')} AS created_at`;

const MAPPING_COLUMNS = `id,source_namespace_id,target_namespace_id,source_identifier,target_identifier,mapping_status,
  mapping_method,confidence_score::text AS confidence_score,created_by,
  ${TS('created_at')} AS created_at,${TS('updated_at')} AS updated_at`;

const HISTORY_COLUMNS = `id,mapping_id,action_type,previous_state,new_state,actor_reference,${TS('changed_at')} AS changed_at`;

const VALIDATION_COLUMNS = `id,mapping_id,validation_type,validation_status,validation_result,validated_by,
  CASE WHEN validated_at IS NULL THEN NULL ELSE ${TS('validated_at')} END AS validated_at`;

export interface NewMapping {
  id: string;
  sourceNamespaceId: string;
  targetNamespaceId: string;
  sourceIdentifier: string;
  targetIdentifier: string;
  mappingStatus: string;
  mappingMethod: string;
  confidenceScore: string | null;
  createdBy: string;
  at: string;
}

export interface NewHistory {
  id: string;
  mappingId: string;
  actionType: string;
  previousState: Record<string, unknown> | null;
  newState: Record<string, unknown> | null;
  actorReference: string;
  changedAt: string;
}

export interface NewValidation {
  id: string;
  mappingId: string;
  validationType: string;
  validationStatus: string;
  validationResult: Record<string, unknown> | null;
  validatedBy: string | null;
  validatedAt: string | null;
}

@Injectable()
export class MappingRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private get schema(): string {
    return this.db.schema;
  }

  // --------------------------------------------------------------- namespaces

  async getNamespace(id: string, client?: PoolClient): Promise<IdentifierNamespaceRow | null> {
    const sql = `SELECT ${NAMESPACE_COLUMNS} FROM ${this.schema}.identifier_namespace WHERE id=$1`;
    const result = client ? await this.db.transactionQuery<IdentifierNamespaceRow>(client, sql, [id]) : await this.db.query<IdentifierNamespaceRow>(sql, [id]);
    return result.rows[0] ?? null;
  }

  async getNamespaceByCode(code: string): Promise<IdentifierNamespaceRow | null> {
    const result = await this.db.query<IdentifierNamespaceRow>(
      `SELECT ${NAMESPACE_COLUMNS} FROM ${this.schema}.identifier_namespace WHERE namespace_code=$1`, [code]);
    return result.rows[0] ?? null;
  }

  async lockNamespaces(client: PoolClient, ids: readonly string[]): Promise<Map<string, IdentifierNamespaceRow>> {
    // Verrou déterministe (ordre croissant) pour éviter tout interblocage entre créations croisées.
    const ordered = [...new Set(ids.map((id) => id.toLowerCase()))].sort();
    const result = await this.db.transactionQuery<IdentifierNamespaceRow>(client,
      `SELECT ${NAMESPACE_COLUMNS} FROM ${this.schema}.identifier_namespace WHERE id = ANY($1::uuid[]) FOR SHARE`, [ordered]);
    return new Map(result.rows.map((row) => [row.id.toLowerCase(), row]));
  }

  async insertNamespace(client: PoolClient, input: {
    id: string; code: string; name: string; owner: string; type: string; status: string; at: string;
  }): Promise<IdentifierNamespaceRow> {
    const result = await this.db.transactionQuery<IdentifierNamespaceRow>(client,
      `INSERT INTO ${this.schema}.identifier_namespace
        (id,namespace_code,namespace_name,system_owner,identifier_type,status,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${NAMESPACE_COLUMNS}`,
      [input.id, input.code, input.name, input.owner, input.type, input.status, input.at]);
    return result.rows[0]!;
  }

  async listNamespaces(filters: {
    limit: number; cursor?: { code: string; id: string } | undefined; status?: string | undefined;
  }): Promise<{ rows: IdentifierNamespaceRow[]; hasMore: boolean }> {
    const params: unknown[] = [];
    const where: string[] = [];
    if (filters.status) { params.push(filters.status); where.push(`status=$${params.length}`); }
    if (filters.cursor) {
      params.push(filters.cursor.code, filters.cursor.code, filters.cursor.id);
      where.push(`(namespace_code > $${params.length - 2} OR (namespace_code = $${params.length - 1} AND id > $${params.length}))`);
    }
    params.push(filters.limit + 1);
    const result = await this.db.query<IdentifierNamespaceRow>(`SELECT ${NAMESPACE_COLUMNS} FROM ${this.schema}.identifier_namespace
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY namespace_code, id LIMIT $${params.length}`, params);
    const hasMore = result.rows.length > filters.limit;
    return { rows: hasMore ? result.rows.slice(0, filters.limit) : result.rows, hasMore };
  }

  async updateNamespace(client: PoolClient, id: string, input: {
    name?: string | undefined; owner?: string | undefined; type?: string | undefined; status?: string | undefined;
  }): Promise<IdentifierNamespaceRow> {
    const sets: string[] = [];
    const params: unknown[] = [id];
    if (input.name !== undefined) { params.push(input.name); sets.push(`namespace_name=$${params.length}`); }
    if (input.owner !== undefined) { params.push(input.owner); sets.push(`system_owner=$${params.length}`); }
    if (input.type !== undefined) { params.push(input.type); sets.push(`identifier_type=$${params.length}`); }
    if (input.status !== undefined) { params.push(input.status); sets.push(`status=$${params.length}`); }
    if (sets.length === 0) return (await this.getNamespace(id, client))!;
    const result = await this.db.transactionQuery<IdentifierNamespaceRow>(client,
      `UPDATE ${this.schema}.identifier_namespace SET ${sets.join(',')} WHERE id=$1 RETURNING ${NAMESPACE_COLUMNS}`, params);
    return result.rows[0]!;
  }

  // ----------------------------------------------------------------- mappings

  async getMapping(id: string, client?: PoolClient): Promise<IdentifierMappingRow | null> {
    const sql = `SELECT ${MAPPING_COLUMNS} FROM ${this.schema}.identifier_mapping WHERE id=$1`;
    const result = client ? await this.db.transactionQuery<IdentifierMappingRow>(client, sql, [id]) : await this.db.query<IdentifierMappingRow>(sql, [id]);
    return result.rows[0] ?? null;
  }

  async lockMapping(client: PoolClient, id: string): Promise<IdentifierMappingRow | null> {
    const result = await this.db.transactionQuery<IdentifierMappingRow>(client,
      `SELECT ${MAPPING_COLUMNS} FROM ${this.schema}.identifier_mapping WHERE id=$1 FOR UPDATE`, [id]);
    return result.rows[0] ?? null;
  }

  async insertMapping(client: PoolClient, input: NewMapping): Promise<IdentifierMappingRow> {
    const result = await this.db.transactionQuery<IdentifierMappingRow>(client,
      `INSERT INTO ${this.schema}.identifier_mapping
        (id,source_namespace_id,target_namespace_id,source_identifier,target_identifier,mapping_status,
         mapping_method,confidence_score,created_by,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) RETURNING ${MAPPING_COLUMNS}`,
      [input.id, input.sourceNamespaceId, input.targetNamespaceId, input.sourceIdentifier, input.targetIdentifier,
        input.mappingStatus, input.mappingMethod, input.confidenceScore, input.createdBy, input.at]);
    return result.rows[0]!;
  }

  async updateMapping(client: PoolClient, id: string, input: {
    mappingStatus?: string | undefined;
    mappingMethod?: string | undefined;
    confidenceScore?: string | null | undefined;
    at: string;
  }): Promise<IdentifierMappingRow> {
    const sets: string[] = [];
    const params: unknown[] = [id];
    if (input.mappingStatus !== undefined) { params.push(input.mappingStatus); sets.push(`mapping_status=$${params.length}`); }
    if (input.mappingMethod !== undefined) { params.push(input.mappingMethod); sets.push(`mapping_method=$${params.length}`); }
    if (input.confidenceScore !== undefined) { params.push(input.confidenceScore); sets.push(`confidence_score=$${params.length}`); }
    params.push(input.at);
    sets.push(`updated_at=$${params.length}`);
    const result = await this.db.transactionQuery<IdentifierMappingRow>(client,
      `UPDATE ${this.schema}.identifier_mapping SET ${sets.join(',')} WHERE id=$1 RETURNING ${MAPPING_COLUMNS}`, params);
    return result.rows[0]!;
  }

  /**
   * Résolution DIRECTE : (namespace source, valeur source) → cible.
   *
   * Le DDL Étape D (figé) ne stocke que la valeur ORIGINALE (MDM-02-D15) : la
   * comparaison normalisée est donc une EXPRESSION SQL déterministe, dérivée du
   * type d'identifiant du namespace (D02/D06/D11). L'index
   * `(source_namespace_id, source_identifier, mapping_status)` reste exploité
   * pour la sélectivité du namespace ; la borne de LIMIT protège le plan.
   */
  async findDirect(sourceNamespaceId: string, identifierType: string, normalizedSource: string): Promise<IdentifierMappingRow[]> {
    const expression = identifierType === 'UUID' || identifierType === 'CUSTOM' || identifierType === 'NATIONAL_ID'
      ? `btrim(source_identifier)`
      : `lower(btrim(source_identifier))`;
    const needle = identifierType === 'UUID' || identifierType === 'CUSTOM' || identifierType === 'NATIONAL_ID'
      ? normalizedSource.trim()
      : normalizedSource.toLowerCase();
    const result = await this.db.query<IdentifierMappingRow>(`SELECT ${MAPPING_COLUMNS} FROM ${this.schema}.identifier_mapping
      WHERE source_namespace_id=$1 AND ${expression} = $2
      ORDER BY updated_at DESC LIMIT 2`, [sourceNamespaceId, needle]);
    return result.rows;
  }

  /** Résolution INVERSE : (namespace cible, valeur cible) → sources. */
  async findInverse(targetNamespaceId: string, identifierType: string, normalizedTarget: string): Promise<IdentifierMappingRow[]> {
    const expression = identifierType === 'UUID' || identifierType === 'CUSTOM' || identifierType === 'NATIONAL_ID'
      ? `btrim(target_identifier)`
      : `lower(btrim(target_identifier))`;
    const needle = identifierType === 'UUID' || identifierType === 'CUSTOM' || identifierType === 'NATIONAL_ID'
      ? normalizedTarget.trim()
      : normalizedTarget.toLowerCase();
    const result = await this.db.query<IdentifierMappingRow>(`SELECT ${MAPPING_COLUMNS} FROM ${this.schema}.identifier_mapping
      WHERE target_namespace_id=$1 AND ${expression} = $2
      ORDER BY updated_at DESC LIMIT 100`, [targetNamespaceId, needle]);
    return result.rows;
  }

  /**
   * Détection de conflit (D03/D04/D05/D09) : toutes les correspondances
   * existantes qui partagent la valeur source normalisée dans le namespace
   * source, OU la valeur cible normalisée dans le namespace cible. La décision
   * (CONFLICT / PENDING_VALIDATION) est prise par la couche service ; le
   * repository ne fait que révéler les faits.
   */
  async findCollisions(input: {
    sourceNamespaceId: string;
    targetNamespaceId: string;
    sourceType: string;
    targetType: string;
    normalizedSource: string;
    normalizedTarget: string;
    excludeId?: string | undefined;
  }): Promise<{ sameSource: IdentifierMappingRow[]; sameTarget: IdentifierMappingRow[] }> {
    const sourceExpr = input.sourceType === 'UUID' || input.sourceType === 'CUSTOM' || input.sourceType === 'NATIONAL_ID'
      ? `btrim(source_identifier)` : `lower(btrim(source_identifier))`;
    const targetExpr = input.targetType === 'UUID' || input.targetType === 'CUSTOM' || input.targetType === 'NATIONAL_ID'
      ? `btrim(target_identifier)` : `lower(btrim(target_identifier))`;
    const [sameSource, sameTarget] = await Promise.all([
      this.db.query<IdentifierMappingRow>(`SELECT ${MAPPING_COLUMNS} FROM ${this.schema}.identifier_mapping
        WHERE source_namespace_id=$1 AND ${sourceExpr}=$2 AND ($3::uuid IS NULL OR id<>$3::uuid)
        ORDER BY updated_at DESC LIMIT 25`, [input.sourceNamespaceId, input.normalizedSource, input.excludeId ?? null]),
      this.db.query<IdentifierMappingRow>(`SELECT ${MAPPING_COLUMNS} FROM ${this.schema}.identifier_mapping
        WHERE target_namespace_id=$1 AND ${targetExpr}=$2 AND ($3::uuid IS NULL OR id<>$3::uuid)
        ORDER BY updated_at DESC LIMIT 25`, [input.targetNamespaceId, input.normalizedTarget, input.excludeId ?? null])
    ]);
    return { sameSource: sameSource.rows, sameTarget: sameTarget.rows };
  }

  async listMappings(filters: {
    limit: number;
    cursor?: { updatedAt: string; id: string } | undefined;
    mappingStatus?: string | undefined;
    sourceNamespaceId?: string | undefined;
    targetNamespaceId?: string | undefined;
  }): Promise<{ rows: IdentifierMappingRow[]; hasMore: boolean }> {
    const params: unknown[] = [];
    const where: string[] = [];
    if (filters.mappingStatus) { params.push(filters.mappingStatus); where.push(`mapping_status=$${params.length}`); }
    if (filters.sourceNamespaceId) { params.push(filters.sourceNamespaceId); where.push(`source_namespace_id=$${params.length}`); }
    if (filters.targetNamespaceId) { params.push(filters.targetNamespaceId); where.push(`target_namespace_id=$${params.length}`); }
    if (filters.cursor) {
      params.push(filters.cursor.updatedAt, filters.cursor.updatedAt, filters.cursor.id);
      where.push(`(updated_at < $${params.length - 2}::timestamptz OR (updated_at = $${params.length - 1}::timestamptz AND id < $${params.length}::uuid))`);
    }
    params.push(filters.limit + 1);
    const result = await this.db.query<IdentifierMappingRow>(`SELECT ${MAPPING_COLUMNS} FROM ${this.schema}.identifier_mapping
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC, id DESC LIMIT $${params.length}`, params);
    const hasMore = result.rows.length > filters.limit;
    return { rows: hasMore ? result.rows.slice(0, filters.limit) : result.rows, hasMore };
  }

  // ---------------------------------------------------------------- history

  async insertHistory(client: PoolClient, input: NewHistory): Promise<void> {
    await this.db.transactionQuery(client, `INSERT INTO ${this.schema}.identifier_mapping_history
      (id,mapping_id,action_type,previous_state,new_state,actor_reference,changed_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
      input.id, input.mappingId, input.actionType,
      input.previousState === null ? null : JSON.stringify(input.previousState),
      input.newState === null ? null : JSON.stringify(input.newState),
      input.actorReference, input.changedAt
    ]);
  }

  async getHistory(id: string): Promise<IdentifierMappingHistoryRow | null> {
    const result = await this.db.query<IdentifierMappingHistoryRow>(
      `SELECT ${HISTORY_COLUMNS} FROM ${this.schema}.identifier_mapping_history WHERE id=$1`, [id]);
    return result.rows[0] ?? null;
  }

  async listHistoryForMapping(mappingId: string, filters: {
    limit: number; cursor?: { changedAt: string; id: string } | undefined; actionType?: string | undefined;
  }): Promise<{ rows: IdentifierMappingHistoryRow[]; hasMore: boolean }> {
    const params: unknown[] = [mappingId];
    const where: string[] = ['mapping_id=$1'];
    if (filters.actionType) { params.push(filters.actionType); where.push(`action_type=$${params.length}`); }
    if (filters.cursor) {
      params.push(filters.cursor.changedAt, filters.cursor.changedAt, filters.cursor.id);
      where.push(`(changed_at < $${params.length - 2}::timestamptz OR (changed_at = $${params.length - 1}::timestamptz AND id < $${params.length}::uuid))`);
    }
    params.push(filters.limit + 1);
    const result = await this.db.query<IdentifierMappingHistoryRow>(`SELECT ${HISTORY_COLUMNS} FROM ${this.schema}.identifier_mapping_history
      WHERE ${where.join(' AND ')} ORDER BY changed_at DESC, id DESC LIMIT $${params.length}`, params);
    const hasMore = result.rows.length > filters.limit;
    return { rows: hasMore ? result.rows.slice(0, filters.limit) : result.rows, hasMore };
  }

  /** Dernière validation POSITIVE postérieure (preuve de re-vérification D08). */
  async latestValidatedSince(mappingId: string, since: string): Promise<IdentifierMappingValidationRow | null> {
    const result = await this.db.query<IdentifierMappingValidationRow>(`SELECT ${VALIDATION_COLUMNS}
      FROM ${this.schema}.identifier_mapping_validation
      WHERE mapping_id=$1 AND validation_status='VALIDATED' AND validated_at > $2::timestamptz
      ORDER BY validated_at DESC LIMIT 1`, [mappingId, since]);
    return result.rows[0] ?? null;
  }

  // -------------------------------------------------------------- validations

  async insertValidation(client: PoolClient, input: NewValidation): Promise<IdentifierMappingValidationRow> {
    const result = await this.db.transactionQuery<IdentifierMappingValidationRow>(client,
      `INSERT INTO ${this.schema}.identifier_mapping_validation
        (id,mapping_id,validation_type,validation_status,validation_result,validated_by,validated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${VALIDATION_COLUMNS}`, [
      input.id, input.mappingId, input.validationType, input.validationStatus,
      input.validationResult === null ? null : JSON.stringify(input.validationResult),
      input.validatedBy, input.validatedAt
    ]);
    return result.rows[0]!;
  }

  async getValidation(id: string): Promise<IdentifierMappingValidationRow | null> {
    const result = await this.db.query<IdentifierMappingValidationRow>(
      `SELECT ${VALIDATION_COLUMNS} FROM ${this.schema}.identifier_mapping_validation WHERE id=$1`, [id]);
    return result.rows[0] ?? null;
  }

  async listValidationsForMapping(mappingId: string, filters: {
    limit: number; cursor?: { validatedAt: string; id: string } | undefined;
    validationStatus?: string | undefined; validationType?: string | undefined;
  }): Promise<{ rows: IdentifierMappingValidationRow[]; hasMore: boolean }> {
    const params: unknown[] = [mappingId];
    const where: string[] = ['mapping_id=$1'];
    if (filters.validationStatus) { params.push(filters.validationStatus); where.push(`validation_status=$${params.length}`); }
    if (filters.validationType) { params.push(filters.validationType); where.push(`validation_type=$${params.length}`); }
    if (filters.cursor) {
      params.push(filters.cursor.validatedAt, filters.cursor.validatedAt, filters.cursor.id);
      where.push(`(coalesce(validated_at,'-infinity'::timestamptz) < $${params.length - 2}::timestamptz
        OR (coalesce(validated_at,'-infinity'::timestamptz) = $${params.length - 1}::timestamptz AND id < $${params.length}::uuid))`);
    }
    params.push(filters.limit + 1);
    const result = await this.db.query<IdentifierMappingValidationRow>(`SELECT ${VALIDATION_COLUMNS}
      FROM ${this.schema}.identifier_mapping_validation WHERE ${where.join(' AND ')}
      ORDER BY coalesce(validated_at,'-infinity'::timestamptz) DESC, id DESC LIMIT $${params.length}`, params);
    const hasMore = result.rows.length > filters.limit;
    return { rows: hasMore ? result.rows.slice(0, filters.limit) : result.rows, hasMore };
  }

  /** Toutes les validations d'une correspondance (preuve SoD sur le créateur). */
  async allValidationsForMapping(client: PoolClient, mappingId: string): Promise<IdentifierMappingValidationRow[]> {
    const result = await this.db.transactionQuery<IdentifierMappingValidationRow>(client,
      `SELECT ${VALIDATION_COLUMNS} FROM ${this.schema}.identifier_mapping_validation
       WHERE mapping_id=$1 ORDER BY coalesce(validated_at,'-infinity'::timestamptz) ASC`, [mappingId]);
    return result.rows;
  }
}
