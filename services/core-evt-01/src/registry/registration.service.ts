import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import {
  IdempotencyService, currentCorrelation, d08Error, decodeCursor, encodeCursor, formatUtcMicros,
  normalizeLimit, nowUtcMicros, uuidV7
} from '@agrikonnect/core-common';
import {
  EventConsumerRegistrationResponse, EventConsumerRegistrationRow, EventProducerRegistrationResponse,
  EventProducerRegistrationRow, KNOWN_SERVICES, SUBSCRIPTION_MODES, toConsumerResponse, toProducerResponse
} from '../domain/event.types';
import { RegistryPolicy } from '../domain/registry-policy';
import { RegistryAuditTrail } from '../audit/registry-audit-trail';
import { RegistryEventPublisher } from '../outbox/registry-events';
import { RegistryRepository } from './registry.repository';
import { markReplayed } from '../http/replay-context';

/**
 * CORE-EVT-01 — gouvernance des producteurs et consommateurs (D09/D10).
 *
 * Règles appliquées :
 *   - une inscription n'est possible que sur un type d'événement dont une
 *     version est PUBLIÉE : on ne s'abonne pas à un contrat non publié ;
 *   - le service producteur déclaré doit être le `owningService` du type
 *     (un seul producteur par type, conformément au catalogue Phase 4) ;
 *   - le service consommateur doit appartenir au maillage connu ;
 *   - l'unicité est portée par les index partiels Étape D
 *     (`uq_event_producer_registration_active`, `uq_event_consumer_registration_active`) :
 *     une réinscription après révocation est autorisée, un doublon actif est refusé ;
 *   - la révocation est HISTORISÉE (`revoked_at`), jamais une suppression.
 */
@Injectable()
export class RegistrationService {
  constructor(
    @Inject(RegistryRepository) private readonly repository: RegistryRepository,
    @Inject(RegistryPolicy) private readonly policy: RegistryPolicy,
    @Inject(RegistryAuditTrail) private readonly audit: RegistryAuditTrail,
    @Inject(RegistryEventPublisher) private readonly events: RegistryEventPublisher,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService
  ) {}

  private now(): string {
    return formatUtcMicros(nowUtcMicros());
  }

  private correlation(): { correlationId: string; causationId: string | null } {
    const current = currentCorrelation();
    return { correlationId: current?.correlationId ?? uuidV7(), causationId: current?.causationId ?? null };
  }

  /** Un type d'événement sans version publiée n'a pas de contrat opposable. */
  private async assertPublishable(client: PoolClient, definitionId: string): Promise<{ code: string; owningService: string }> {
    const definition = await this.repository.lockDefinition(client, definitionId);
    if (!definition) throw d08Error(404, 'NOT_FOUND', `Définition d'événement ${definitionId} introuvable.`);
    const published = await this.repository.latestPublished(definition.id, client);
    if (!published) {
      throw d08Error(409, 'NO_PUBLISHED_SCHEMA',
        `Le type ${definition.event_code} n’a aucune version PUBLISHED : inscription impossible (D09).`);
    }
    return { code: definition.event_code, owningService: definition.owning_service };
  }

  // ------------------------------------------------------------ PRODUCTEURS

  async registerProducer(input: {
    clientId: string; idempotencyKey: string; definitionId: string; actor: string; service: string;
  }): Promise<EventProducerRegistrationResponse> {
    const service = this.policy.assertOwningService(input.service, KNOWN_SERVICES);
    const result = await this.idempotency.execute<EventProducerRegistrationResponse>({
      clientId: input.clientId,
      operationCode: 'REGISTER_EVENT_PRODUCER',
      idempotencyKey: input.idempotencyKey,
      request: { definitionId: input.definitionId, producerService: service },
      responseStatus: 201,
      work: async (client: PoolClient) => {
        const definition = await this.assertPublishable(client, input.definitionId);
        if (definition.owningService !== service) {
          throw d08Error(422, 'PRODUCER_NOT_OWNER',
            `Le producteur déclaré (${service}) diffère du propriétaire du type (${definition.owningService}).`);
        }
        const at = this.now();
        const row = await this.repository.insertProducer(client, {
          id: uuidV7(), definitionId: input.definitionId, service, at
        }).catch((error: { code?: string; constraint?: string }) => {
          if (error?.code === '23505') {
            throw d08Error(409, 'PRODUCER_ALREADY_REGISTERED',
              `Le service ${service} est déjà producteur ACTIF de ${definition.code} (D09).`);
          }
          throw error;
        });
        const correlation = this.correlation();
        await this.events.producerRegistered(client, { row, ...correlation, occurredAt: at });
        return toProducerResponse(row);
      }
    });
    if (result.replayed) markReplayed();
    if (!result.replayed) {
      void this.audit.record({
        actionCode: 'EVENT_PRODUCER_REGISTERED',
        resourceType: 'EVENT_PRODUCER_REGISTRATION',
        resourceReference: result.value.id,
        correlationId: this.correlation().correlationId,
        identitySubject: input.actor,
        payload: { eventDefinitionId: result.value.eventDefinitionId, producerService: result.value.producerService }
      });
    }
    return result.value;
  }

