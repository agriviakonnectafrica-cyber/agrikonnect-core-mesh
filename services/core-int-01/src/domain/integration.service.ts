/**
 * Orchestration métier CORE-INT-01.
 *
 * Responsabilités : définitions, connecteurs, transformations, exécutions,
 * bail atomique, retry/backoff/DLQ, résultats partiels, Outbox atomique,
 * audit signé. Aucune logique de transport HTTP ici.
 *
 * DÉCISIONS STRUCTURANTES (toutes justifiées dans le code) :
 *  D1. Le snapshot de configuration et le snapshot de règles sont FIGÉS à la
 *      création de l'exécution : une exécution ne relit jamais les
 *      définitions (« version exacte » exigée par la mission et par l'ERD).
 *  D2. Le bail est pris par UPDATE conditionnel ; le perdant obtient `null`,
 *      pas une exception — la course est arbitrée par la base.
 *  D3. `result_summary` suit strictement le schéma approuvé (5 champs) et
 *      refuse tout contenu métier ou secret.
 *  D4. Toute transition d'état passe par le catalogue B8 ; une transition
 *      interdite lève `ILLEGAL_TRANSITION` avant d'écrire.
 *  D5. Les événements Outbox sont écrits dans la MÊME transaction que
 *      l'état qu'ils décrivent.
 *  D6. `integration_error` est append-only : on n'y écrit que des INSERT.
 */
import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import {
  DatabaseService, ExternalConfigService, TransactionalOutbox, uuidV7,
  formatUtcMicros, nowUtcMicros, d08Error
} from '@agrikonnect/core-common';
import {
  ExecutionStatus, DefinitionStatus, IntegrationDirection,
  canTransitionExecution, canTransitionDefinition, isDefinitionStatus,
  isIntegrationDirection, isExecutionStatus, EXECUTABLE_DEFINITION_STATUSES
} from '../domain/status-catalog';
import {
  EVENT_DEFINITIONS, Int01EventType, IntegrationErrorPayload, IntegrationExecutionPayload,
  outboxIdempotencyKey, partitionKeyFor
} from '../domain/event-payloads';
import {
  ResultSummary, RetryPolicy, buildResultSummary, decideRetry, outcomeFromSummary,
  isErrorCategory, ErrorCategory, isNaturallyRetryable
} from '../domain/execution-policy';
import {
  TransformationRules, validateTransformationRules, applyTransformation,
  TransformationRecord, TransformationError
} from '../domain/transformation';
import { containsForbiddenKey, redact } from '../domain/redaction';
import { INT_ERROR_CODES, conflict, invalid, notFound, unprocessable } from '../domain/int-errors';
import {
  IntegrationDefinitionRow, IntegrationRepository, ConnectorConfigurationRow,
  TransformationDefinitionRow, IntegrationExecutionRow, IntegrationErrorRow
} from '../persistence/integration.repository';

export interface ServiceInputContext {
  readonly traceparent: string | null;
  readonly producerInstance: string;
}

export interface ListPage<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export interface ExecutionOutcome {
  readonly execution: IntegrationExecutionRow;
  readonly summary: ResultSummary;
  readonly errors: readonly IntegrationErrorRow[];
}

@Injectable()
export class IntegrationService {
  constructor(
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(ExternalConfigService) private readonly config: ExternalConfigService,
    @Inject(TransactionalOutbox) private readonly outbox: TransactionalOutbox,
    @Inject(IntegrationRepository) private readonly repository: IntegrationRepository
  ) {}

  // ══════════════════════ définitions d'intégration ══════════════════════

  async createIntegrationDefinition(input: {
    integrationCode: string; integrationName: string; integrationType: string;
    externalSystem: string; direction: string;
  }, ctx: ServiceInputContext): Promise<IntegrationDefinitionRow> {
    if (!isIntegrationDirection(input.direction)) throw invalid.direction(input.direction);
    const now = formatUtcMicros(nowUtcMicros());
    try {
      return await this.database.transaction(async (client) => {
        const row = await this.repository.insertIntegrationDefinition(client, {
          id: uuidV7(), integrationCode: input.integrationCode, integrationName: input.integrationName,
          integrationType: input.integrationType, externalSystem: input.externalSystem,
          direction: input.direction as IntegrationDirection,
          // Une définition naît TOUJOURS en DRAFT : on ne crée pas directement
          // un élément actif et exécutable par API.
          status: 'DRAFT', createdAt: now
        });
        return row;
      });
    } catch (error) {
      const unique = IntegrationRepository.isUniqueViolation(error);
      if (unique?.constraint?.includes('integration_code')) throw conflict.duplicateIntegration(input.integrationCode);
      throw error;
    }
  }

