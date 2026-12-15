import { Body, Controller, Get, Headers, Inject, Param, Patch, Post, Query, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { AuthenticatedIdentity, OidcAuthGuard, RequireScopes } from '@agrikonnect/core-common';
import { CurrentIdentity, requireIdempotencyKey, requireUuidV7 } from './http.support';
import { withReplayState } from './replay-context';
import { CreateNamespaceDto, UpdateNamespaceDto } from './mapping.dtos';
import { NamespaceService } from '../namespace/namespace.service';
import { IdentifierNamespaceResponse } from '../domain/mapping.types';

/** API IdentifierNamespace — `core-mdm-02.openapi.yaml` §IdentifierNamespace. */
@Controller('api/v1/identifier-namespaces')
export class IdentifierNamespaceController {
  constructor(@Inject(NamespaceService) private readonly namespaces: NamespaceService) {}

  @Get()
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.read')
  list(
    @Query() query: Record<string, string | undefined>,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<{ items: IdentifierNamespaceResponse[]; page: { hasMore: boolean; nextCursor: string | null } }> {
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    return this.namespaces.list(query);
  }

  @Post()
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.edit')
  async create(
    @Body() body: CreateNamespaceDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<IdentifierNamespaceResponse> {
    const scoped = await withReplayState(() => this.namespaces.create({
      clientId: identity.clientId,
      idempotencyKey: requireIdempotencyKey(idempotencyKey),
      body: {
        namespaceCode: body.namespaceCode, namespaceName: body.namespaceName,
        systemOwner: body.systemOwner, identifierType: body.identifierType,
        ...(body.status ? { status: body.status } : {})
      },
      actor: identity.subject
    }));
    const result = scoped.result;
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('ETag', `W/"${result.id}-${result.createdAt}"`);
    response.setHeader('Idempotency-Replayed', String(scoped.replayed));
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
  ): Promise<IdentifierNamespaceResponse> {
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    return this.namespaces.get(requireUuidV7(id));
  }

  @Patch(':id')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_mdm_02.edit')
  async update(
    @Param('id') id: string,
    @Body() body: UpdateNamespaceDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<IdentifierNamespaceResponse> {
    const scoped = await withReplayState(() => this.namespaces.update({
      clientId: identity.clientId, idempotencyKey: requireIdempotencyKey(idempotencyKey),
      id: requireUuidV7(id), ifMatch: ifMatch ?? null,
      body: {
        ...(body.namespaceName !== undefined ? { namespaceName: body.namespaceName } : {}),
        ...(body.systemOwner !== undefined ? { systemOwner: body.systemOwner } : {}),
        ...(body.identifierType !== undefined ? { identifierType: body.identifierType } : {}),
        ...(body.status !== undefined ? { status: body.status } : {})
      },
      actor: identity.subject
    }));
    const result = scoped.result;
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('ETag', `W/"${result.id}-${result.createdAt}"`);
    response.setHeader('Idempotency-Replayed', String(scoped.replayed));
    return result;
  }
}