  async revokeProducer(input: {
    clientId: string; idempotencyKey: string; id: string; actor: string; reason: string;
  }): Promise<EventProducerRegistrationResponse> {
    if (!input.reason || input.reason.trim().length === 0) {
      throw d08Error(422, 'JUSTIFICATION_REQUIRED', 'La révocation d’une inscription exige un motif (D10).');
    }
    const result = await this.idempotency.execute<EventProducerRegistrationResponse>({
      clientId: input.clientId,
      operationCode: 'REVOKE_EVENT_PRODUCER',
      idempotencyKey: input.idempotencyKey,
      request: { id: input.id, reason: input.reason },
      responseStatus: 200,
      work: async (client: PoolClient) => {
        const current = await this.repository.lockProducer(client, input.id);
        if (!current) throw d08Error(404, 'NOT_FOUND', `Inscription producteur ${input.id} introuvable.`);
        if (current.revoked_at !== null) {
          throw d08Error(409, 'REGISTRATION_ALREADY_REVOKED', 'Cette inscription est déjà révoquée.');
        }
        const at = this.now();
        const row = await this.repository.revokeProducer(client, input.id, at);
        const correlation = this.correlation();
        await this.events.producerRevoked(client, { row, ...correlation, occurredAt: at });
        return toProducerResponse(row);
      }
    });
    if (result.replayed) markReplayed();
    if (!result.replayed) {
      void this.audit.record({
        actionCode: 'EVENT_PRODUCER_REVOKED',
        resourceType: 'EVENT_PRODUCER_REGISTRATION',
        resourceReference: result.value.id,
        correlationId: this.correlation().correlationId,
        identitySubject: input.actor,
        payload: { producerService: result.value.producerService, reason: input.reason.slice(0, 500) }
      });
    }
    return result.value;
  }

