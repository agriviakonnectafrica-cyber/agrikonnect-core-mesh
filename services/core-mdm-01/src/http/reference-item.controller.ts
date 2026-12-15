import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { AuthenticatedIdentity } from '@agrikonnect/core-common';
import { Response } from 'express';
import { RequireScopes } from '@agrikonnect/core-common';
import { ReferenceItemService } from '../item/reference-item.service';
import { ReferenceVersionService } from '../version/reference-version.service';
import { ReferenceItemCreateDto, ReferenceItemUpdateDto, ReferenceVersionTransitionDto } from '../domain/reference.dtos';
import { Page, ReferenceItemResponse, ReferenceVersionResponse } from '../domain/reference.types';
import { CurrentIdentity, decodeHeaderText, requireIdempotencyKey, requireUuidV7 } from './http.support';

@Controller('/api/v1')
export class ReferenceItemController {
  constructor(
    private readonly items: ReferenceItemService,
    private readonly versions: ReferenceVersionService
  ) {}

  @Get('reference-items/:id')
  @RequireScopes('core_mdm_01.read')
  get(@Param('id') id: string): Promise<ReferenceItemResponse> {
    return this.items.get(requireUuidV7(id));
  }

  @Patch('reference-items/:id')
  @RequireScopes('core_mdm_01.edit')
  async update(
    @Param('id') id: string,
    @Body() dto: ReferenceItemUpdateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) response: Response
  ): Promise<ReferenceItemResponse> {
    const result = await this.items.update(requireUuidV7(id), dto, identity, requireIdempotencyKey(idempotencyKey));
    if (result.replayed) response.setHeader('Idempotency-Replayed', 'true');
    return result.response;
  }

  @Get('reference-versions/:id')
  @RequireScopes('core_mdm_01.read')
  getVersion(@Param('id') id: string): Promise<ReferenceVersionResponse> {
    return this.versions.getWithCache(requireUuidV7(id));
  }

  @Get('reference-versions/:id/items')
  @RequireScopes('core_mdm_01.read')
  listItems(@Param('id') id: string, @Query() query: Record<string, string | undefined>): Promise<Page<ReferenceItemResponse>> {
    return this.items.list(requireUuidV7(id), query);
  }

  @Post('reference-versions/:id/items')
  @RequireScopes('core_mdm_01.edit')
  @HttpCode(201)
  async createItem(
    @Param('id') id: string,
    @Body() dto: ReferenceItemCreateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) response: Response
  ): Promise<ReferenceItemResponse> {
    const result = await this.items.create(requireUuidV7(id), dto, identity, requireIdempotencyKey(idempotencyKey));
    if (result.replayed) response.setHeader('Idempotency-Replayed', 'true');
    return result.response;
  }

  /**
   * Transition de version — `x-authorization-by-target` de l'OpenAPI : validation
   * exige `core_mdm_01.validate`, publication/dépréciation/retrait exigent
   * `core_mdm_01.publish`. Le garde OIDC évalue les scopes en ET (jamais en OU),
   * le contrôle par cible est donc appliqué par le service AVANT toute écriture :
   * un porteur du seul scope `validate` ne peut pas publier et inversement.
   * L'authentification, elle, reste exigée par le garde global.
   */
  @Post('reference-versions/:id/transition')
  @HttpCode(200)
  async transition(
    @Param('id') id: string,
    @Body() dto: ReferenceVersionTransitionDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Headers('x-overlap-override-reason') overlapOverrideReason: string | undefined,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Res({ passthrough: true }) response: Response
  ): Promise<ReferenceVersionResponse> {
    const result = await this.versions.transition(
      requireUuidV7(id),
      { ...dto, overlapOverrideReason: decodeHeaderText(overlapOverrideReason) ?? null },
      identity,
      requireIdempotencyKey(idempotencyKey)
    );
    if (result.replayed) response.setHeader('Idempotency-Replayed', 'true');
    return result.response;
  }

}
