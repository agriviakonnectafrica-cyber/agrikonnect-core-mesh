import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { Response } from 'express';
import { RequireScopes } from '@agrikonnect/core-common';
import { AuditService } from '../audit/audit.service';
import { AuditContextCreateDto, AuditRecordCreateDto } from '../audit/audit.dto';
import { AuditContextResponse, AuditRecordResponse } from '../audit/audit.types';
import { CurrentIdentity, requireIdempotencyKey, requireUuidV7 } from './http.decorators';
import { AuthenticatedIdentity } from '@agrikonnect/core-common';

@Controller('/api/v1')
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @Post('audit-records')
  @RequireScopes('core_obs_01.ingest')
  @HttpCode(201)
  async createAuditRecord(
    @Body() dto: AuditRecordCreateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) response: Response
  ): Promise<AuditRecordResponse> {
    const result = await this.audit.createRecord(dto, requireIdempotencyKey(idempotencyKey), identity.clientId);
    if (result.replayed) response.setHeader('Idempotency-Replayed', 'true');
    response.setHeader('ETag', `W/"${result.response.integrityHash ?? result.response.id}"`);
    return result.response;
  }

  @Get('audit-records')
  @RequireScopes('core_obs_01.read')
  listAuditRecords(@Query() query: Record<string, string | undefined>): Promise<{ items: AuditRecordResponse[]; page: { nextCursor: string | null; hasMore: boolean } }> {
    return this.audit.listRecords(query);
  }

  @Get('audit-records/:id')
  @RequireScopes('core_obs_01.read')
  async getAuditRecord(@Param('id') id: string, @Res({ passthrough: true }) response: Response): Promise<AuditRecordResponse> {
    const record = await this.audit.getRecord(requireUuidV7(id));
    response.setHeader('ETag', `W/"${record.integrityHash ?? record.id}"`);
    return record;
  }

  @Post('audit-records/:id/contexts')
  @RequireScopes('core_obs_01.ingest')
  @HttpCode(201)
  async createAuditContext(
    @Param('id') id: string,
    @Body() dto: AuditContextCreateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) response: Response
  ): Promise<AuditContextResponse> {
    const result = await this.audit.createContext(requireUuidV7(id), dto, requireIdempotencyKey(idempotencyKey), identity.clientId);
    if (result.replayed) response.setHeader('Idempotency-Replayed', 'true');
    return result.response;
  }

  @Get('audit-records/:id/contexts')
  @RequireScopes('core_obs_01.read')
  listAuditContexts(@Param('id') id: string, @Query() query: Record<string, string | undefined>): Promise<{ items: AuditContextResponse[]; page: { nextCursor: string | null; hasMore: boolean } }> {
    return this.audit.listContexts(requireUuidV7(id), query);
  }

  @Get('audit-contexts/:id')
  @RequireScopes('core_obs_01.read')
  getAuditContext(@Param('id') id: string): Promise<AuditContextResponse> {
    return this.audit.getContext(requireUuidV7(id));
  }
}