  async getProducer(id: string): Promise<EventProducerRegistrationResponse> {
    const row = await this.repository.getProducer(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', `Inscription producteur ${id} introuvable.`);
    return toProducerResponse(row);
  }

  async listProducers(definitionId: string, query: Record<string, string | undefined>): Promise<{
    items: EventProducerRegistrationResponse[]; page: { hasMore: boolean; nextCursor: string | null };
  }> {
    const definition = await this.repository.getDefinition(definitionId);
    if (!definition) throw d08Error(404, 'NOT_FOUND', `Définition d'événement ${definitionId} introuvable.`);
    const limit = normalizeLimit(query['limit'], this.policy.paginationDefault, this.policy.paginationMax);
    const cursor = query['cursor'] ? decodeCursor<{ registeredAt: string; id: string }>(query['cursor']) : undefined;
    const { rows, hasMore } = await this.repository.listProducers(definition.id, {
      limit,
      ...(cursor ? { cursor } : {}),
      ...(query['status'] ? { status: query['status'] } : {})
    });
    const last = rows[rows.length - 1];
    return {
      items: rows.map(toProducerResponse),
      page: { hasMore, nextCursor: hasMore && last ? encodeCursor({ registeredAt: last.registered_at, id: last.id }) : null }
    };
  }

  // ------------------------------------------------------------ CONSOMMATEURS

  async registerConsumer(input: {
    clientId: string; idempotencyKey: string; definitionId: string; actor: string;
    service: string; subscriptionMode: string;
  }): Promise<EventConsumerRegistrationResponse> {
    const service = this.policy.assertOwningService(input.service, KNOWN_SERVICES);
    if (!SUBSCRIPTION_MODES.includes(input.subscriptionMode as never)) {
      throw d08Error(422, 'SUBSCRIPTION_MODE_INVALID',
        `subscriptionMode « ${input.subscriptionMode} » inconnu (acceptés : ${SUBSCRIPTION_MODES.join(', ')}).`);
    }
    const result = await this.idempotency.execute<EventConsumerRegistrationResponse>({
      clientId: input.clientId,
      operationCode: 'REGISTER_EVENT_CONSUMER',
      idempotencyKey: input.idempotencyKey,
      request: { definitionId: input.definitionId, consumerService: service, mode: input.subscriptionMode },
      responseStatus: 201,
      work: async (client: PoolClient) => {
        const definition = await this.assertPublishable(client, input.definitionId);
        const at = this.now();
        const row = await this.repository.insertConsumer(client, {
          id: uuidV7(), definitionId: input.definitionId, service, mode: input.subscriptionMode, at
        }).catch((error: { code?: string }) => {
          if (error?.code === '23505') {
            throw d08Error(409, 'CONSUMER_ALREADY_REGISTERED',
              `Le service ${service} est déjà consommateur ACTIF de ${definition.code} en mode ${input.subscriptionMode} (D09).`);
          }
          throw error;
        });
        const correlation = this.correlation();
        await this.events.consumerRegistered(client, { row, ...correlation, occurredAt: at });
        return toConsumerResponse(row);
      }
    });
    if (result.replayed) markReplayed();
    if (!result.replayed) {
      void this.audit.record({
        actionCode: 'EVENT_CONSUMER_REGISTERED',
        resourceType: 'EVENT_CONSUMER_REGISTRATION',
        resourceReference: result.value.id,
        correlationId: this.correlation().correlationId,
        identitySubject: input.actor,
        payload: {
          eventDefinitionId: result.value.eventDefinitionId,
          consumerService: result.value.consumerService,
          subscriptionMode: result.value.subscriptionMode
        }
      });
    }
    return result.value;
  }

  async revokeConsumer(input: {
    clientId: string; idempotencyKey: string; id: string; actor: string; reason: string;
  }): Promise<EventConsumerRegistrationResponse> {
    if (!input.reason || input.reason.trim().length === 0) {
      throw d08Error(422, 'JUSTIFICATION_REQUIRED', 'La révocation d’une inscription exige un motif (D10).');
    }
    const result = await this.idempotency.execute<EventConsumerRegistrationResponse>({
      clientId: input.clientId,
      operationCode: 'REVOKE_EVENT_CONSUMER',
      idempotencyKey: input.idempotencyKey,
      request: { id: input.id, reason: input.reason },
      responseStatus: 200,
      work: async (client: PoolClient) => {
        const current = await this.repository.lockConsumer(client, input.id);
        if (!current) throw d08Error(404, 'NOT_FOUND', `Inscription consommateur ${input.id} introuvable.`);
        if (current.revoked_at !== null) {
          throw d08Error(409, 'REGISTRATION_ALREADY_REVOKED', 'Cette inscription est déjà révoquée.');
        }
        const at = this.now();
        const row = await this.repository.revokeConsumer(client, input.id, at);
        const correlation = this.correlation();
        await this.events.consumerRevoked(client, { row, ...correlation, occurredAt: at });
        return toConsumerResponse(row);
      }
    });
    if (result.replayed) markReplayed();
    if (!result.replayed) {
      void this.audit.record({
        actionCode: 'EVENT_CONSUMER_REVOKED',
        resourceType: 'EVENT_CONSUMER_REGISTRATION',
        resourceReference: result.value.id,
        correlationId: this.correlation().correlationId,
        identitySubject: input.actor,
        payload: { consumerService: result.value.consumerService, reason: input.reason.slice(0, 500) }
      });
    }
    return result.value;
  }

  async getConsumer(id: string): Promise<EventConsumerRegistrationResponse> {
    const row = await this.repository.getConsumer(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', `Inscription consommateur ${id} introuvable.`);
    return toConsumerResponse(row);
  }

  async listConsumers(definitionId: string, query: Record<string, string | undefined>): Promise<{
    items: EventConsumerRegistrationResponse[]; page: { hasMore: boolean; nextCursor: string | null };
  }> {
    const definition = await this.repository.getDefinition(definitionId);
    if (!definition) throw d08Error(404, 'NOT_FOUND', `Définition d'événement ${definitionId} introuvable.`);
    const limit = normalizeLimit(query['limit'], this.policy.paginationDefault, this.policy.paginationMax);
    const cursor = query['cursor'] ? decodeCursor<{ registeredAt: string; id: string }>(query['cursor']) : undefined;
    const { rows, hasMore } = await this.repository.listConsumers(definition.id, {
      limit,
      ...(cursor ? { cursor } : {}),
      ...(query['status'] ? { status: query['status'] } : {}),
      ...(query['subscriptionMode'] ? { mode: query['subscriptionMode'] } : {})
    });
    const last = rows[rows.length - 1];
    return {
      items: rows.map(toConsumerResponse),
      page: { hasMore, nextCursor: hasMore && last ? encodeCursor({ registeredAt: last.registered_at, id: last.id }) : null }
    };
  }
}

export type { EventProducerRegistrationRow, EventConsumerRegistrationRow };
