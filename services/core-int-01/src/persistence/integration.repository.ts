/**
 * Dépôt SQL de CORE-INT-01 — schéma `core_external_integration`.
 *
 * RÈGLES :
 *  - Le service reste STRICTEMENT dans son schéma (assertion du socle).
 *  - `integration_error` est APPEND-ONLY (trigger V001) : uniquement INSERT.
 *  - Les colonnes de bail (`attempt_count`, `lease_owner`, `lease_expires_at`,
 *    `next_retry_at`) proviennent de la migration additive `V005` — arbitrage
 *    du 11 déc. 2026, appliquée au banc de test uniquement.
 *  - Aucune jointure hors schéma : CORE-INT-01 n'est pas propriétaire des
 *    données métier.
 */
import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { DatabaseService } from '@agrikonnect/core-common';

// ─────────────────────────── types de lignes ───────────────────────────

export interface IntegrationDefinitionRow {
  id: string;
  integration_code: string;
  integration_name: string;
  integration_type: string;
  external_system: string;
  direction: string;
  status: string;
  created_at: Date;
  updated_at: Date;
}

export interface ConnectorConfigurationRow {
  id: string;
  integration_definition_id: string;
  configuration_code: string;
  configuration_version: number;
  environment: string;
  endpoint_reference: string | null;
  credentials_reference: string | null;
  configuration_parameters: Record<string, unknown>;
  status: string;
  created_at: Date;
  updated_at: Date;
}

export interface TransformationDefinitionRow {
  id: string;
  integration_definition_id: string;
  transformation_code: string;
  transformation_version: string;
  source_format: string;
  target_format: string;
  transformation_rules: Record<string, unknown>;
  status: string;
  created_at: Date;
}

export interface IntegrationExecutionRow {
  id: string;
  integration_definition_id: string;
  connector_configuration_id: string;
  transformation_definition_id: string | null;
  execution_reference: string;
  execution_status: string;
  correlation_id: string;
  requesting_service: string;
  configuration_snapshot: Record<string, unknown>;
  transformation_rules_snapshot: Record<string, unknown> | null;
  result_summary: Record<string, unknown> | null;
  queued_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  // Colonnes V005 (migration additive approuvée le 11 déc. 2026).
  attempt_count: number;
  lease_owner: string | null;
  lease_expires_at: Date | null;
  next_retry_at: Date | null;
  last_error_code: string | null;
}

export interface IntegrationErrorRow {
  id: string;
  integration_execution_id: string;
  error_code: string;
  error_category: string;
  error_message: string;
  retryable: boolean;
  occurred_at: Date;
}

const UNIQUE_VIOLATION = '23505';

@Injectable()
export class IntegrationRepository {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  private get schema(): string {
    return this.database.schema;
  }

  // ─────────────────────── définitions d'intégration ───────────────────────

  async insertIntegrationDefinition(client: PoolClient, input: {
    id: string; integrationCode: string; integrationName: string; integrationType: string;
    externalSystem: string; direction: string; status: string; createdAt: string;
  }): Promise<IntegrationDefinitionRow> {
    const result = await this.database.transactionQuery<IntegrationDefinitionRow>(client,
      `INSERT INTO ${this.schema}.integration_definition
         (id,integration_code,integration_name,integration_type,external_system,direction,status,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8)
       RETURNING *`,
      [input.id, input.integrationCode, input.integrationName, input.integrationType,
       input.externalSystem, input.direction, input.status, input.createdAt]);
    return result.rows[0]!;
  }

