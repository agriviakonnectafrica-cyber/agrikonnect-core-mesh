/**
 * Contrôleur REST de CORE-INT-01 — 19 opérations du contrat OpenAPI v1.0.
 *
 * Correspondance stricte avec `contracts/.../core-int-01.openapi.yaml` :
 *
 *   GET    /api/v1/connector-configurations              listConnectorConfiguration
 *   POST   /api/v1/connector-configurations              createConnectorConfiguration
 *   GET    /api/v1/connector-configurations/{id}         getConnectorConfiguration
 *   PATCH  /api/v1/connector-configurations/{id}         updateConnectorConfiguration
 *   GET    /api/v1/integration-definitions               listIntegrationDefinition
 *   POST   /api/v1/integration-definitions               createIntegrationDefinition
 *   GET    /api/v1/integration-definitions/{id}          getIntegrationDefinition
 *   PATCH  /api/v1/integration-definitions/{id}          updateIntegrationDefinition
 *   GET    /api/v1/integration-errors/{id}               getIntegrationError
 *   GET    /api/v1/integration-executions                listIntegrationExecution
 *   POST   /api/v1/integration-executions                createIntegrationExecution
 *   GET    /api/v1/integration-executions/{id}           getIntegrationExecution
 *   POST   /api/v1/integration-executions/{id}/cancellation  cancelIntegrationExecution
 *   GET    /api/v1/integration-executions/{id}/errors    listIntegrationError
 *   POST   /api/v1/integration-executions/{id}/retry     retryIntegrationExecution
 *   GET    /api/v1/transformation-definitions            listTransformationDefinition
 *   POST   /api/v1/transformation-definitions            createTransformationDefinition
 *   GET    /api/v1/transformation-definitions/{id}       getTransformationDefinition
 *   PATCH  /api/v1/transformation-definitions/{id}       updateTransformationDefinition
 *
 * SÉCURITÉ : le scope est déclaré par opération ; le jeton est validé par le
 * garde global du socle. `id` est contraint à un UUID pour éviter toute
 * injection de forme dans les requêtes SQL paramétrées.
 */
import {
  Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Req
} from '@nestjs/common';
import { RequireScopes, d08Error } from '@agrikonnect/core-common';
import { IntegrationService, ServiceInputContext } from '../domain/integration.service';
import { INT_ERROR_CODES } from '../domain/int-errors';
import { IntegrationAuditTrail } from '../audit/integration-audit-trail';
import {
  CancellationActionDto, ConnectorConfigurationCreateDto, ConnectorConfigurationUpdateDto,
  IntegrationDefinitionCreateDto, IntegrationDefinitionUpdateDto, IntegrationExecutionCreateDto,
  RetryActionDto, TransformationDefinitionCreateDto, TransformationDefinitionUpdateDto
} from './integration.dtos';
import {
  decodeListCursor, presentConnectorConfiguration, presentError, presentExecution,
  presentIntegrationDefinition, presentList, presentTransformationDefinition
} from './integration.presenter';

const UUID_PARAM = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface HttpRequestLike {
  correlationId?: string;
  traceparent?: string;
  headers?: Record<string, string | string[] | undefined>;
  user?: { clientId?: string };
}

@Controller('api/v1')
export class IntegrationController {
  constructor(
    private readonly service: IntegrationService,
    private readonly audit: IntegrationAuditTrail
  ) {}

  // ─────────────── contexte d'appel (corrélation + producteur) ───────────────

  private contextOf(request: HttpRequestLike): ServiceInputContext {
    const header = request.headers?.['traceparent'];
    const traceparent = Array.isArray(header) ? header[0] : header;
    return {
      traceparent: typeof traceparent === 'string' ? traceparent : null,
      producerInstance: `${process.env.CORE_SERVICE_NAME ?? 'CORE-INT-01'}-${process.pid}`
    };
  }

  private correlationOf(request: HttpRequestLike): string {
    return request.correlationId ?? (request.headers?.['x-correlation-id'] as string) ?? '00000000-0000-4000-8000-000000000000';
  }

