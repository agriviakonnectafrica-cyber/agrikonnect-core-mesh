import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '@agrikonnect/core-common';
import {
  EventConsumerRegistrationRow, EventDefinitionRow, EventProducerRegistrationRow, EventSchemaVersionRow
} from '../domain/event.types';

/**
 * Accès PostgreSQL confiné au schéma `core_event_registry` (base AGRIKONNECT_DB_02).
 *
 * Toutes les requêtes passent par `DatabaseService`, qui refuse toute référence
 * à un autre schéma (`assertOwnSchema`) : l'isolation V1–V10 est structurelle,
 * pas seulement conventionnelle.
 *
 * Les colonnes de paternité (`created_by`/`validated_by`/`published_by`) sont
 * ajoutées par la migration V005 du service — voir `infra/sql/evt-01/`.
 */
const TS = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const DEFINITION_COLUMNS = `id,event_code,event_name,description,owning_service,status,
  ${TS('created_at')} AS created_at,${TS('updated_at')} AS updated_at`;

const SCHEMA_COLUMNS = `id,event_definition_id,version,schema_format,schema_definition,is_active,version_status,
  CASE WHEN published_at IS NULL THEN NULL ELSE ${TS('published_at')} END AS published_at,
  ${TS('created_at')} AS created_at,created_by,validated_by,published_by,compatibility_mode`;

const PRODUCER_COLUMNS = `id,event_definition_id,producer_service,status,
  ${TS('registered_at')} AS registered_at,
  CASE WHEN revoked_at IS NULL THEN NULL ELSE ${TS('revoked_at')} END AS revoked_at`;

const CONSUMER_COLUMNS = `id,event_definition_id,consumer_service,subscription_mode,status,
  ${TS('registered_at')} AS registered_at,
  CASE WHEN revoked_at IS NULL THEN NULL ELSE ${TS('revoked_at')} END AS revoked_at`;

@Injectable()
export class RegistryRepository {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private get schema(): string {
    return this.db.schema;
  }

  // --------------------------------------------------------- EVENT_DEFINITION

  async getDefinition(id: string, client?: PoolClient): Promise<EventDefinitionRow | null> {
    const sql = `SELECT ${DEFINITION_COLUMNS} FROM ${this.schema}.event_definition WHERE id=$1`;
    const result = client
      ? await this.db.transactionQuery<EventDefinitionRow>(client, sql, [id])
      : await this.db.query<EventDefinitionRow>(sql, [id]);
    return result.rows[0] ?? null;
  }

  async lockDefinition(client: PoolClient, id: string): Promise<EventDefinitionRow | null> {
    const result = await this.db.transactionQuery<EventDefinitionRow>(client,
      `SELECT ${DEFINITION_COLUMNS} FROM ${this.schema}.event_definition WHERE id=$1 FOR UPDATE`, [id]);
    return result.rows[0] ?? null;
  }

  async getDefinitionByCode(code: string): Promise<EventDefinitionRow | null> {
    const result = await this.db.query<EventDefinitionRow>(
      `SELECT ${DEFINITION_COLUMNS} FROM ${this.schema}.event_definition WHERE event_code=$1`, [code]);
    return result.rows[0] ?? null;
  }

  async insertDefinition(client: PoolClient, input: {
    id: string; code: string; name: string; description: string | null;
    owningService: string; at: string;
  }): Promise<EventDefinitionRow> {
    const result = await this.db.transactionQuery<EventDefinitionRow>(client,
      `INSERT INTO ${this.schema}.event_definition
        (id,event_code,event_name,description,owning_service,status,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,'DRAFT',$6,$6) RETURNING ${DEFINITION_COLUMNS}`,
      [input.id, input.code, input.name, input.description, input.owningService, input.at]);
    return result.rows[0]!;
  }

