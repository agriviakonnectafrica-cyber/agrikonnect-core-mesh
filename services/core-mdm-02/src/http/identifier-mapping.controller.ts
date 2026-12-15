import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import {
  AuthenticatedIdentity, OidcAuthGuard, Public, RequireScopes, decodeCursor, d08Error, encodeCursor, normalizeLimit
} from '@agrikonnect/core-common';
import { CurrentIdentity, requireIdempotencyKey, requireUuidV7 } from './http.support';
import { withReplayState } from './replay-context';
import { CreateMappingDto, ResolutionDto, UpdateMappingDto, ValidationDecisionDto } from './mapping.dtos';
import { MappingService } from '../mapping/mapping.service';
import { ResolutionService } from '../mapping/resolution.service';
import { HistoryService } from '../mapping/history.service';
import { MappingPolicy } from '../domain/mapping-policy';
import { MappingRepository } from '../mapping/mapping.repository';
import { IdentifierMappingResponse, IdentifierMappingValidationResponse, MappingStatus, toMappingResponse } from '../domain/mapping.types';

/**
 * API IdentifierMapping — conforme `core-mdm-02.openapi.yaml` §IdentifierMapping.
 *
 * Scopes OAuth2 (contrat) : `core_mdm_02.read` | `edit` | `validate` | `resolve`.
 * Chaque route est gardée par le scope EXACT du contrat ; l'authentification est
 * refusée sans jeton (401) et l'habilitation insuffisante refusée (403).
 */
@Controller('api/v1/identifier-mappings')
export class IdentifierMappingController {
  constructor(
    @Inject(MappingService) private readonly mappings: MappingService,
    @Inject(ResolutionService) private readonly resolution: ResolutionService,
    @Inject(HistoryService) private readonly history: HistoryService,
    @Inject(MappingPolicy) private readonly policy: MappingPolicy,
    @Inject(MappingRepository) private readonly repository: MappingRepository
  ) {}

  private setCommonHeaders(
    response: Response, correlationId: string | undefined, etag?: string | null, replayed = false
  ): void {
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    if (etag) response.setHeader('ETag', etag);
    // En-tête contractuel (`Idempotency-Replayed: true|false`).
    response.setHeader('Idempotency-Replayed', String(replayed));
  }