  private actorOf(request: HttpRequestLike): string {
    return request.user?.clientId ?? 'anonymous';
  }

  private assertUuid(id: string, label: string): void {
    if (!UUID_PARAM.test(id)) {
      // 404 plutôt que 400 : un identifiant malformé ne désigne aucune
      // ressource, et l'on ne divulgue pas le format attendu.
      // L'erreur DOIT être un DomainError : un `Error` nu serait requalifié
      // en INTERNAL_ERROR (500) par le filtre D08.
      throw d08Error(404, INT_ERROR_CODES.INTEGRATION_DEFINITION_NOT_FOUND, `${label} introuvable.`);
    }
  }

  // ═══════════════════ définitions d'intégration (4) ═══════════════════

  @Get('integration-definitions')
  @RequireScopes('core_int_01.read')
  async listIntegrationDefinition(
    @Req() request: HttpRequestLike,
    @Query('cursor') cursor?: string,
    @Query('limit') limitRaw?: string,
    @Query('status') status?: string
  ): Promise<Record<string, unknown>> {
    const limit = this.limitOf(limitRaw);
    const decoded = decodeListCursor(cursor);
    const page = await this.service.listIntegrationDefinitions({
      limit,
      ...(decoded ? { cursor: { code: String(decoded.code), id: String(decoded.id) } } : {}),
      ...(status ? { status } : {})
    });
    return presentList(page.items.map(presentIntegrationDefinition), page.nextCursor, page.hasMore);
  }

  @Post('integration-definitions')
  @RequireScopes('core_int_01.write')
  async createIntegrationDefinition(
    @Body() dto: IntegrationDefinitionCreateDto,
    @Req() request: HttpRequestLike
  ): Promise<Record<string, unknown>> {
    const created = await this.service.createIntegrationDefinition(dto, this.contextOf(request));
    await this.audit.record({
      actionCode: 'INTEGRATION_DEFINITION_CREATED',
      resourceType: 'INTEGRATION_DEFINITION',
      resourceReference: created.id,
      correlationId: this.correlationOf(request),
      actorReference: this.actorOf(request),
      payload: { integrationCode: created.integration_code, direction: created.direction, status: created.status }
    });
    return presentIntegrationDefinition(created);
  }

  @Get('integration-definitions/:id')
  @RequireScopes('core_int_01.read')
  async getIntegrationDefinition(@Param('id') id: string): Promise<Record<string, unknown>> {
    this.assertUuid(id, 'Définition d’intégration');
    return presentIntegrationDefinition(await this.service.getIntegrationDefinition(id));
  }

  @Patch('integration-definitions/:id')
  @RequireScopes('core_int_01.write')
  async updateIntegrationDefinition(
    @Param('id') id: string,
    @Body() dto: IntegrationDefinitionUpdateDto,
    @Req() request: HttpRequestLike
  ): Promise<Record<string, unknown>> {
    this.assertUuid(id, 'Définition d’intégration');
    const updated = await this.service.updateIntegrationDefinition(id, dto, this.contextOf(request));
    await this.audit.record({
      actionCode: 'INTEGRATION_DEFINITION_UPDATED',
      resourceType: 'INTEGRATION_DEFINITION',
      resourceReference: updated.id,
      correlationId: this.correlationOf(request),
      actorReference: this.actorOf(request),
      payload: { status: updated.status, direction: updated.direction }
    });
    return presentIntegrationDefinition(updated);
  }

  // ═══════════════ configurations de connecteur (4) ════════════════════