  async findIntegrationById(id: string): Promise<IntegrationDefinitionRow | null> {
    const result = await this.database.query<IntegrationDefinitionRow>(
      `SELECT * FROM ${this.schema}.integration_definition WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
  }

  async findIntegrationByCode(code: string): Promise<IntegrationDefinitionRow | null> {
    const result = await this.database.query<IntegrationDefinitionRow>(
      `SELECT * FROM ${this.schema}.integration_definition WHERE integration_code = $1`, [code]);
    return result.rows[0] ?? null;
  }

  async updateIntegrationDefinition(client: PoolClient, id: string, input: {
    integrationName?: string; integrationType?: string; externalSystem?: string;
    direction?: string; status?: string; updatedAt: string;
  }): Promise<IntegrationDefinitionRow | null> {
    const result = await this.database.transactionQuery<IntegrationDefinitionRow>(client,
      `UPDATE ${this.schema}.integration_definition
          SET integration_name = COALESCE($2, integration_name),
              integration_type = COALESCE($3, integration_type),
              external_system = COALESCE($4, external_system),
              direction = COALESCE($5, direction),
              status = COALESCE($6, status),
              updated_at = $7
        WHERE id = $1
        RETURNING *`,
      [id, input.integrationName ?? null, input.integrationType ?? null, input.externalSystem ?? null,
       input.direction ?? null, input.status ?? null, input.updatedAt]);
    return result.rows[0] ?? null;
  }

  async listIntegrationDefinitions(params: {
    limit: number; cursor?: { code: string; id: string } | undefined; status?: string | undefined;
  }): Promise<IntegrationDefinitionRow[]> {
    const values: unknown[] = [];
    const clauses: string[] = [];
    if (params.status) { values.push(params.status); clauses.push(`status = $${values.length}`); }
    if (params.cursor) {
      values.push(params.cursor.code, params.cursor.id);
      clauses.push(`(integration_code, id) > ($${values.length - 1}, $${values.length})`);
    }
    values.push(params.limit + 1);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const result = await this.database.query<IntegrationDefinitionRow>(
      `SELECT * FROM ${this.schema}.integration_definition ${where}
        ORDER BY integration_code ASC, id ASC LIMIT $${values.length}`, values);
    return result.rows;
  }

  // ─────────────────────── configurations de connecteur ────────────────────

  async insertConnectorConfiguration(client: PoolClient, input: {
    id: string; integrationDefinitionId: string; configurationCode: string; configurationVersion: number;
    environment: string; endpointReference: string | null; credentialsReference: string | null;
    configurationParameters: Record<string, unknown>; status: string; createdAt: string;
  }): Promise<ConnectorConfigurationRow> {
    const result = await this.database.transactionQuery<ConnectorConfigurationRow>(client,
      `INSERT INTO ${this.schema}.connector_configuration
         (id,integration_definition_id,configuration_code,configuration_version,environment,
          endpoint_reference,credentials_reference,configuration_parameters,status,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)
       RETURNING *`,
      [input.id, input.integrationDefinitionId, input.configurationCode, input.configurationVersion,
       input.environment, input.endpointReference, input.credentialsReference,
       JSON.stringify(input.configurationParameters), input.status, input.createdAt]);
    return result.rows[0]!;
  }

  async findConnectorById(id: string): Promise<ConnectorConfigurationRow | null> {
    const result = await this.database.query<ConnectorConfigurationRow>(
      `SELECT * FROM ${this.schema}.connector_configuration WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
  }

  async updateConnectorStatus(client: PoolClient, id: string, status: string, updatedAt: string): Promise<ConnectorConfigurationRow | null> {
    const result = await this.database.transactionQuery<ConnectorConfigurationRow>(client,
      `UPDATE ${this.schema}.connector_configuration SET status = $2, updated_at = $3
        WHERE id = $1 RETURNING *`, [id, status, updatedAt]);
    return result.rows[0] ?? null;
  }

  async listConnectors(params: {
    limit: number; cursor?: { code: string; version: number; id: string } | undefined;
    integrationDefinitionId?: string | undefined; environment?: string | undefined;
  }): Promise<ConnectorConfigurationRow[]> {
    const values: unknown[] = [];
    const clauses: string[] = [];
    if (params.integrationDefinitionId) {
      values.push(params.integrationDefinitionId);
      clauses.push(`integration_definition_id = $${values.length}`);
    }
    if (params.environment) { values.push(params.environment); clauses.push(`environment = $${values.length}`); }
    if (params.cursor) {
      values.push(params.cursor.code, params.cursor.version, params.cursor.id);
      clauses.push(`(configuration_code, configuration_version, id) > ($${values.length - 2}, $${values.length - 1}, $${values.length})`);
    }
    values.push(params.limit + 1);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const result = await this.database.query<ConnectorConfigurationRow>(
      `SELECT * FROM ${this.schema}.connector_configuration ${where}
        ORDER BY configuration_code ASC, configuration_version ASC, id ASC LIMIT $${values.length}`, values);
    return result.rows;
  }

  // ─────────────────────── définitions de transformation ───────────────────

  async insertTransformationDefinition(client: PoolClient, input: {
    id: string; integrationDefinitionId: string; transformationCode: string; transformationVersion: string;
    sourceFormat: string; targetFormat: string; transformationRules: Record<string, unknown>;
    status: string; createdAt: string;
  }): Promise<TransformationDefinitionRow> {
    const result = await this.database.transactionQuery<TransformationDefinitionRow>(client,
      `INSERT INTO ${this.schema}.transformation_definition
         (id,integration_definition_id,transformation_code,transformation_version,source_format,
          target_format,transformation_rules,status,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [input.id, input.integrationDefinitionId, input.transformationCode, input.transformationVersion,
       input.sourceFormat, input.targetFormat, JSON.stringify(input.transformationRules),
       input.status, input.createdAt]);
    return result.rows[0]!;
  }

  async findTransformationById(id: string): Promise<TransformationDefinitionRow | null> {
    const result = await this.database.query<TransformationDefinitionRow>(
      `SELECT * FROM ${this.schema}.transformation_definition WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
  }

  async updateTransformationStatus(client: PoolClient, id: string, status: string): Promise<TransformationDefinitionRow | null> {
    const result = await this.database.transactionQuery<TransformationDefinitionRow>(client,
      `UPDATE ${this.schema}.transformation_definition SET status = $2 WHERE id = $1 RETURNING *`, [id, status]);
    return result.rows[0] ?? null;
  }

  async listTransformations(params: {
    limit: number; cursor?: { code: string; version: string; id: string } | undefined;
    integrationDefinitionId?: string | undefined;
  }): Promise<TransformationDefinitionRow[]> {
    const values: unknown[] = [];
    const clauses: string[] = [];
    if (params.integrationDefinitionId) {
      values.push(params.integrationDefinitionId);
      clauses.push(`integration_definition_id = $${values.length}`);
    }
    if (params.cursor) {
      values.push(params.cursor.code, params.cursor.version, params.cursor.id);
      clauses.push(`(transformation_code, transformation_version, id) > ($${values.length - 2}, $${values.length - 1}, $${values.length})`);
    }
    values.push(params.limit + 1);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const result = await this.database.query<TransformationDefinitionRow>(
      `SELECT * FROM ${this.schema}.transformation_definition ${where}
        ORDER BY transformation_code ASC, transformation_version ASC, id ASC LIMIT $${values.length}`, values);
    return result.rows;
  }

  // ───────────────────────────── exécutions ────────────────────────────────

  async insertExecution(client: PoolClient, input: {
    id: string; integrationDefinitionId: string; connectorConfigurationId: string;
    transformationDefinitionId: string | null; executionReference: string; executionStatus: string;
    correlationId: string; requestingService: string; configurationSnapshot: Record<string, unknown>;
    transformationRulesSnapshot: Record<string, unknown> | null; queuedAt: string;
    nextRetryAt?: string | null;
  }): Promise<IntegrationExecutionRow> {
    const result = await this.database.transactionQuery<IntegrationExecutionRow>(client,
      `INSERT INTO ${this.schema}.integration_execution
         (id,integration_definition_id,connector_configuration_id,transformation_definition_id,
          execution_reference,execution_status,correlation_id,requesting_service,
          configuration_snapshot,transformation_rules_snapshot,result_summary,
          queued_at,started_at,completed_at,attempt_count,lease_owner,lease_expires_at,next_retry_at,last_error_code)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,$11,NULL,NULL,0,NULL,NULL,$12,NULL)
       RETURNING *`,
      [input.id, input.integrationDefinitionId, input.connectorConfigurationId,
       input.transformationDefinitionId, input.executionReference, input.executionStatus,
       input.correlationId, input.requestingService, JSON.stringify(input.configurationSnapshot),
       input.transformationRulesSnapshot === null ? null : JSON.stringify(input.transformationRulesSnapshot),
       input.queuedAt, input.nextRetryAt ?? null]);
    return result.rows[0]!;
  }

  async findExecutionById(id: string): Promise<IntegrationExecutionRow | null> {
    const result = await this.database.query<IntegrationExecutionRow>(
      `SELECT * FROM ${this.schema}.integration_execution WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
  }

  async findExecutionByReference(reference: string): Promise<IntegrationExecutionRow | null> {
    const result = await this.database.query<IntegrationExecutionRow>(
      `SELECT * FROM ${this.schema}.integration_execution WHERE execution_reference = $1`, [reference]);
    return result.rows[0] ?? null;
  }

  /**
   * BAIL ATOMIQUE d'une exécution en file.
   *
   * Le `WHERE` porte la condition d'attribution : l'appelant ne peut prendre
   * que ce qui est réellement libre. `RETURNING` vide = bail perdu (course
   * arbitrée par la base, pas par l'application).
   *
   * Conditions : QUEUED ou RETRY_SCHEDULED échu, et aucun bail actif.
   */
  async acquireLease(client: PoolClient, input: {
    executionId: string; leaseOwner: string; leaseExpiresAt: string; startedAt: string;
  }): Promise<IntegrationExecutionRow | null> {
    const result = await this.database.transactionQuery<IntegrationExecutionRow>(client,
      `UPDATE ${this.schema}.integration_execution
          SET execution_status = 'RUNNING',
              started_at = COALESCE(started_at, $4),
              lease_owner = $2,
              lease_expires_at = $3
        WHERE id = $1
          AND execution_status IN ('QUEUED','RETRY_SCHEDULED')
          AND (lease_expires_at IS NULL OR lease_expires_at < $4)
          AND (next_retry_at IS NULL OR next_retry_at <= $4)
        RETURNING *`,
      [input.executionId, input.leaseOwner, input.leaseExpiresAt, input.startedAt]);
    return result.rows[0] ?? null;
  }

  /** Sélectionne les exécutions à débaucher : file + reprises échues. */
  async claimNextExecution(client: PoolClient, input: {
    leaseOwner: string; leaseExpiresAt: string; now: string;
  }): Promise<IntegrationExecutionRow | null> {
    const candidate = await this.database.transactionQuery<{ id: string }>(client,
      `SELECT id FROM ${this.schema}.integration_execution
        WHERE execution_status IN ('QUEUED','RETRY_SCHEDULED')
          AND (next_retry_at IS NULL OR next_retry_at <= $1)
          AND (lease_expires_at IS NULL OR lease_expires_at < $1)
        ORDER BY queued_at ASC, id ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED`,
      [input.now]);
    const row = candidate.rows[0];
    if (!row) return null;
    return this.acquireLease(client, {
      executionId: row.id, leaseOwner: input.leaseOwner, leaseExpiresAt: input.leaseExpiresAt, startedAt: input.now
    });
  }

  /** Termine une exécution sous bail : vérifie que NOUS détenons le bail. */
  async completeExecution(client: PoolClient, input: {
    executionId: string; leaseOwner: string; executionStatus: string;
    resultSummary: Record<string, unknown> | null; completedAt: string;
  }): Promise<IntegrationExecutionRow | null> {
    const result = await this.database.transactionQuery<IntegrationExecutionRow>(client,
      `UPDATE ${this.schema}.integration_execution
          SET execution_status = $3,
              result_summary = $4,
              completed_at = $5,
              lease_owner = NULL,
              lease_expires_at = NULL,
              next_retry_at = NULL
        WHERE id = $1 AND lease_owner = $2
        RETURNING *`,
      [input.executionId, input.leaseOwner, input.executionStatus,
       input.resultSummary === null ? null : JSON.stringify(input.resultSummary), input.completedAt]);
    return result.rows[0] ?? null;
  }

  /** Planifie une reprise : incrémente les tentatives, pose l'échéance. */
  async scheduleRetry(client: PoolClient, input: {
    executionId: string; leaseOwner: string; nextRetryAt: string; lastErrorCode: string;
  }): Promise<IntegrationExecutionRow | null> {
    const result = await this.database.transactionQuery<IntegrationExecutionRow>(client,
      `UPDATE ${this.schema}.integration_execution
          SET execution_status = 'RETRY_SCHEDULED',
              attempt_count = attempt_count + 1,
              next_retry_at = $3,
              last_error_code = $4,
              lease_owner = NULL,
              lease_expires_at = NULL
        WHERE id = $1 AND lease_owner = $2
        RETURNING *`,
      [input.executionId, input.leaseOwner, input.nextRetryAt, input.lastErrorCode]);
    return result.rows[0] ?? null;
  }

  /** Annulation d'une exécution en file ou en reprise. */
  async cancelBeforeStart(client: PoolClient, input: {
    executionId: string; completedAt: string;
  }): Promise<IntegrationExecutionRow | null> {
    const result = await this.database.transactionQuery<IntegrationExecutionRow>(client,
      // `ck_integration_execution_times` exige started_at dès que completed_at
      // est posé : une annulation avant démarrage renseigne les DEUX bornes
      // (started_at = completed_at), faute de quoi la base refuse la ligne.
      `UPDATE ${this.schema}.integration_execution
          SET execution_status = 'CANCELLED',
              started_at = COALESCE(started_at, $2),
              completed_at = GREATEST($2::timestamptz, COALESCE(started_at, $2::timestamptz)),
              next_retry_at = NULL,
              lease_owner = NULL,
              lease_expires_at = NULL
        WHERE id = $1 AND execution_status IN ('QUEUED','RETRY_SCHEDULED')
        RETURNING *`, [input.executionId, input.completedAt]);
    return result.rows[0] ?? null;
  }

  async listExecutions(params: {
    limit: number; cursor?: { queuedAt: string; id: string } | undefined;
    executionStatus?: string | undefined; requestingService?: string | undefined;
    correlationId?: string | undefined; integrationDefinitionId?: string | undefined;
  }): Promise<IntegrationExecutionRow[]> {
    const values: unknown[] = [];
    const clauses: string[] = [];
    const add = (column: string, value: unknown) => { values.push(value); clauses.push(`${column} = $${values.length}`); };
    if (params.executionStatus) add('execution_status', params.executionStatus);
    if (params.requestingService) add('requesting_service', params.requestingService);
    if (params.correlationId) add('correlation_id', params.correlationId);
    if (params.integrationDefinitionId) add('integration_definition_id', params.integrationDefinitionId);
    if (params.cursor) {
      values.push(params.cursor.queuedAt, params.cursor.id);
      clauses.push(`(queued_at, id) > ($${values.length - 1}, $${values.length})`);
    }
    values.push(params.limit + 1);
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const result = await this.database.query<IntegrationExecutionRow>(
      `SELECT * FROM ${this.schema}.integration_execution ${where}
        ORDER BY queued_at ASC, id ASC LIMIT $${values.length}`, values);
    return result.rows;
  }

  /** Compte les exécutions actives d'un connecteur — débit contrôlé. */
  /** Vrai si la référence d'exécution est déjà prise (contrôle préalable). */
  async executionReferenceExists(executionReference: string): Promise<boolean> {
    const result = await this.database.query<{ exists: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM ${this.schema}.integration_execution WHERE execution_reference = $1) AS exists`,
      [executionReference]);
    return result.rows[0]?.exists === true;
  }

  async countActiveByConnector(client: PoolClient, connectorConfigurationId: string): Promise<number> {
    const result = await this.database.transactionQuery<{ count: string }>(client,
      `SELECT count(*)::text AS count FROM ${this.schema}.integration_execution
        WHERE connector_configuration_id = $1 AND execution_status IN ('QUEUED','RUNNING')`,
      [connectorConfigurationId]);
    return Number(result.rows[0]?.count ?? '0');
  }

  // ───────────────────────────── erreurs ───────────────────────────────────

  /** `integration_error` est APPEND-ONLY : insert uniquement, jamais update. */
  async insertError(client: PoolClient, input: {
    id: string; integrationExecutionId: string; errorCode: string; errorCategory: string;
    errorMessage: string; retryable: boolean; occurredAt: string;
  }): Promise<IntegrationErrorRow> {
    const result = await this.database.transactionQuery<IntegrationErrorRow>(client,
      `INSERT INTO ${this.schema}.integration_error
         (id,integration_execution_id,error_code,error_category,error_message,retryable,occurred_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING *`,
      [input.id, input.integrationExecutionId, input.errorCode, input.errorCategory,
       input.errorMessage, input.retryable, input.occurredAt]);
    return result.rows[0]!;
  }

  async findErrorById(id: string): Promise<IntegrationErrorRow | null> {
    const result = await this.database.query<IntegrationErrorRow>(
      `SELECT * FROM ${this.schema}.integration_error WHERE id = $1`, [id]);
    return result.rows[0] ?? null;
  }

  async listErrorsByExecution(params: {
    executionId: string; limit: number; cursor?: { occurredAt: string; id: string } | undefined;
  }): Promise<IntegrationErrorRow[]> {
    const values: unknown[] = [params.executionId];
    const clauses = ['integration_execution_id = $1'];
    if (params.cursor) {
      values.push(params.cursor.occurredAt, params.cursor.id);
      clauses.push(`(occurred_at, id) > ($${values.length - 1}, $${values.length})`);
    }
    values.push(params.limit + 1);
    const result = await this.database.query<IntegrationErrorRow>(
      `SELECT * FROM ${this.schema}.integration_error WHERE ${clauses.join(' AND ')}
        ORDER BY occurred_at ASC, id ASC LIMIT $${values.length}`, values);
    return result.rows;
  }

  // ────────────────────────── intégrité du schéma ──────────────────────────

  /** Vérifie que le schéma déployé est bien celui attendu. */
  async currentSchema(): Promise<string> {
    const result = await this.database.query<{ current_schema: string }>('SELECT current_schema()');
    return result.rows[0]?.current_schema ?? '';
  }

  /** Liste les tables du schéma — contrôle d'isolation. */
  async tablesInSchema(): Promise<string[]> {
    const result = await this.database.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name`,
      [this.schema]);
    return result.rows.map((row) => row.table_name);
  }

  static isUniqueViolation(error: unknown): { constraint?: string } | null {
    const candidate = error as { code?: string; constraint?: string };
    return candidate?.code === UNIQUE_VIOLATION ? candidate : null;
  }
}
