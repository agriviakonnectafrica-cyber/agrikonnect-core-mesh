import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import { AuthenticatedIdentity, RequireScopes } from '@agrikonnect/core-common';
import { AuditIntegrityService } from '../integrity/integrity.service';
import { AuditIntegrityCheckCreateDto } from '../audit/audit.dto';
import { AuditIntegrityCheckResponse } from '../audit/audit.types';
import { CurrentIdentity, requireIdempotencyKey, requireUuidV7 } from './http.decorators';

@Controller('/api/v1/audit-integrity-checks')
export class AuditIntegrityController {
  constructor(private readonly integrity: AuditIntegrityService) {}

  @Post()
  @RequireScopes('core_obs_01.integrity')
  @HttpCode(201)
  async createCheck(
    @Body() dto: AuditIntegrityCheckCreateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) response: Response
  ): Promise<AuditIntegrityCheckResponse> {
    const key = requireIdempotencyKey(idempotencyKey);
    const result = await this.integrity.createCheck(dto, `core-obs-01-integrity-checker:${identity.clientId}`, { key, clientId: identity.clientId });
    if (result.replayed) response.setHeader('Idempotency-Replayed', 'true');
    return result.response;
  }

  @Get()
  @RequireScopes('core_obs_01.read')
  listChecks(@Query() query: Record<string, string | undefined>): Promise<{ items: AuditIntegrityCheckResponse[]; page: { nextCursor: string | null; hasMore: boolean } }> {
    return this.integrity.listChecks(query);
  }

  @Get(':id')
  @RequireScopes('core_obs_01.read')
  getCheck(@Param('id') id: string): Promise<AuditIntegrityCheckResponse> {
    return this.integrity.getCheck(requireUuidV7(id));
  }
}