  @Get('connector-configurations')
  @RequireScopes('core_int_01.read')
  async listConnectorConfiguration(
    @Query('cursor') cursor?: string,
    @Query('limit') limitRaw?: string,
    @Query('integrationDefinitionId') integrationDefinitionId?: string,
    @Query('environment') environment?: string
  ): Promise<Record<string, unknown>> {
    const limit = this.limitOf(limitRaw);
    const decoded = decodeListCursor(cursor);
    const page = await this.service.listConnectorConfigurations({
      limit,
      ...(decoded ? { cursor: { code: String(decoded.code), version: Number(decoded.version), id: String(decoded.id) } } : {}),
      ...(integrationDefinitionId ? { integrationDefinitionId } : {}),
      ...(environment ? { environment } : {})
    });
    return presentList(page.items.map(presentConnectorConfiguration), page.nextCursor, page.hasMore);
  }

  @Post('connector-configurations')
  @RequireScopes('core_int_01.write')
  async createConnectorConfiguration(
    @Body() dto: ConnectorConfigurationCreateDto,
    @Req() request: HttpRequestLike
  ): Promise<Record<string, unknown>> {
    const created = await this.service.createConnectorConfiguration({
      integrationDefinitionId: dto.integrationDefinitionId,
      configurationCode: dto.configurationCode,
      configurationVersion: dto.configurationVersion,
      environment: dto.environment,
      endpointReference: dto.endpointReference ?? null,
      credentialsReference: dto.credentialsReference ?? null,
      configurationParameters: dto.configurationParameters ?? {}
    }, this.contextOf(request));
    await this.audit.record({
      actionCode: 'CONNECTOR_CONFIGURATION_CREATED',
      resourceType: 'CONNECTOR_CONFIGURATION',
      resourceReference: created.id,
      correlationId: this.correlationOf(request),
      actorReference: this.actorOf(request),
      payload: {
        configurationCode: created.configuration_code,
        configurationVersion: created.configuration_version,
        environment: created.environment,
        // Aucune valeur de paramètre : seulement le fait qu'une référence existe.
        hasCredentialsReference: created.credentials_reference !== null
      }
    });
    return presentConnectorConfiguration(created);
  }

  @Get('connector-configurations/:id')
  @RequireScopes('core_int_01.read')
  async getConnectorConfiguration(@Param('id') id: string): Promise<Record<string, unknown>> {
    this.assertUuid(id, 'Configuration de connecteur');
    return presentConnectorConfiguration(await this.service.getConnectorConfiguration(id));
  }

  @Patch('connector-configurations/:id')
  @RequireScopes('core_int_01.write')
  async updateConnectorConfiguration(
    @Param('id') id: string,
    @Body() dto: ConnectorConfigurationUpdateDto,
    @Req() request: HttpRequestLike
  ): Promise<Record<string, unknown>> {
    this.assertUuid(id, 'Configuration de connecteur');
    const updated = await this.service.updateConnectorConfiguration(id, { status: dto.status }, this.contextOf(request));
    await this.audit.record({
      actionCode: 'CONNECTOR_CONFIGURATION_STATUS_CHANGED',
      resourceType: 'CONNECTOR_CONFIGURATION',
      resourceReference: updated.id,
      correlationId: this.correlationOf(request),
      actorReference: this.actorOf(request),
      payload: { status: updated.status }
    });
    return presentConnectorConfiguration(updated);
  }

  // ══════════════ définitions de transformation (4) ════════════════════

  @Get('transformation-definitions')
  @RequireScopes('core_int_01.read')
  async listTransformationDefinition(
    @Query('cursor') cursor?: string,
    @Query('limit') limitRaw?: string,
    @Query('integrationDefinitionId') integrationDefinitionId?: string
  ): Promise<Record<string, unknown>> {
    const limit = this.limitOf(limitRaw);
    const decoded = decodeListCursor(cursor);
    const page = await this.service.listTransformationDefinitions({
      limit,
      ...(decoded ? { cursor: { code: String(decoded.code), version: String(decoded.version), id: String(decoded.id) } } : {}),
      ...(integrationDefinitionId ? { integrationDefinitionId } : {})
    });
    return presentList(page.items.map(presentTransformationDefinition), page.nextCursor, page.hasMore);
  }