  async updateDefinition(client: PoolClient, id: string, input: {
    name?: string | null | undefined; description?: string | null | undefined; status?: string | undefined; at: string;
  }): Promise<EventDefinitionRow> {
    const sets: string[] = [];
    const params: unknown[] = [id];
    if (input.name !== undefined) { params.push(input.name); sets.push(`event_name=$${params.length}`); }
    if (input.description !== undefined) { params.push(input.description); sets.push(`description=$${params.length}`); }
    if (input.status !== undefined) { params.push(input.status); sets.push(`status=$${params.length}`); }
    params.push(input.at);
    sets.push(`updated_at=$${params.length}`);
    const result = await this.db.transactionQuery<EventDefinitionRow>(client,
      `UPDATE ${this.schema}.event_definition SET ${sets.join(',')} WHERE id=$1 RETURNING ${DEFINITION_COLUMNS}`, params);
    return result.rows[0]!;
  }

  async listDefinitions(filters: {
    limit: number; cursor?: { code: string; id: string } | undefined;
    status?: string | undefined; owningService?: string | undefined;
  }): Promise<{ rows: EventDefinitionRow[]; hasMore: boolean }> {
    const params: unknown[] = [];
    const where: string[] = [];
    if (filters.status) { params.push(filters.status); where.push(`status=$${params.length}`); }
    if (filters.owningService) { params.push(filters.owningService); where.push(`owning_service=$${params.length}`); }
    if (filters.cursor) {
      params.push(filters.cursor.code, filters.cursor.code, filters.cursor.id);
      where.push(`(event_code > $${params.length - 2} OR (event_code = $${params.length - 1} AND id > $${params.length}))`);
    }
    params.push(filters.limit + 1);
    const result = await this.db.query<EventDefinitionRow>(`SELECT ${DEFINITION_COLUMNS} FROM ${this.schema}.event_definition
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY event_code, id LIMIT $${params.length}`, params);
    const hasMore = result.rows.length > filters.limit;
    return { rows: hasMore ? result.rows.slice(0, filters.limit) : result.rows, hasMore };
  }

  // ---------------------------------------------------- EVENT_SCHEMA_VERSION

  async getSchemaVersion(id: string, client?: PoolClient): Promise<EventSchemaVersionRow | null> {
    const sql = `SELECT ${SCHEMA_COLUMNS} FROM ${this.schema}.event_schema_version WHERE id=$1`;
    const result = client
      ? await this.db.transactionQuery<EventSchemaVersionRow>(client, sql, [id])
      : await this.db.query<EventSchemaVersionRow>(sql, [id]);
    return result.rows[0] ?? null;
  }

  async lockSchemaVersion(client: PoolClient, id: string): Promise<EventSchemaVersionRow | null> {
    const result = await this.db.transactionQuery<EventSchemaVersionRow>(client,
      `SELECT ${SCHEMA_COLUMNS} FROM ${this.schema}.event_schema_version WHERE id=$1 FOR UPDATE`, [id]);
    return result.rows[0] ?? null;
  }

  /** Dernière version PUBLIÉE (référence de compatibilité BACKWARD). */
  async latestPublished(definitionId: string, client?: PoolClient): Promise<EventSchemaVersionRow | null> {
    const sql = `SELECT ${SCHEMA_COLUMNS} FROM ${this.schema}.event_schema_version
      WHERE event_definition_id=$1 AND version_status IN ('PUBLISHED','DEPRECATED')
      ORDER BY string_to_array(version,'.')::int[] DESC LIMIT 1`;
    const result = client
      ? await this.db.transactionQuery<EventSchemaVersionRow>(client, sql, [definitionId])
      : await this.db.query<EventSchemaVersionRow>(sql, [definitionId]);
    return result.rows[0] ?? null;
  }

  /**
   * Dernière version de RÉFÉRENCE pour le contrôle de compatibilité à la création.
   *
   * Ce n'est pas seulement la dernière PUBLIÉE : comparer deux DRAFT successifs
   * est indispensable, sinon une v1.1.0 cassante pourrait être créée dès lors
   * qu'aucune version n'a encore été publiée. Seules les versions RETIRED sont
   * exclues (contrat abandonné, il ne contraint plus).
   */
  async latestReferenceVersion(definitionId: string, client?: PoolClient): Promise<EventSchemaVersionRow | null> {
    const sql = `SELECT ${SCHEMA_COLUMNS} FROM ${this.schema}.event_schema_version
      WHERE event_definition_id=$1 AND version_status <> 'RETIRED'
      ORDER BY string_to_array(version,'.')::int[] DESC LIMIT 1`;
    const result = client
      ? await this.db.transactionQuery<EventSchemaVersionRow>(client, sql, [definitionId])
      : await this.db.query<EventSchemaVersionRow>(sql, [definitionId]);
    return result.rows[0] ?? null;
  }

