import {
  Body, Controller, Get, Headers, Inject, Param, Patch, Post, Query, Res, UseGuards
} from '@nestjs/common';
import { Response } from 'express';
import { AuthenticatedIdentity, OidcAuthGuard, RequireScopes } from '@agrikonnect/core-common';
import {
  EventConsumerRegistrationResponse, EventDefinitionResponse, EventProducerRegistrationResponse,
  EventSchemaVersionResponse
} from '../domain/event.types';
import { DefinitionService } from '../registry/definition.service';
import { SchemaVersionService } from '../registry/schema-version.service';
import { RegistrationService } from '../registry/registration.service';
import { CurrentIdentity, requireIdempotencyKey, requireUuidV7 } from './http.support';
import { withReplayState } from './replay-context';
import {
  CreateDefinitionDto, CreateSchemaVersionDto, RegisterConsumerDto, RegisterProducerDto, UpdateDefinitionDto
} from './registry.dtos';

const etag = (id: string, updatedAt: string): string => `W/"${id}-${updatedAt}"`;

/**
 * API EventDefinition — `core-evt-01.openapi.yaml` §EventDefinition.
 *
 * 5 opérations du contrat + 2 sous-ressources (versions, inscriptions).
 * Toute écriture exige `Idempotency-Key` et renvoie `Idempotency-Replayed`.
 */
@Controller('api/v1/event-definitions')
export class EventDefinitionController {
  constructor(
    @Inject(DefinitionService) private readonly definitions: DefinitionService,
    @Inject(SchemaVersionService) private readonly versions: SchemaVersionService,
    @Inject(RegistrationService) private readonly registrations: RegistrationService
  ) {}

  @Get()
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.read')
  list(
    @Query() query: Record<string, string | undefined>,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<{ items: EventDefinitionResponse[]; page: { hasMore: boolean; nextCursor: string | null } }> {
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    return this.definitions.list(query);
  }

  @Post()
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.write')
  async create(
    @Body() body: CreateDefinitionDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<EventDefinitionResponse> {
    const scoped = await withReplayState(() => this.definitions.create({
      clientId: identity.clientId,
      idempotencyKey: requireIdempotencyKey(idempotencyKey),
      body: {
        eventCode: body.eventCode,
        eventName: body.eventName,
        owningService: body.owningService,
        ...(body.description !== undefined ? { description: body.description } : {})
      },
      actor: identity.subject
    }));
    const result = scoped.result;
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('ETag', etag(result.id, result.updatedAt));
    response.setHeader('Idempotency-Replayed', String(scoped.replayed));
    response.status(201);
    return result;
  }

  @Get(':id')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.read')
  async get(
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<EventDefinitionResponse> {
    const result = await this.definitions.get(requireUuidV7(id));
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('ETag', etag(result.id, result.updatedAt));
    return result;
  }

  @Patch(':id')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.write')
  async update(
    @Param('id') id: string,
    @Body() body: UpdateDefinitionDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<EventDefinitionResponse> {
    const scoped = await withReplayState(() => this.definitions.update({
      clientId: identity.clientId,
      idempotencyKey: requireIdempotencyKey(idempotencyKey),
      id: requireUuidV7(id),
      actor: identity.subject,
      body: {
        ...(body.eventName !== undefined ? { eventName: body.eventName } : {}),
        ...(body.description !== undefined ? { description: body.description } : {})
      }
    }));
    const result = scoped.result;
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('ETag', etag(result.id, result.updatedAt));
    response.setHeader('Idempotency-Replayed', String(scoped.replayed));
    return result;
  }

  // ------------------------------------------------- sous-ressource : versions

  @Get(':id/schema-versions')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.read')
  listVersions(
    @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<{ items: EventSchemaVersionResponse[]; page: { hasMore: boolean; nextCursor: string | null } }> {
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    // Le contrat nomme le filtre `versionStatus` ; le service accepte aussi `status`.
    const normalized = { ...query, ...(query['versionStatus'] && !query['status'] ? { status: query['versionStatus'] } : {}) };
    return this.versions.list(requireUuidV7(id), normalized);
  }

  @Post(':id/schema-versions')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.write')
  async createVersion(
    @Param('id') id: string,
    @Body() body: CreateSchemaVersionDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<EventSchemaVersionResponse> {
    const scoped = await withReplayState(() => this.versions.create({
      clientId: identity.clientId,
      idempotencyKey: requireIdempotencyKey(idempotencyKey),
      definitionId: requireUuidV7(id),
      actor: identity.subject,
      body: {
        version: body.version,
        schemaFormat: body.schemaFormat,
        schemaDefinition: body.schemaDefinition,
        ...(body.compatibilityMode !== undefined ? { compatibilityMode: body.compatibilityMode } : {})
      }
    }));
    const result = scoped.result;
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('ETag', `W/"${result.id}-${result.version}"`);
    response.setHeader('Idempotency-Replayed', String(scoped.replayed));
    response.status(201);
    return result;
  }

  // --------------------------------------------- sous-ressource : producteurs

  @Get(':id/producer-registrations')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.read')
  listProducers(
    @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<{ items: EventProducerRegistrationResponse[]; page: { hasMore: boolean; nextCursor: string | null } }> {
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    return this.registrations.listProducers(requireUuidV7(id), query);
  }

  @Post(':id/producer-registrations')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.write')
  async registerProducer(
    @Param('id') id: string,
    @Body() body: RegisterProducerDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<EventProducerRegistrationResponse> {
    const scoped = await withReplayState(() => this.registrations.registerProducer({
      clientId: identity.clientId,
      idempotencyKey: requireIdempotencyKey(idempotencyKey),
      definitionId: requireUuidV7(id),
      actor: identity.subject,
      service: body.producerService
    }));
    const result = scoped.result;
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('Idempotency-Replayed', String(scoped.replayed));
    response.status(201);
    return result;
  }

  // ---------------------------------------------- sous-ressource : consommateurs

  @Get(':id/consumer-registrations')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.read')
  listConsumers(
    @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<{ items: EventConsumerRegistrationResponse[]; page: { hasMore: boolean; nextCursor: string | null } }> {
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    return this.registrations.listConsumers(requireUuidV7(id), query);
  }

  @Post(':id/consumer-registrations')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.write')
  async registerConsumer(
    @Param('id') id: string,
    @Body() body: RegisterConsumerDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<EventConsumerRegistrationResponse> {
    const scoped = await withReplayState(() => this.registrations.registerConsumer({
      clientId: identity.clientId,
      idempotencyKey: requireIdempotencyKey(idempotencyKey),
      definitionId: requireUuidV7(id),
      actor: identity.subject,
      service: body.consumerService,
      subscriptionMode: body.subscriptionMode
    }));
    const result = scoped.result;
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('Idempotency-Replayed', String(scoped.replayed));
    response.status(201);
    return result;
  }
}