  @Post('transformation-definitions')
  @RequireScopes('core_int_01.write')
  async createTransformationDefinition(
    @Body() dto: TransformationDefinitionCreateDto,
    @Req() request: HttpRequestLike
  ): Promise<Record<string, unknown>> {
    const created = await this.service.createTransformationDefinition({
      integrationDefinitionId: dto.integrationDefinitionId,
      transformationCode: dto.transformationCode,
      transformationVersion: dto.transformationVersion,
      sourceFormat: dto.sourceFormat,
      targetFormat: dto.targetFormat,
      transformationRules: dto.transformationRules
    }, this.contextOf(request));
    await this.audit.record({
      actionCode: 'TRANSFORMATION_DEFINITION_CREATED',
      resourceType: 'TRANSFORMATION_DEFINITION',
      resourceReference: created.id,
      correlationId: this.correlationOf(request),
      actorReference: this.actorOf(request),
      payload: {
        transformationCode: created.transformation_code,
        transformationVersion: created.transformation_version,
        sourceFormat: created.source_format,
        targetFormat: created.target_format
      }
    });
    return presentTransformationDefinition(created);
  }

  @Get('transformation-definitions/:id')
  @RequireScopes('core_int_01.read')
  async getTransformationDefinition(@Param('id') id: string): Promise<Record<string, unknown>> {
    this.assertUuid(id, 'Définition de transformation');
    return presentTransformationDefinition(await this.service.getTransformationDefinition(id));
  }

  @Patch('transformation-definitions/:id')
  @RequireScopes('core_int_01.write')
  async updateTransformationDefinition(
    @Param('id') id: string,
    @Body() dto: TransformationDefinitionUpdateDto,
    @Req() request: HttpRequestLike
  ): Promise<Record<string, unknown>> {
    this.assertUuid(id, 'Définition de transformation');
    const updated = await this.service.updateTransformationDefinition(id, { status: dto.status }, this.contextOf(request));
    await this.audit.record({
      actionCode: 'TRANSFORMATION_DEFINITION_STATUS_CHANGED',
      resourceType: 'TRANSFORMATION_DEFINITION',
      resourceReference: updated.id,
      correlationId: this.correlationOf(request),
      actorReference: this.actorOf(request),
      payload: { status: updated.status }
    });
    return presentTransformationDefinition(updated);
  }

  // ═══════════════════════ exécutions (5) ═════════════════════════════

  @Get('integration-executions')
  @RequireScopes('core_int_01.read')
  async listIntegrationExecution(
    @Query('cursor') cursor?: string,
    @Query('limit') limitRaw?: string,
    @Query('executionStatus') executionStatus?: string,
    @Query('requestingService') requestingService?: string,
    @Query('correlationId') correlationId?: string,
    @Query('integrationDefinitionId') integrationDefinitionId?: string
  ): Promise<Record<string, unknown>> {
    const limit = this.limitOf(limitRaw);
    const decoded = decodeListCursor(cursor);
    const page = await this.service.listExecutions({
      limit,
      ...(decoded ? { cursor: { queuedAt: String(decoded.queuedAt), id: String(decoded.id) } } : {}),
      ...(executionStatus ? { executionStatus } : {}),
      ...(requestingService ? { requestingService } : {}),
      ...(correlationId ? { correlationId } : {}),
      ...(integrationDefinitionId ? { integrationDefinitionId } : {})
    });
    return presentList(page.items.map(presentExecution), page.nextCursor, page.hasMore);
  }