  async findSchemaVersionByNumber(definitionId: string, version: string, client?: PoolClient): Promise<EventSchemaVersionRow | null> {
    const sql = `SELECT ${SCHEMA_COLUMNS} FROM ${this.schema}.event_schema_version
      WHERE event_definition_id=$1 AND version=$2`;
    const result = client
      ? await this.db.transactionQuery<EventSchemaVersionRow>(client, sql, [definitionId, version])
      : await this.db.query<EventSchemaVersionRow>(sql, [definitionId, version]);
    return result.rows[0] ?? null;
  }

  async insertSchemaVersion(client: PoolClient, input: {
    id: string; definitionId: string; version: string; format: string;
    definition: Record<string, unknown>; compatibilityMode: string; createdBy: string; at: string;
  }): Promise<EventSchemaVersionRow> {
    const result = await this.db.transactionQuery<EventSchemaVersionRow>(client,
      `INSERT INTO ${this.schema}.event_schema_version
        (id,event_definition_id,version,schema_format,schema_definition,is_active,version_status,published_at,created_at,
         created_by,compatibility_mode)
       VALUES ($1,$2,$3,$4,$5::jsonb,true,'DRAFT',NULL,$6,$7,$8) RETURNING ${SCHEMA_COLUMNS}`,
      [input.id, input.definitionId, input.version, input.format, JSON.stringify(input.definition),
        input.at, input.createdBy, input.compatibilityMode]);
    return result.rows[0]!;
  }

  /** Transition de statut seule : les colonnes de contenu restent intactes (immuabilité). */
  async transitionSchemaVersion(client: PoolClient, id: string, input: {
    status: string; actor: string; at: string; role: 'validator' | 'publisher';
  }): Promise<EventSchemaVersionRow> {
    // Le trigger d'immuabilité (V001) n'autorise, sur une ligne déjà publiée,
    // QUE les colonnes `version_status` et `is_active`. La paternité et
    // `published_at` sont donc renseignées AVANT publication, dans la MÊME
    // instruction que la transition (les CHECK D08 portent sur l'état final).
    const sets = [`version_status=$2`];
    const params: unknown[] = [id, input.status];
    if (input.role === 'validator') { params.push(input.actor); sets.push(`validated_by=$${params.length}`); }
    if (input.role === 'publisher') { params.push(input.actor); sets.push(`published_by=$${params.length}`); }
    if (input.status === 'PUBLISHED') {
      params.push(input.at); sets.push(`published_at=$${params.length}`);
      // La publication rend la version active.
      sets.push(`is_active=true`);
    }
    const result = await this.db.transactionQuery<EventSchemaVersionRow>(client,
      `UPDATE ${this.schema}.event_schema_version SET ${sets.join(',')} WHERE id=$1 RETURNING ${SCHEMA_COLUMNS}`, params);
    return result.rows[0]!;
  }

  /** Une seule version active par définition : `is_active` matérialise la version courante. */
  async deactivateOtherVersions(client: PoolClient, definitionId: string, keepId: string): Promise<void> {
    await this.db.transactionQuery(client,
      `UPDATE ${this.schema}.event_schema_version SET is_active=false
        WHERE event_definition_id=$1 AND id<>$2 AND is_active=true`, [definitionId, keepId]);
  }

