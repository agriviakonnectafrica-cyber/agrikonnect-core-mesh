import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { AuthenticatedIdentity } from '@agrikonnect/core-common';
import { Response } from 'express';
import { RequireScopes } from '@agrikonnect/core-common';
import { ReferenceDomainService } from '../domain/reference-domain.service';
import { ReferenceDomainCreateDto, ReferenceDomainUpdateDto } from '../domain/reference.dtos';
import { ReferenceDomainResponse, ReferenceVersionResponse } from '../domain/reference.types';
import { ReferenceVersionService } from '../version/reference-version.service';
import { ReferenceVersionCreateDto } from '../domain/reference.dtos';
import { Page } from '../domain/reference.types';
import { CurrentIdentity, requireIdempotencyKey, requireUuidV7 } from './http.support';

function etag(value: { updatedAt?: string; id: string; publishedAt?: string | null }): string {
  return `W/"${value.updatedAt ?? value.publishedAt ?? value.id}"`;
}

@Controller('/api/v1')
export class ReferenceDomainController {
  constructor(
    private readonly domains: ReferenceDomainService,
    private readonly versions: ReferenceVersionService
  ) {}

  @Get('reference-domains')
  @RequireScopes('core_mdm_01.read')
  list(@Query() query: Record<string, string | undefined>): Promise<Page<ReferenceDomainResponse>> {
    return this.domains.list(query);
  }

  @Post('reference-domains')
  @RequireScopes('core_mdm_01.edit')
  @HttpCode(201)
  async create(
    @Body() dto: ReferenceDomainCreateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) response: Response
  ): Promise<ReferenceDomainResponse> {
    const result = await this.domains.create(dto, identity, requireIdempotencyKey(idempotencyKey));
    if (result.replayed) response.setHeader('Idempotency-Replayed', 'true');
    response.setHeader('ETag', etag(result.value));
    return result.value;
  }

  @Get('reference-domains/:id')
  @RequireScopes('core_mdm_01.read')
  async get(@Param('id') id: string, @Res({ passthrough: true }) response: Response): Promise<ReferenceDomainResponse> {
    const domain = await this.domains.get(requireUuidV7(id));
    response.setHeader('ETag', etag(domain));
    return domain;
  }

  @Patch('reference-domains/:id')
  @RequireScopes('core_mdm_01.edit')
  async update(
    @Param('id') id: string,
    @Body() dto: ReferenceDomainUpdateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) response: Response
  ): Promise<ReferenceDomainResponse> {
    const result = await this.domains.update(requireUuidV7(id), dto, identity, requireIdempotencyKey(idempotencyKey));
    if (result.replayed) response.setHeader('Idempotency-Replayed', 'true');
    response.setHeader('ETag', etag(result.value));
    return result.value;
  }

  @Get('reference-domains/:id/versions')
  @RequireScopes('core_mdm_01.read')
  listVersions(@Param('id') id: string, @Query() query: Record<string, string | undefined>): Promise<Page<ReferenceVersionResponse>> {
    return this.versions.list(requireUuidV7(id), query);
  }

  @Post('reference-domains/:id/versions')
  @RequireScopes('core_mdm_01.edit')
  @HttpCode(201)
  async createVersion(
    @Param('id') id: string,
    @Body() dto: ReferenceVersionCreateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) response: Response
  ): Promise<ReferenceVersionResponse> {
    const result = await this.versions.create(requireUuidV7(id), dto, identity, requireIdempotencyKey(idempotencyKey));
    if (result.replayed) response.setHeader('Idempotency-Replayed', 'true');
    return result.response;
  }
}