  async updateIntegrationDefinition(id: string, patch: {
    integrationName?: string; integrationType?: string; externalSystem?: string;
    direction?: string; status?: string;
  }, ctx: ServiceInputContext): Promise<IntegrationDefinitionRow> {
    const existing = await this.repository.findIntegrationById(id);
    if (!existing) throw notFound.integration(id);
    if (existing.status === 'ARCHIVED') throw unprocessable.archived();
    if (patch.direction !== undefined && !isIntegrationDirection(patch.direction)) {
      throw invalid.direction(patch.direction);
    }
    if (patch.status !== undefined) {
      if (!isDefinitionStatus(patch.status)) throw invalid.definitionStatus(patch.status);
      if (!canTransitionDefinition(existing.status as DefinitionStatus, patch.status as DefinitionStatus)) {
        throw d08Error(409, 'ILLEGAL_TRANSITION',
          `Transition de statut ${existing.status} → ${patch.status} interdite.`);
      }
    }
    const now = formatUtcMicros(nowUtcMicros());
    return this.database.transaction(async (client) => {
      const updated = await this.repository.updateIntegrationDefinition(client, id, {
        ...(patch.integrationName !== undefined ? { integrationName: patch.integrationName } : {}),
        ...(patch.integrationType !== undefined ? { integrationType: patch.integrationType } : {}),
        ...(patch.externalSystem !== undefined ? { externalSystem: patch.externalSystem } : {}),
        ...(patch.direction !== undefined ? { direction: patch.direction } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        updatedAt: now
      });
      if (!updated) throw notFound.integration(id);
      return updated;
    });
  }

  async getIntegrationDefinition(id: string): Promise<IntegrationDefinitionRow> {
    const row = await this.repository.findIntegrationById(id);
    if (!row) throw notFound.integration(id);
    return row;
  }

  async listIntegrationDefinitions(params: {
    limit: number; cursor?: { code: string; id: string } | undefined; status?: string | undefined;
  }): Promise<ListPage<IntegrationDefinitionRow>> {
    if (params.status !== undefined && !isDefinitionStatus(params.status)) {
      throw invalid.definitionStatus(params.status);
    }
    const rows = await this.repository.listIntegrationDefinitions(params);
    const hasMore = rows.length > params.limit;
    const items = hasMore ? rows.slice(0, params.limit) : rows;
    const last = items[items.length - 1];
    return {
      items,
      hasMore,
      nextCursor: hasMore && last ? JSON.stringify({ code: last.integration_code, id: last.id }) : null
    };
  }

  // ══════════════════ configurations de connecteur ═══════════════════════

  async createConnectorConfiguration(input: {
    integrationDefinitionId: string; configurationCode: string; configurationVersion: number;
    environment: string; endpointReference?: string | null; credentialsReference?: string | null;
    configurationParameters?: Record<string, unknown> | null;
  }, ctx: ServiceInputContext): Promise<ConnectorConfigurationRow> {
    const definition = await this.repository.findIntegrationById(input.integrationDefinitionId);
    if (!definition) throw notFound.integration(input.integrationDefinitionId);

    // Aucun secret en clair : la base le refuse (CHECK), on refuse AVANT avec
    // un message métier exploitable.
    const parameters = input.configurationParameters ?? {};
    if (containsForbiddenKey(parameters)) throw invalid.inlineSecret('configurationParameters');
    if (containsForbiddenKey({ credentialsReference: input.credentialsReference ?? '' })) {
      // Une RÉFÉRENCE est attendue, pas une valeur. On vérifie qu'elle a bien
      // la forme d'un chemin Vault plutôt qu'un secret.
      const ref = input.credentialsReference ?? '';
      if (!ref.startsWith('secret/') && !ref.startsWith('agrikonnect/')) {
        throw invalid.inlineSecret('credentialsReference');
      }
    }

    const now = formatUtcMicros(nowUtcMicros());
    try {
      return await this.database.transaction(async (client) => {
        return this.repository.insertConnectorConfiguration(client, {
          id: uuidV7(), integrationDefinitionId: input.integrationDefinitionId,
          configurationCode: input.configurationCode, configurationVersion: input.configurationVersion,
          environment: input.environment, endpointReference: input.endpointReference ?? null,
          credentialsReference: input.credentialsReference ?? null, configurationParameters: parameters,
          status: 'DRAFT', createdAt: now
        });
      });
    } catch (error) {
      const unique = IntegrationRepository.isUniqueViolation(error);
      if (unique?.constraint?.includes('uq_connector_configuration_version')) {
        throw conflict.duplicateConfigurationVersion(input.configurationCode, input.configurationVersion);
      }
      throw error;
    }
  }

  async getConnectorConfiguration(id: string): Promise<ConnectorConfigurationRow> {
    const row = await this.repository.findConnectorById(id);
    if (!row) throw notFound.connector(id);
    return row;
  }

  async updateConnectorConfiguration(id: string, patch: { status: string }, ctx: ServiceInputContext): Promise<ConnectorConfigurationRow> {
    const existing = await this.repository.findConnectorById(id);
    if (!existing) throw notFound.connector(id);
    if (existing.status === 'ARCHIVED') throw unprocessable.archived();
    if (!isDefinitionStatus(patch.status)) throw invalid.definitionStatus(patch.status);
    if (!canTransitionDefinition(existing.status as DefinitionStatus, patch.status as DefinitionStatus)) {
      throw d08Error(409, 'ILLEGAL_TRANSITION', `Transition de statut ${existing.status} → ${patch.status} interdite.`);
    }
    const now = formatUtcMicros(nowUtcMicros());
    return this.database.transaction(async (client) => {
      const updated = await this.repository.updateConnectorStatus(client, id, patch.status, now);
      if (!updated) throw notFound.connector(id);
      return updated;
    });
  }

  async listConnectorConfigurations(params: {
    limit: number; cursor?: { code: string; version: number; id: string } | undefined;
    integrationDefinitionId?: string | undefined; environment?: string | undefined;
  }): Promise<ListPage<ConnectorConfigurationRow>> {
    const rows = await this.repository.listConnectors(params);
    const hasMore = rows.length > params.limit;
    const items = hasMore ? rows.slice(0, params.limit) : rows;
    const last = items[items.length - 1];
    return {
      items, hasMore,
      nextCursor: hasMore && last
        ? JSON.stringify({ code: last.configuration_code, version: last.configuration_version, id: last.id })
        : null
    };
  }

  // ═══════════════════ définitions de transformation ═════════════════════

  async createTransformationDefinition(input: {
    integrationDefinitionId: string; transformationCode: string; transformationVersion: string;
    sourceFormat: string; targetFormat: string; transformationRules: unknown;
  }, ctx: ServiceInputContext): Promise<TransformationDefinitionRow> {
    const definition = await this.repository.findIntegrationById(input.integrationDefinitionId);
    if (!definition) throw notFound.integration(input.integrationDefinitionId);

    let rules: TransformationRules;
    try {
      rules = validateTransformationRules(input.transformationRules);
    } catch (error) {
      if (error instanceof TransformationError) throw invalid.transformationRules(error.message);
      throw error;
    }

    const now = formatUtcMicros(nowUtcMicros());
    try {
      return await this.database.transaction(async (client) => {
        return this.repository.insertTransformationDefinition(client, {
          id: uuidV7(), integrationDefinitionId: input.integrationDefinitionId,
          transformationCode: input.transformationCode, transformationVersion: input.transformationVersion,
          sourceFormat: input.sourceFormat, targetFormat: input.targetFormat,
          transformationRules: rules as unknown as Record<string, unknown>,
          status: 'DRAFT', createdAt: now
        });
      });
    } catch (error) {
      const unique = IntegrationRepository.isUniqueViolation(error);
      if (unique?.constraint?.includes('uq_transformation_definition_code_version')) {
        throw conflict.duplicateConfigurationVersion(input.transformationCode, 0);
      }
      throw error;
    }
  }

  async getTransformationDefinition(id: string): Promise<TransformationDefinitionRow> {
    const row = await this.repository.findTransformationById(id);
    if (!row) throw notFound.transformation(id);
    return row;
  }

  async updateTransformationDefinition(id: string, patch: { status: string }, ctx: ServiceInputContext): Promise<TransformationDefinitionRow> {
    const existing = await this.repository.findTransformationById(id);
    if (!existing) throw notFound.transformation(id);
    if (existing.status === 'ARCHIVED') throw unprocessable.archived();
    if (!isDefinitionStatus(patch.status)) throw invalid.definitionStatus(patch.status);
    if (!canTransitionDefinition(existing.status as DefinitionStatus, patch.status as DefinitionStatus)) {
      throw d08Error(409, 'ILLEGAL_TRANSITION', `Transition de statut ${existing.status} → ${patch.status} interdite.`);
    }
    return this.database.transaction(async (client) => {
      const updated = await this.repository.updateTransformationStatus(client, id, patch.status);
      if (!updated) throw notFound.transformation(id);
      return updated;
    });
  }

  async listTransformationDefinitions(params: {
    limit: number; cursor?: { code: string; version: string; id: string } | undefined;
    integrationDefinitionId?: string | undefined;
  }): Promise<ListPage<TransformationDefinitionRow>> {
    const rows = await this.repository.listTransformations(params);
    const hasMore = rows.length > params.limit;
    const items = hasMore ? rows.slice(0, params.limit) : rows;
    const last = items[items.length - 1];
    return {
      items, hasMore,
      nextCursor: hasMore && last
        ? JSON.stringify({ code: last.transformation_code, version: last.transformation_version, id: last.id })
        : null
    };
  }

  // ═══════════════════════════ exécutions ════════════════════════════════

  async createExecution(input: {
    integrationDefinitionId: string; connectorConfigurationId: string;
    transformationDefinitionId?: string | null; executionReference: string;
    requestingService: string; correlationId: string;
  }, ctx: ServiceInputContext): Promise<IntegrationExecutionRow> {
    const definition = await this.repository.findIntegrationById(input.integrationDefinitionId);
    if (!definition) throw notFound.integration(input.integrationDefinitionId);
    if (!(EXECUTABLE_DEFINITION_STATUSES as readonly string[]).includes(definition.status)) {
      throw conflict.notExecutable(definition.status);
    }

    const connector = await this.repository.findConnectorById(input.connectorConfigurationId);
    if (!connector) throw notFound.connector(input.connectorConfigurationId);
    if (connector.integration_definition_id !== input.integrationDefinitionId) {
      throw conflict.transformationMismatch();
    }
    if (!(EXECUTABLE_DEFINITION_STATUSES as readonly string[]).includes(connector.status)) {
      throw conflict.notExecutable(connector.status);
    }

    // Versionnement strict : la transformation doit appartenir à la définition.
    let transformation: TransformationDefinitionRow | null = null;
    if (input.transformationDefinitionId) {
      transformation = await this.repository.findTransformationById(input.transformationDefinitionId);
      if (!transformation) throw notFound.transformation(input.transformationDefinitionId);
      if (transformation.integration_definition_id !== input.integrationDefinitionId) {
        throw conflict.transformationMismatch();
      }
      if (!(EXECUTABLE_DEFINITION_STATUSES as readonly string[]).includes(transformation.status)) {
        throw conflict.notExecutable(transformation.status);
      }
    }

    // Débit contrôlé : limite de concurrence par connecteur (paramètre Vault).
    const maxConcurrency = this.config.getInt('core.integration.max_concurrency_per_connector');
    const now = formatUtcMicros(nowUtcMicros());
    const executionId = uuidV7();

    // Une référence déjà utilisée est un CONFLIT D'IDENTITÉ, pas un problème de
    // débit : on le signale AVANT d'opposer une limite de concurrence, sinon
    // l'appelant ne peut pas distinguer « réessayez plus tard » de « changez de
    // référence ». La contrainte `uq_integration_execution_reference` reste le
    // juge final (course incluse).
    if (await this.repository.executionReferenceExists(input.executionReference)) {
      throw conflict.duplicateExecutionReference(input.executionReference);
    }

    return this.database.transaction(async (client) => {
      const active = await this.repository.countActiveByConnector(client, input.connectorConfigurationId);
      if (active >= maxConcurrency) throw conflict.concurrentLimit(maxConcurrency);

      // Snapshots FIGÉS : ce que l'exécution utilisera, exactement.
      const configurationSnapshot = this.snapshotOf(connector);
      const rulesSnapshot = transformation
        ? (transformation.transformation_rules as Record<string, unknown>)
        : null;

      const execution = await this.repository.insertExecution(client, {
        id: executionId, integrationDefinitionId: input.integrationDefinitionId,
        connectorConfigurationId: input.connectorConfigurationId,
        transformationDefinitionId: input.transformationDefinitionId ?? null,
        executionReference: input.executionReference, executionStatus: 'QUEUED',
        correlationId: input.correlationId, requestingService: input.requestingService,
        configurationSnapshot, transformationRulesSnapshot: rulesSnapshot, queuedAt: now
      });

      await this.emit(client, 'integration.execution.queued.v1', executionId, execution, ctx, null);
      return execution;
    }).catch((error: unknown) => {
      // Course entre deux requêtes portant la même référence : la base tranche.
      const unique = IntegrationRepository.isUniqueViolation(error);
      if (unique?.constraint?.includes('execution_reference')) {
        throw conflict.duplicateExecutionReference(input.executionReference);
      }
      throw error;
    });
  }

  async getExecution(id: string): Promise<IntegrationExecutionRow> {
    const row = await this.repository.findExecutionById(id);
    if (!row) throw notFound.execution(id);
    return row;
  }

  async listExecutions(params: {
    limit: number; cursor?: { queuedAt: string; id: string } | undefined;
    executionStatus?: string | undefined; requestingService?: string | undefined;
    correlationId?: string | undefined; integrationDefinitionId?: string | undefined;
  }): Promise<ListPage<IntegrationExecutionRow>> {
    if (params.executionStatus !== undefined && !isExecutionStatus(params.executionStatus)) {
      throw invalid.validation(`executionStatus invalide : ${params.executionStatus}.`);
    }
    const rows = await this.repository.listExecutions(params);
    const hasMore = rows.length > params.limit;
    const items = hasMore ? rows.slice(0, params.limit) : rows;
    const last = items[items.length - 1];
    return {
      items, hasMore,
      nextCursor: hasMore && last
        ? JSON.stringify({ queuedAt: last.queued_at.toISOString(), id: last.id })
        : null
    };
  }

  /** Annulation : uniquement avant démarrage (QUEUED ou RETRY_SCHEDULED). */
  async cancelExecution(id: string, reason: string, ctx: ServiceInputContext): Promise<IntegrationExecutionRow> {
    const existing = await this.repository.findExecutionById(id);
    if (!existing) throw notFound.execution(id);
    const from = existing.execution_status as ExecutionStatus;
    if (!canTransitionExecution(from, 'CANCELLED')) throw conflict.illegalTransition(from, 'CANCELLED');
    const now = formatUtcMicros(nowUtcMicros());
    return this.database.transaction(async (client) => {
      const updated = await this.repository.cancelBeforeStart(client, { executionId: id, completedAt: now });
      if (!updated) throw d08Error(409, 'ILLEGAL_TRANSITION', 'Exécution déjà démarrée : annulation impossible.');
      await this.emit(client, 'integration.execution.cancelled.v1', id, updated, ctx, reason);
      return updated;
    });
  }

  /**
   * Reprise manuelle d'une exécution en échec.
   *
   * On ne relance pas une exécution en cours. Les états éligibles sont FAILED
   * (DLQ) et RETRY_SCHEDULED (avancer l'échéance). La relance repasse par
   * QUEUED pour rester dans la machine B8.
   */
  async retryExecution(
    id: string,
    reason: string,
    ctx: ServiceInputContext,
    notBefore?: string | null
  ): Promise<IntegrationExecutionRow> {
    const existing = await this.repository.findExecutionById(id);
    if (!existing) throw notFound.execution(id);
    const from = existing.execution_status as ExecutionStatus;
    if (from !== 'FAILED' && from !== 'RETRY_SCHEDULED') {
      throw conflict.illegalTransition(from, 'QUEUED');
    }
    const now = formatUtcMicros(nowUtcMicros());
    // `notBefore` (ISO ou null) est la reprise demandée : à défaut, immédiate.
    // La valeur est persistée dans `next_retry_at` pour que le worker de reprise
    // ne réclame pas une exécution avant l'échéance (index claimable).
    const échéance = notBefore ?? null;
    return this.database.transaction(async (client) => {
      const result = await this.database.transactionQuery<IntegrationExecutionRow>(client,
        `UPDATE ${this.database.schema}.integration_execution
            -- Une reprise REMET l'exécution en file : le bail et l'échéance
            -- sont libérés. started_at n'est PAS remis à NULL — la première
            -- tentative a bien eu lieu, et la machine B8 n'autorise pas qu'une
            -- exécution repasse par un état « jamais démarrée ».
            SET execution_status = 'QUEUED',
                next_retry_at = $2,
                lease_owner = NULL,
                lease_expires_at = NULL,
                started_at = COALESCE(started_at, $3),
                completed_at = NULL
          WHERE id = $1 AND execution_status IN ('FAILED','RETRY_SCHEDULED')
          RETURNING *`, [id, échéance, now]);
      const updated = result.rows[0];
      if (!updated) {
        // Message distinct du refus « mauvais état » : ici la ligne EXISTAIT
        // mais a changé d'état entre la lecture et l'écriture (course), ou la
        // contrainte `ck_integration_execution_retry_scheduled` a refusé
        // l'échéance. On ne prétend pas connaître la cause exacte.
        throw d08Error(409, INT_ERROR_CODES.ILLEGAL_TRANSITION,
          'Reprise impossible : l’exécution a changé d’état pendant l’opération.');
      }
      // Événement de REPRISE, pas de mise en file : réémettre `queued.v1`
      // heurterait la clé d'idempotence Outbox de la création
      // (`<id>:QUEUED`) et ferait échouer la transaction. La clé du retry est
      // `<id>:RETRY_SCHEDULED`, donc unique par cycle de reprise.
      await this.emit(client, 'integration.execution.retry_scheduled.v1', id, updated, ctx, reason);
      return updated;
    });
  }

  /**
   * Traite UNE exécution : prise de bail, transformation, issue, retry ou DLQ.
   *
   * `records` est fourni par l'appelant (le worker d'exécution externe) : le
   * service ne va PAS chercher de données métier — il n'en est pas propriétaire.
   */
  async processExecution(input: {
    executionId: string; leaseOwner: string; records: readonly TransformationRecord[];
    leaseMs: number;
  }, ctx: ServiceInputContext): Promise<ExecutionOutcome | null> {
    const nowMs = nowUtcMicros();
    const now = formatUtcMicros(nowMs);
    const leaseExpires = formatUtcMicros(nowMs + BigInt(input.leaseMs) * 1000n);

    return this.database.transaction(async (client) => {
      const leased = await this.repository.acquireLease(client, {
        executionId: input.executionId, leaseOwner: input.leaseOwner,
        leaseExpiresAt: leaseExpires, startedAt: now
      });
      if (!leased) {
        // Bail perdu : un autre worker a gagné. Ce n'est PAS une erreur.
        return null;
      }
      await this.emit(client, 'integration.execution.started.v1', input.executionId, leased, ctx, null);
      return this.finishWithRecords(client, leased, input.records, ctx, now);
    });
  }

  /** Débauchage automatique : sélectionne et traite la prochaine exécution. */
  async claimAndProcess(input: {
    leaseOwner: string; records: readonly TransformationRecord[]; leaseMs: number;
  }, ctx: ServiceInputContext): Promise<ExecutionOutcome | null> {
    const nowMs = nowUtcMicros();
    const now = formatUtcMicros(nowMs);
    return this.database.transaction(async (client) => {
      const claimed = await this.repository.claimNextExecution(client, {
        leaseOwner: input.leaseOwner,
        leaseExpiresAt: formatUtcMicros(nowMs + BigInt(input.leaseMs) * 1000n),
        now
      });
      if (!claimed) return null;
      await this.emit(client, 'integration.execution.started.v1', claimed.id, claimed, ctx, null);
      return this.finishWithRecords(client, claimed, input.records, ctx, now);
    });
  }

  /**
   * Issue d'une exécution à partir des enregistrements traités.
   * Factorisé pour que le chemin manuel et le chemin débauché soient IDENTIQUES.
   */
  private async finishWithRecords(
    client: PoolClient,
    execution: IntegrationExecutionRow,
    records: readonly TransformationRecord[],
    ctx: ServiceInputContext,
    now: string
  ): Promise<ExecutionOutcome> {
    const maxRecords = this.config.getInt('core.integration.max_records_per_execution');
    const truncated = records.length > maxRecords;
    const bounded = truncated ? records.slice(0, maxRecords) : records;

    const errors: IntegrationErrorRow[] = [];
    let succeeded = 0;
    let failed = 0;

    const rules = execution.transformation_rules_snapshot as unknown as TransformationRules | null;
    let validatedRules: TransformationRules | null = null;
    if (rules) {
      try {
        validatedRules = validateTransformationRules(rules);
      } catch {
        validatedRules = null;
      }
    }

    for (const record of bounded) {
      if (!validatedRules) {
        failed += 1;
        const err = await this.recordError(client, execution.id, {
          code: 'TRANSFORMATION_RULES_INVALID', category: 'TRANSFORMATION',
          message: 'Règles de transformation illisibles dans le snapshot.', retryable: false
        }, ctx, now);
        errors.push(err);
        continue;
      }
      const outcome = applyTransformation(validatedRules, record);
      if (outcome.failedFields.length > 0) {
        failed += 1;
        const err = await this.recordError(client, execution.id, {
          code: 'TRANSFORMATION_FIELD_FAILED', category: 'TRANSFORMATION',
          message: `Champs non transformés : ${outcome.failedFields.join(', ')}.`, retryable: false
        }, ctx, now);
        errors.push(err);
      } else {
        succeeded += 1;
      }
    }

    const summary = buildResultSummary({
      totalRecords: bounded.length + (truncated ? records.length - bounded.length : 0),
      succeededRecords: succeeded,
      failedRecords: failed,
      errorCount: errors.length,
      truncated
    });

    const targetStatus = outcomeFromSummary(summary);

    if (targetStatus === 'FAILED') {
      // Échec total : décision de reprise ou DLQ.
      const policy = this.retryPolicy();
      const elapsedMs = this.elapsedMs(execution, now);
      const retryable = errors.every((e) => e.retryable);
      const decision = decideRetry({
        attemptCount: execution.attempt_count + 1, elapsedMs, retryable, policy
      });
      if (decision.kind === 'RETRY') {
        const nextRetry = formatUtcMicros(nowUtcMicros() + BigInt(Math.round(decision.nextDelayMs)) * 1000n);
        const updated = await this.repository.scheduleRetry(client, {
          executionId: execution.id, leaseOwner: execution.lease_owner ?? '',
          nextRetryAt: nextRetry, lastErrorCode: errors[0]?.error_code ?? 'EXECUTION_FAILED'
        });
        if (!updated) throw d08Error(500, 'STATE_INCONSISTENT', 'Bail perdu lors de la planification de reprise.');
        await this.emit(client, 'integration.execution.retry_scheduled.v1', execution.id, updated, ctx, null);
        return { execution: updated, summary, errors };
      }
      const updated = await this.repository.completeExecution(client, {
        executionId: execution.id, leaseOwner: execution.lease_owner ?? '',
        executionStatus: 'FAILED', resultSummary: summary as unknown as Record<string, unknown>, completedAt: now
      });
      if (!updated) throw d08Error(500, 'STATE_INCONSISTENT', 'Bail perdu lors de la clôture.');
      await this.emit(client, 'integration.execution.failed.v1', execution.id, updated, ctx, null);
      return { execution: updated, summary, errors };
    }

    const updated = await this.repository.completeExecution(client, {
      executionId: execution.id, leaseOwner: execution.lease_owner ?? '',
      executionStatus: targetStatus, resultSummary: summary as unknown as Record<string, unknown>, completedAt: now
    });
    if (!updated) throw d08Error(500, 'STATE_INCONSISTENT', 'Bail perdu lors de la clôture.');
    const eventType: Int01EventType = targetStatus === 'SUCCEEDED'
      ? 'integration.execution.succeeded.v1'
      : 'integration.execution.partially_succeeded.v1';
    await this.emit(client, eventType, execution.id, updated, ctx, null);
    return { execution: updated, summary, errors };
  }

  // ═══════════════════════════ erreurs ═══════════════════════════════════

  async getError(id: string): Promise<IntegrationErrorRow> {
    const row = await this.repository.findErrorById(id);
    if (!row) throw notFound.error(id);
    return row;
  }

  async listErrors(params: {
    executionId: string; limit: number; cursor?: { occurredAt: string; id: string } | undefined;
  }): Promise<ListPage<IntegrationErrorRow>> {
    const execution = await this.repository.findExecutionById(params.executionId);
    if (!execution) throw notFound.execution(params.executionId);
    const rows = await this.repository.listErrorsByExecution(params);
    const hasMore = rows.length > params.limit;
    const items = hasMore ? rows.slice(0, params.limit) : rows;
    const last = items[items.length - 1];
    return {
      items, hasMore,
      nextCursor: hasMore && last
        ? JSON.stringify({ occurredAt: last.occurred_at.toISOString(), id: last.id })
        : null
    };
  }

  private async recordError(
    client: PoolClient,
    executionId: string,
    input: { code: string; category: string; message: string; retryable: boolean },
    ctx: ServiceInputContext,
    occurredAt: string
  ): Promise<IntegrationErrorRow> {
    if (!isErrorCategory(input.category)) {
      throw d08Error(400, 'VALIDATION_FAILED', `Catégorie d'erreur inconnue : ${input.category}.`);
    }
    const category = input.category as ErrorCategory;
    // La nature de l'erreur borne le retryabilité : une erreur de validation
    // n'est jamais rejouable, quoi que déclare l'appelant.
    const retryable = input.retryable && isNaturallyRetryable(category);
    const error = await this.repository.insertError(client, {
      id: uuidV7(), integrationExecutionId: executionId, errorCode: input.code,
      errorCategory: category,
      // Message expurgé : jamais de secret dans une trace d'erreur.
      errorMessage: String(redact(input.message)).slice(0, 1000),
      retryable, occurredAt
    });
    await this.emit(client, 'integration.error.recorded.v1', error.id, error, ctx, null, {
      executionId, errorRow: error
    });
    return error;
  }

  // ═══════════════════════════ Outbox ════════════════════════════════════

  /**
   * Écrit l'événement Outbox dans la transaction courante.
   * Aucun événement hors catalogue : `EVENT_DEFINITIONS` en est la seule source.
   */
  private async emit(
    client: PoolClient,
    eventType: Int01EventType,
    subjectId: string,
    payloadSource: IntegrationExecutionRow | IntegrationErrorRow,
    ctx: ServiceInputContext,
    reason: string | null,
    extra?: { executionId: string; errorRow: IntegrationErrorRow }
  ): Promise<void> {
    const definition = EVENT_DEFINITIONS[eventType];
    const payload = this.payloadFor(eventType, payloadSource, extra);
    await this.outbox.append(client, {
      eventType: definition.eventType,
      eventVersion: definition.eventVersion,
      aggregateType: definition.aggregateType,
      aggregateId: extra?.executionId ?? subjectId,
      payload: payload as unknown as Record<string, unknown>,
      payloadReference: null,
      correlationId: this.uuidFromPayload(payload),
      causationId: null,
      idempotencyKey: outboxIdempotencyKey(eventType, subjectId),
      occurredAt: formatUtcMicros(nowUtcMicros()),
      schemaVersion: definition.schemaVersion,
      partitionKey: partitionKeyFor(eventType, extra?.executionId ?? subjectId),
      dataClassification: definition.dataClassification,
      producerInstance: ctx.producerInstance,
      traceparent: ctx.traceparent ?? '00-00000000000000000000000000000000-0000000000000000-00'
    });
  }

  private payloadFor(
    eventType: Int01EventType,
    source: IntegrationExecutionRow | IntegrationErrorRow,
    extra?: { executionId: string; errorRow: IntegrationErrorRow }
  ): IntegrationExecutionPayload | IntegrationErrorPayload {
    if (eventType === 'integration.error.recorded.v1') {
      const error = extra?.errorRow ?? (source as IntegrationErrorRow);
      return {
        integrationErrorId: error.id,
        integrationExecutionId: error.integration_execution_id,
        errorCode: error.error_code,
        errorCategory: error.error_category,
        retryable: error.retryable,
        occurredAt: error.occurred_at.toISOString()
      };
    }
    const execution = source as IntegrationExecutionRow;
    return {
      executionId: execution.id,
      integrationDefinitionId: execution.integration_definition_id,
      connectorConfigurationId: execution.connector_configuration_id,
      transformationDefinitionId: execution.transformation_definition_id,
      executionReference: execution.execution_reference,
      executionStatus: execution.execution_status,
      requestingService: execution.requesting_service,
      correlationId: execution.correlation_id,
      queuedAt: execution.queued_at.toISOString(),
      startedAt: execution.started_at ? execution.started_at.toISOString() : null,
      completedAt: execution.completed_at ? execution.completed_at.toISOString() : null
    };
  }

  /** L'Outbox exige un correlation_id UUID : la charge le porte déjà. */
  private uuidFromPayload(payload: IntegrationExecutionPayload | IntegrationErrorPayload): string {
    if ('correlationId' in payload && typeof payload.correlationId === 'string') return payload.correlationId;
    // Pour une erreur, on remonte à l'exécution : l'appelant a déjà vérifié
    // que `integrationExecutionId` existe. On utilise l'id d'erreur comme
    // corrélation de repli, ce qui préserve l'unicité sans inventer de valeur.
    return (payload as IntegrationErrorPayload).integrationErrorId;
  }

  // ═══════════════════════════ utilitaires ═══════════════════════════════

  /** Snapshot non secret d'une configuration — jamais les credentials. */
  private snapshotOf(connector: ConnectorConfigurationRow): Record<string, unknown> {
    return {
      configurationCode: connector.configuration_code,
      configurationVersion: connector.configuration_version,
      environment: connector.environment,
      endpointReference: connector.endpoint_reference,
      // La RÉFÉRENCE est conservée, jamais le secret lui-même. Le CHECK de la
      // base refuserait de toute façon une clé sensible ici.
      credentialsReference: connector.credentials_reference,
      configurationParameters: redact(connector.configuration_parameters)
    };
  }

  /** Politique de reprise — 100 % issue de Vault (catalogue 81). */
  private retryPolicy(): RetryPolicy {
    const jitterRaw = this.config.get('core.retry.jitter').toUpperCase();
    const jitter = jitterRaw === 'FULL' || jitterRaw === 'EQUAL' ? jitterRaw : 'NONE';
    return {
      maxAttempts: this.config.getInt('core.retry.max_attempts'),
      baseDelayMs: this.config.getDurationMs('core.retry.base_delay'),
      multiplier: Number(this.config.get('core.retry.multiplier')),
      maxDelayMs: this.config.getDurationMs('core.retry.max_delay'),
      maxElapsedMs: this.config.getDurationMs('core.retry.max_elapsed'),
      jitter
    };
  }

  private elapsedMs(execution: IntegrationExecutionRow, nowIso: string): number {
    const started = execution.started_at ?? execution.queued_at;
    const delta = new Date(nowIso).getTime() - started.getTime();
    return Number.isFinite(delta) && delta > 0 ? delta : 0;
  }
}
