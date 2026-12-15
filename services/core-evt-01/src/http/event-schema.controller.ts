import {
  Body, Controller, Get, HttpCode, Headers, Inject, Param, Post, Res, UseGuards
} from '@nestjs/common';
import { Response } from 'express';
import { AuthenticatedIdentity, OidcAuthGuard, RequireScopes, d08Error } from '@agrikonnect/core-common';
import { EventSchemaVersionResponse } from '../domain/event.types';
import { SchemaVersionService } from '../registry/schema-version.service';
import { CurrentIdentity, requireIdempotencyKey, requireUuidV7 } from './http.support';
import { withReplayState } from './replay-context';
import { LifecycleActionDto, TransitionActionDto } from './registry.dtos';

/**
 * API EventSchemaVersion — `core-evt-01.openapi.yaml` §EventSchemaVersion.
 *
 *   GET  /api/v1/event-schema-versions/{id}
 *   POST /api/v1/event-schema-versions/{id}/publication   (contrat : VALIDATED → PUBLISHED)
 *
 * EXTENSION DÉCLARÉE (hors OpenAPI PROPOSED) :
 *   POST /api/v1/event-schema-versions/{id}/transition    (VALIDATED, DEPRECATED, RETIRED)
 *
 * Le contrat PROPOSED n'expose que la publication : sans cette extension, les
 * transitions D05–D08 (validation, dépréciation, retrait) resteraient
 * inatteignables et la SoD D06/D07 non exerçable. L'extension est additive,
 * documentée au rapport et n'altère aucune opération contractuelle.
 */
@Controller('api/v1/event-schema-versions')
export class EventSchemaVersionController {
  constructor(@Inject(SchemaVersionService) private readonly versions: SchemaVersionService) {}

  @Get(':id')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.read')
  async get(
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<EventSchemaVersionResponse> {
    const result = await this.versions.get(requireUuidV7(id));
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('ETag', `W/"${result.id}-${result.versionStatus}"`);
    return result;
  }

  @Post(':id/publication')
  @HttpCode(200)
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.publish')
  async publish(
    @Param('id') id: string,
    @Body() body: LifecycleActionDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<EventSchemaVersionResponse> {
    const scoped = await withReplayState(() => this.versions.transition({
      clientId: identity.clientId,
      idempotencyKey: requireIdempotencyKey(idempotencyKey),
      id: requireUuidV7(id),
      target: 'PUBLISHED',
      reason: body.reason ?? null,
      expectedCurrentStatus: body.expectedCurrentStatus ?? null,
      actor: identity.subject
    }));
    const result = scoped.result;
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('ETag', `W/"${result.id}-${result.versionStatus}"`);
    response.setHeader('Idempotency-Replayed', String(scoped.replayed));
    return result;
  }

  @Post(':id/transition')
  @HttpCode(200)
  @UseGuards(OidcAuthGuard)
  async transition(
    @Param('id') id: string,
    @Body() body: TransitionActionDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<EventSchemaVersionResponse> {
    // Habilitations par cible (RequireScopes est un ET strict) : la validation
    // exige `validate`, la dépréciation et le retrait exigent `publish`.
    const required = body.target === 'VALIDATED' ? 'core_evt_01.validate' : 'core_evt_01.publish';
    if (!identity.scopes.includes(required)) {
      throw d08Error(403, 'FORBIDDEN', `Habilitation insuffisante : scope ${required} requis.`);
    }
    const scoped = await withReplayState(() => this.versions.transition({
      clientId: identity.clientId,
      idempotencyKey: requireIdempotencyKey(idempotencyKey),
      id: requireUuidV7(id),
      target: body.target,
      reason: body.reason ?? null,
      expectedCurrentStatus: body.expectedCurrentStatus ?? null,
      actor: identity.subject
    }));
    const result = scoped.result;
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('ETag', `W/"${result.id}-${result.versionStatus}"`);
    response.setHeader('Idempotency-Replayed', String(scoped.replayed));
    return result;
  }
}