  @Get()
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.read')
  async list(
    @Query() query: Record<string, string | undefined>,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<{ items: IdentifierMappingResponse[]; page: { hasMore: boolean; nextCursor: string | null } }> {
    const { defaultLimit, maxLimit } = this.policy.paginationDefaults;
    const limit = normalizeLimit(query.limit, defaultLimit, maxLimit);
    let cursor: { updatedAt: string; id: string } | undefined;
    if (query.cursor) {
      const decoded = decodeCursor<{ updatedAt?: unknown; id?: unknown }>(query.cursor);
      if (typeof decoded.updatedAt !== 'string' || typeof decoded.id !== 'string') {
        throw d08Error(400, 'VALIDATION_FAILED', 'Curseur de pagination invalide.');
      }
      cursor = { updatedAt: decoded.updatedAt, id: decoded.id };
    }
    const result = await this.repository.listMappings({
      limit, cursor,
      mappingStatus: query.mappingStatus,
      sourceNamespaceId: query.sourceNamespaceId ? requireUuidV7(query.sourceNamespaceId, 'sourceNamespaceId') : undefined,
      targetNamespaceId: query.targetNamespaceId ? requireUuidV7(query.targetNamespaceId, 'targetNamespaceId') : undefined
    });
    const last = result.rows.at(-1);
    this.setCommonHeaders(response, correlationId);
    return {
      items: result.rows.map(toMappingResponse),
      page: { hasMore: result.hasMore, nextCursor: result.hasMore && last ? encodeCursor({ updatedAt: last.updated_at, id: last.id }) : null }
    };
  }

  @Post()
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.edit')
  async create(
    @Body() body: CreateMappingDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<IdentifierMappingResponse> {
    const scoped = await withReplayState(() => this.mappings.create({
      clientId: identity.clientId,
      idempotencyKey: requireIdempotencyKey(idempotencyKey),
      body: {
        sourceNamespaceId: requireUuidV7(body.sourceNamespaceId, 'sourceNamespaceId'),
        targetNamespaceId: requireUuidV7(body.targetNamespaceId, 'targetNamespaceId'),
        sourceIdentifier: body.sourceIdentifier,
        targetIdentifier: body.targetIdentifier,
        mappingMethod: body.mappingMethod,
        confidenceScore: body.confidenceScore ?? null
      },
      actor: identity.subject
    }));
    const result = scoped.result;
    this.setCommonHeaders(response, correlationId, await this.mappings.etagForId(result.id), scoped.replayed);
    response.status(201);
    return result;
  }

  @Get(':id')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.read')
  async get(
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<IdentifierMappingResponse> {
    const result = await this.mappings.get(requireUuidV7(id));
    this.setCommonHeaders(response, correlationId, await this.mappings.etagForId(result.id));
    return result;
  }

  @Patch(':id')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.edit')
  async update(
    @Param('id') id: string,
    @Body() body: UpdateMappingDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<IdentifierMappingResponse> {
    const key = requireIdempotencyKey(idempotencyKey);
    const mappingId = requireUuidV7(id);
    // Extension de cycle de vie explicite : `lifecycleTransition` déclenche la
    // machine d'états dédiée (SUSPENDED / REVOKED / MERGED), jamais un PATCH direct.
    if (body.lifecycleTransition !== undefined && body.lifecycleTransition !== null) {
      const target = body.lifecycleTransition;
      if (!['SUSPENDED', 'REVOKED', 'MERGED'].includes(target)) {
        throw d08Error(422, 'INVALID_MAPPING_STATE', 'Transition de cycle de vie inconnue.');
      }
      if (body.mappingMethod !== undefined || body.confidenceScore !== undefined) {
        throw d08Error(422, 'VALIDATION_FAILED', 'Une transition de cycle de vie ne se combine pas à une modification de champs.');
      }
      const scoped = await withReplayState(() => this.mappings.transition({
        clientId: identity.clientId, idempotencyKey: key, id: mappingId,
        target: target as MappingStatus, justification: body.justification ?? null,
        ifMatch: ifMatch ?? null, actor: identity.subject
      }));
      const result = scoped.result;
      this.setCommonHeaders(response, correlationId, await this.mappings.etagForId(result.id), scoped.replayed);
      return result;
    }
    const scoped = await withReplayState(() => this.mappings.update({
      clientId: identity.clientId, idempotencyKey: key, id: mappingId, ifMatch: ifMatch ?? null,
      body: {
        ...(body.mappingStatus !== undefined ? { mappingStatus: body.mappingStatus } : {}),
        ...(body.mappingMethod !== undefined ? { mappingMethod: body.mappingMethod } : {}),
        ...(body.confidenceScore !== undefined ? { confidenceScore: body.confidenceScore } : {})
      },
      actor: identity.subject
    }));
    const result = scoped.result;
    this.setCommonHeaders(response, correlationId, await this.mappings.etagForId(result.id), scoped.replayed);
    return result;
  }

  @Get(':id/history')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.read')
  async listHistory(
    @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ) {
    const result = await this.history.listForMapping(requireUuidV7(id), query);
    this.setCommonHeaders(response, correlationId);
    return result;
  }

  @Get(':id/validations')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.read')
  async listValidations(
    @Param('id') id: string,
    @Query() query: Record<string, string | undefined>,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ) {
    const result = await this.history.listValidations(requireUuidV7(id), query);
    this.setCommonHeaders(response, correlationId);
    return result;
  }

  @Post(':id/validations')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.validate')
  async submitValidation(
    @Param('id') id: string,
    @Body() body: ValidationDecisionDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<IdentifierMappingValidationResponse> {
    const scoped = await withReplayState(() => this.mappings.submitValidation({
      clientId: identity.clientId, idempotencyKey: requireIdempotencyKey(idempotencyKey),
      mappingId: requireUuidV7(id),
      body: {
        validationType: body.validationType,
        validationResult: body.validationResult ?? null,
        ...(body.decision ? { decision: body.decision } : {}),
        justification: body.justification ?? null
      },
      actor: identity.subject
    }));
    const result = scoped.result;
    this.setCommonHeaders(response, correlationId, null, scoped.replayed);
    response.status(201);
    return result;
  }

  @Post(':id/resolution')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.resolve')
  @HttpCode(200)
  async resolve(
    @Param('id') id: string,
    @Body() body: ResolutionDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<IdentifierMappingResponse> {
    const scoped = await withReplayState(() => this.mappings.resolve({
      clientId: identity.clientId, idempotencyKey: requireIdempotencyKey(idempotencyKey),
      mappingId: requireUuidV7(id),
      body: {
        resolution: body.resolution,
        targetIdentifier: body.targetIdentifier ?? null,
        justification: body.justification,
        evidenceReference: body.evidenceReference ?? null
      },
      actor: identity.subject
    }));
    const result = scoped.result;
    this.setCommonHeaders(response, correlationId, await this.mappings.etagForId(result.id), scoped.replayed);
    return result;
  }
}

/**
 * Résolution directe/inverse — capacité du périmètre Lot 3 (localTempId ↔
 * canonique). Le contrat OpenAPI figé ne définit pas de chemin de résolution
 * (le POST `{id}/resolution` tranche un conflit) : les deux routes ci-dessous
 * sont donc une EXTENSION documentée du service, gardées par le même scope
 * `core_mdm_02.read`, sans effet de bord.
 */
@Controller('api/v1/identifier-mappings')
export class IdentifierResolutionController {
  constructor(@Inject(ResolutionService) private readonly resolution: ResolutionService) {}

  @Get('resolve/direct')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.read')
  async direct(
    @Query('namespaceId') namespaceId: string | undefined,
    @Query('identifier') identifier: string | undefined
  ): Promise<{ namespaceId: string; identifier: string; direction: 'DIRECT'; matches: IdentifierMappingResponse[] }> {
    if (!namespaceId || !identifier) throw d08Error(400, 'VALIDATION_FAILED', 'namespaceId et identifier sont obligatoires.');
    const id = requireUuidV7(namespaceId, 'namespaceId');
    return { namespaceId: id, identifier, direction: 'DIRECT', matches: await this.resolution.resolveDirect({ sourceNamespaceId: id, identifier }) };
  }

  @Get('resolve/inverse')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.read')
  async inverse(
    @Query('namespaceId') namespaceId: string | undefined,
    @Query('identifier') identifier: string | undefined
  ): Promise<{ namespaceId: string; identifier: string; direction: 'INVERSE'; matches: IdentifierMappingResponse[] }> {
    if (!namespaceId || !identifier) throw d08Error(400, 'VALIDATION_FAILED', 'namespaceId et identifier sont obligatoires.');
    const id = requireUuidV7(namespaceId, 'namespaceId');
    return { namespaceId: id, identifier, direction: 'INVERSE', matches: await this.resolution.resolveInverse({ targetNamespaceId: id, identifier }) };
  }
}

export { Public };