  @Post('integration-executions')
  @RequireScopes('core_int_01.operate')
  async createIntegrationExecution(
    @Body() dto: IntegrationExecutionCreateDto,
    @Req() request: HttpRequestLike
  ): Promise<Record<string, unknown>> {
    const created = await this.service.createExecution({
      integrationDefinitionId: dto.integrationDefinitionId,
      connectorConfigurationId: dto.connectorConfigurationId,
      transformationDefinitionId: dto.transformationDefinitionId ?? null,
      executionReference: dto.executionReference,
      requestingService: dto.requestingService,
      correlationId: dto.correlationId
    }, this.contextOf(request));
    await this.audit.record({
      actionCode: 'INTEGRATION_EXECUTION_QUEUED',
      resourceType: 'INTEGRATION_EXECUTION',
      resourceReference: created.id,
      correlationId: dto.correlationId,
      actorReference: this.actorOf(request),
      payload: {
        executionReference: created.execution_reference,
        requestingService: created.requesting_service,
        hasTransformation: created.transformation_definition_id !== null
      }
    });
    return presentExecution(created);
  }

  @Get('integration-executions/:id')
  @RequireScopes('core_int_01.read')
  async getIntegrationExecution(@Param('id') id: string): Promise<Record<string, unknown>> {
    this.assertUuid(id, 'Exécution');
    return presentExecution(await this.service.getExecution(id));
  }

  @Post('integration-executions/:id/cancellation')
  @HttpCode(200)
  @RequireScopes('core_int_01.operate')
  async cancelIntegrationExecution(
    @Param('id') id: string,
    @Body() dto: CancellationActionDto,
    @Req() request: HttpRequestLike
  ): Promise<Record<string, unknown>> {
    this.assertUuid(id, 'Exécution');
    const cancelled = await this.service.cancelExecution(id, dto.reason, this.contextOf(request));
    await this.audit.record({
      actionCode: 'INTEGRATION_EXECUTION_CANCELLED',
      resourceType: 'INTEGRATION_EXECUTION',
      resourceReference: cancelled.id,
      correlationId: this.correlationOf(request),
      actorReference: this.actorOf(request),
      payload: { executionStatus: cancelled.execution_status, reason: dto.reason }
    });
    return presentExecution(cancelled);
  }

  @Post('integration-executions/:id/retry')
  @HttpCode(202)
  @RequireScopes('core_int_01.operate')
  async retryIntegrationExecution(
    @Param('id') id: string,
    @Body() dto: RetryActionDto,
    @Req() request: HttpRequestLike
  ): Promise<Record<string, unknown>> {
    this.assertUuid(id, 'Exécution');
    const retried = await this.service.retryExecution(id, dto.reason, this.contextOf(request), dto.notBefore ?? null);
    await this.audit.record({
      actionCode: 'INTEGRATION_EXECUTION_RETRIED',
      resourceType: 'INTEGRATION_EXECUTION',
      resourceReference: retried.id,
      correlationId: this.correlationOf(request),
      actorReference: this.actorOf(request),
      payload: { executionStatus: retried.execution_status, reason: dto.reason }
    });
    return presentExecution(retried);
  }

  @Get('integration-executions/:id/errors')
  @RequireScopes('core_int_01.read')
  async listIntegrationError(
    @Param('id') id: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limitRaw?: string
  ): Promise<Record<string, unknown>> {
    this.assertUuid(id, 'Exécution');
    const limit = this.limitOf(limitRaw);
    const decoded = decodeListCursor(cursor);
    const page = await this.service.listErrors({
      executionId: id,
      limit,
      ...(decoded ? { cursor: { occurredAt: String(decoded.occurredAt), id: String(decoded.id) } } : {})
    });
    return presentList(page.items.map(presentError), page.nextCursor, page.hasMore);
  }

  // ═══════════════════════ erreurs (1) ════════════════════════════════

  @Get('integration-errors/:id')
  @RequireScopes('core_int_01.read')
  async getIntegrationError(@Param('id') id: string): Promise<Record<string, unknown>> {
    this.assertUuid(id, 'Erreur d’intégration');
    return presentError(await this.service.getError(id));
  }

  // ────────────────────────────── utilitaire ───────────────────────────────

  private limitOf(raw: string | undefined): number {
    const parsed = raw === undefined ? Number.NaN : Number.parseInt(raw, 10);
    const limit = Number.isFinite(parsed) ? parsed : 20;
    return Math.min(Math.max(limit, 1), 100);
  }
}
