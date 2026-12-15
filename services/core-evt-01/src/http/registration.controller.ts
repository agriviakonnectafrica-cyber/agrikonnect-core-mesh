import {
  Body, Controller, Get, HttpCode, Headers, Inject, Param, Post, Res, UseGuards
} from '@nestjs/common';
import { Response } from 'express';
import { AuthenticatedIdentity, OidcAuthGuard, RequireScopes } from '@agrikonnect/core-common';
import {
  EventConsumerRegistrationResponse, EventProducerRegistrationResponse
} from '../domain/event.types';
import { RegistrationService } from '../registry/registration.service';
import { CurrentIdentity, requireIdempotencyKey, requireUuidV7 } from './http.support';
import { withReplayState } from './replay-context';
import { RevocationActionDto } from './registry.dtos';

/**
 * API des inscriptions — `core-evt-01.openapi.yaml` §EventProducerRegistration
 * et §EventConsumerRegistration.
 *
 *   GET  /api/v1/event-producer-registrations/{id}
 *   POST /api/v1/event-producer-registrations/{id}/revocation   (scope admin)
 *   GET  /api/v1/event-consumer-registrations/{id}
 *   POST /api/v1/event-consumer-registrations/{id}/revocation   (scope admin)
 *
 * La révocation est une ACTION HISTORISÉE (D10) : elle renseigne `revoked_at`
 * et ne supprime jamais la ligne (aucun DELETE n'existe au runtime).
 */
@Controller('api/v1')
export class RegistrationController {
  constructor(@Inject(RegistrationService) private readonly registrations: RegistrationService) {}

  @Get('event-producer-registrations/:id')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.read')
  async getProducer(
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<EventProducerRegistrationResponse> {
    const result = await this.registrations.getProducer(requireUuidV7(id));
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('ETag', `W/"${result.id}-${result.status}"`);
    return result;
  }

  @Post('event-producer-registrations/:id/revocation')
  @HttpCode(200)
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.admin')
  async revokeProducer(
    @Param('id') id: string,
    @Body() body: RevocationActionDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<EventProducerRegistrationResponse> {
    const scoped = await withReplayState(() => this.registrations.revokeProducer({
      clientId: identity.clientId,
      idempotencyKey: requireIdempotencyKey(idempotencyKey),
      id: requireUuidV7(id),
      actor: identity.subject,
      reason: body.reason
    }));
    const result = scoped.result;
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('Idempotency-Replayed', String(scoped.replayed));
    return result;
  }

  @Get('event-consumer-registrations/:id')
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.read')
  async getConsumer(
    @Param('id') id: string,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<EventConsumerRegistrationResponse> {
    const result = await this.registrations.getConsumer(requireUuidV7(id));
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('ETag', `W/"${result.id}-${result.status}"`);
    return result;
  }

  @Post('event-consumer-registrations/:id/revocation')
  @HttpCode(200)
  @UseGuards(OidcAuthGuard)
  @RequireScopes('core_evt_01.admin')
  async revokeConsumer(
    @Param('id') id: string,
    @Body() body: RevocationActionDto,
    @CurrentIdentity() identity: AuthenticatedIdentity,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Res({ passthrough: true }) response: Response,
    @Headers('x-correlation-id') correlationId?: string
  ): Promise<EventConsumerRegistrationResponse> {
    const scoped = await withReplayState(() => this.registrations.revokeConsumer({
      clientId: identity.clientId,
      idempotencyKey: requireIdempotencyKey(idempotencyKey),
      id: requireUuidV7(id),
      actor: identity.subject,
      reason: body.reason
    }));
    const result = scoped.result;
    if (correlationId) response.setHeader('X-Correlation-Id', correlationId);
    response.setHeader('Idempotency-Replayed', String(scoped.replayed));
    return result;
  }
}