  async listSchemaVersions(definitionId: string, filters: {
    limit: number; cursor?: { version: string; id: string } | undefined; status?: string | undefined;
    isActive?: boolean | undefined;
  }): Promise<{ rows: EventSchemaVersionRow[]; hasMore: boolean }> {
    const params: unknown[] = [definitionId];
    let activeClause = '';
    if (filters.isActive !== undefined) {
      params.push(filters.isActive);
      activeClause = ` AND is_active = $${params.length}`;
    }
    const where: string[] = ['event_definition_id=$1'];
    if (filters.status) { params.push(filters.status); where.push(`version_status=$${params.length}`); }
    if (activeClause) where.push(activeClause.replace(' AND ', ''));
    if (filters.cursor) {
      params.push(filters.cursor.version, filters.cursor.version, filters.cursor.id);
      where.push(`(version > $${params.length - 2} OR (version = $${params.length - 1} AND id > $${params.length}))`);
    }
    params.push(filters.limit + 1);
    const result = await this.db.query<EventSchemaVersionRow>(`SELECT ${SCHEMA_COLUMNS} FROM ${this.schema}.event_schema_version
      WHERE ${where.join(' AND ')} ORDER BY version, id LIMIT $${params.length}`, params);
    const hasMore = result.rows.length > filters.limit;
    return { rows: hasMore ? result.rows.slice(0, filters.limit) : result.rows, hasMore };
  }

  // -------------------------------------------- EVENT_PRODUCER_REGISTRATION

  async getProducer(id: string, client?: PoolClient): Promise<EventProducerRegistrationRow | null> {
    const sql = `SELECT ${PRODUCER_COLUMNS} FROM ${this.schema}.event_producer_registration WHERE id=$1`;
    const result = client
      ? await this.db.transactionQuery<EventProducerRegistrationRow>(client, sql, [id])
      : await this.db.query<EventProducerRegistrationRow>(sql, [id]);
    return result.rows[0] ?? null;
  }

  async lockProducer(client: PoolClient, id: string): Promise<EventProducerRegistrationRow | null> {
    const result = await this.db.transactionQuery<EventProducerRegistrationRow>(client,
      `SELECT ${PRODUCER_COLUMNS} FROM ${this.schema}.event_producer_registration WHERE id=$1 FOR UPDATE`, [id]);
    return result.rows[0] ?? null;
  }

  async insertProducer(client: PoolClient, input: {
    id: string; definitionId: string; service: string; at: string;
  }): Promise<EventProducerRegistrationRow> {
    const result = await this.db.transactionQuery<EventProducerRegistrationRow>(client,
      `INSERT INTO ${this.schema}.event_producer_registration
        (id,event_definition_id,producer_service,status,registered_at,revoked_at)
       VALUES ($1,$2,$3,'ACTIVE',$4,NULL) RETURNING ${PRODUCER_COLUMNS}`,
      [input.id, input.definitionId, input.service, input.at]);
    return result.rows[0]!;
  }

  async revokeProducer(client: PoolClient, id: string, at: string): Promise<EventProducerRegistrationRow> {
    const result = await this.db.transactionQuery<EventProducerRegistrationRow>(client,
      `UPDATE ${this.schema}.event_producer_registration SET status='REVOKED',revoked_at=$2
        WHERE id=$1 AND revoked_at IS NULL RETURNING ${PRODUCER_COLUMNS}`, [id, at]);
    return result.rows[0]!;
  }

  async listProducers(definitionId: string, filters: {
    limit: number; cursor?: { registeredAt: string; id: string } | undefined; status?: string | undefined;
  }): Promise<{ rows: EventProducerRegistrationRow[]; hasMore: boolean }> {
    const params: unknown[] = [definitionId];
    const where: string[] = ['event_definition_id=$1'];
    if (filters.status) { params.push(filters.status); where.push(`status=$${params.length}`); }
    if (filters.cursor) {
      params.push(filters.cursor.registeredAt, filters.cursor.registeredAt, filters.cursor.id);
      where.push(`(registered_at > $${params.length - 2}::timestamptz OR (registered_at = $${params.length - 1}::timestamptz AND id > $${params.length}))`);
    }
    params.push(filters.limit + 1);
    const result = await this.db.query<EventProducerRegistrationRow>(`SELECT ${PRODUCER_COLUMNS}
      FROM ${this.schema}.event_producer_registration WHERE ${where.join(' AND ')}
      ORDER BY registered_at, id LIMIT $${params.length}`, params);
    const hasMore = result.rows.length > filters.limit;
    return { rows: hasMore ? result.rows.slice(0, filters.limit) : result.rows, hasMore };
  }

  // -------------------------------------------- EVENT_CONSUMER_REGISTRATION

  async getConsumer(id: string, client?: PoolClient): Promise<EventConsumerRegistrationRow | null> {
    const sql = `SELECT ${CONSUMER_COLUMNS} FROM ${this.schema}.event_consumer_registration WHERE id=$1`;
    const result = client
      ? await this.db.transactionQuery<EventConsumerRegistrationRow>(client, sql, [id])
      : await this.db.query<EventConsumerRegistrationRow>(sql, [id]);
    return result.rows[0] ?? null;
  }

  async lockConsumer(client: PoolClient, id: string): Promise<EventConsumerRegistrationRow | null> {
    const result = await this.db.transactionQuery<EventConsumerRegistrationRow>(client,
      `SELECT ${CONSUMER_COLUMNS} FROM ${this.schema}.event_consumer_registration WHERE id=$1 FOR UPDATE`, [id]);
    return result.rows[0] ?? null;
  }

  async insertConsumer(client: PoolClient, input: {
    id: string; definitionId: string; service: string; mode: string; at: string;
  }): Promise<EventConsumerRegistrationRow> {
    const result = await this.db.transactionQuery<EventConsumerRegistrationRow>(client,
      `INSERT INTO ${this.schema}.event_consumer_registration
        (id,event_definition_id,consumer_service,subscription_mode,status,registered_at,revoked_at)
       VALUES ($1,$2,$3,$4,'ACTIVE',$5,NULL) RETURNING ${CONSUMER_COLUMNS}`,
      [input.id, input.definitionId, input.service, input.mode, input.at]);
    return result.rows[0]!;
  }

  async revokeConsumer(client: PoolClient, id: string, at: string): Promise<EventConsumerRegistrationRow> {
    const result = await this.db.transactionQuery<EventConsumerRegistrationRow>(client,
      `UPDATE ${this.schema}.event_consumer_registration SET status='REVOKED',revoked_at=$2
        WHERE id=$1 AND revoked_at IS NULL RETURNING ${CONSUMER_COLUMNS}`, [id, at]);
    return result.rows[0]!;
  }

  async listConsumers(definitionId: string, filters: {
    limit: number; cursor?: { registeredAt: string; id: string } | undefined;
    status?: string | undefined; mode?: string | undefined;
  }): Promise<{ rows: EventConsumerRegistrationRow[]; hasMore: boolean }> {
    const params: unknown[] = [definitionId];
    const where: string[] = ['event_definition_id=$1'];
    if (filters.status) { params.push(filters.status); where.push(`status=$${params.length}`); }
    if (filters.mode) { params.push(filters.mode); where.push(`subscription_mode=$${params.length}`); }
    if (filters.cursor) {
      params.push(filters.cursor.registeredAt, filters.cursor.registeredAt, filters.cursor.id);
      where.push(`(registered_at > $${params.length - 2}::timestamptz OR (registered_at = $${params.length - 1}::timestamptz AND id > $${params.length}))`);
    }
    params.push(filters.limit + 1);
    const result = await this.db.query<EventConsumerRegistrationRow>(`SELECT ${CONSUMER_COLUMNS}
      FROM ${this.schema}.event_consumer_registration WHERE ${where.join(' AND ')}
      ORDER BY registered_at, id LIMIT $${params.length}`, params);
    const hasMore = result.rows.length > filters.limit;
    return { rows: hasMore ? result.rows.slice(0, filters.limit) : result.rows, hasMore };
  }

  // ------------------------------------------------------------- comptage

  async countAll(): Promise<Record<string, number>> {
    const result = await this.db.query<{ table_name: string; n: string }>(`
      SELECT 'event_definition' AS table_name, count(*)::text AS n FROM ${this.schema}.event_definition
      UNION ALL SELECT 'event_schema_version', count(*)::text FROM ${this.schema}.event_schema_version
      UNION ALL SELECT 'event_producer_registration', count(*)::text FROM ${this.schema}.event_producer_registration
      UNION ALL SELECT 'event_consumer_registration', count(*)::text FROM ${this.schema}.event_consumer_registration
      UNION ALL SELECT 'technical_outbox_event', count(*)::text FROM ${this.schema}.technical_outbox_event`);
    return Object.fromEntries(result.rows.map((row) => [row.table_name, Number(row.n)]));
  }
}
