import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import {
  DatabaseService, IdempotencyService, TransactionalOutbox, currentCorrelation, d08Error,
  decodeCursor, encodeCursor, formatUtcMicros, normalizeLimit, nowUtcMicros, uuidV7
} from '@agrikonnect/core-common';
import {
  EventDefinitionResponse, EventDefinitionRow, KNOWN_SERVICES, toEventDefinitionResponse
} from '../domain/event.types';
import { parseEventCode } from '../domain/event-naming';
import { RegistryPolicy } from '../domain/registry-policy';
import { RegistryAuditTrail } from '../audit/registry-audit-trail';
import { RegistryEventPublisher } from '../outbox/registry-events';
import { RegistryRepository } from './registry.repository';
import { markReplayed } from '../http/replay-context';

/**
 * CORE-EVT-01 — définition d'événement (EVENT_DEFINITION).
 *
 * Une définition est le TYPE d'événement (`domain.entity.action.v1`) ; elle porte
 * le cycle de vie agrégé (DRAFT → … → RETIRED) dérivé de ses versions :
 *   - une définition naît DRAFT ;
 *   - elle passe VALIDATED à la première version validée ;
 *   - PUBLISHED à la première version publiée ;
 *   - DEPRECATED quand sa dernière version publiée est dépréciée ;
 *   - RETIRED quand sa dernière version est retirée.
 *
 * L'immuabilité porte sur `eventCode` : il ne peut jamais être modifié après
 * création (le type d'événement est l'identité du contrat).
 */
@Injectable()
export class DefinitionService {
  constructor(
    @Inject(RegistryRepository) private readonly repository: RegistryRepository,
    @Inject(RegistryPolicy) private readonly policy: RegistryPolicy,
    @Inject(RegistryAuditTrail) private readonly audit: RegistryAuditTrail,
    @Inject(RegistryEventPublisher) private readonly events: RegistryEventPublisher,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
    @Inject(TransactionalOutbox) private readonly outbox: TransactionalOutbox
  ) {
    void this.database; void this.outbox;
  }

  private now(): string {
    return formatUtcMicros(nowUtcMicros());
  }

  private correlation(): { correlationId: string; causationId: string | null } {
    const current = currentCorrelation();
    return { correlationId: current?.correlationId ?? uuidV7(), causationId: current?.causationId ?? null };
  }

  async create(input: {
    clientId: string;
    idempotencyKey: string;
    body: { eventCode: string; eventName: string; description?: string | null; owningService: string };
    actor: string;
  }): Promise<EventDefinitionResponse> {
    // Nommage canonique vérifié AVANT toute écriture (D01/RES-15).
    parseEventCode(input.body.eventCode);
    const owningService = this.policy.assertOwningService(input.body.owningService, KNOWN_SERVICES);
    const result = await this.idempotency.execute<EventDefinitionResponse>({
      clientId: input.clientId,
      operationCode: 'CREATE_EVENT_DEFINITION',
      idempotencyKey: input.idempotencyKey,
      request: input.body,
      responseStatus: 201,
      work: async (client: PoolClient) => {
        const existing = await this.repository.getDefinitionByCode(input.body.eventCode);
        if (existing) {
          throw d08Error(409, 'EVENT_CODE_ALREADY_EXISTS',
            `Le type d'événement ${input.body.eventCode} est déjà enregistré (unicité du code).`);
        }
        const at = this.now();
        const id = uuidV7();
        const row = await this.repository.insertDefinition(client, {
          id, code: input.body.eventCode, name: input.body.eventName,
          description: input.body.description ?? null, owningService, at
        });
        const correlation = this.correlation();
        await this.emitDefinitionCreated(client, row, correlation, at);
        return toEventDefinitionResponse(row);
      }
    });
    if (result.replayed) markReplayed();
    if (!result.replayed) {
      void this.audit.record({
        actionCode: 'EVENT_DEFINITION_CREATED',
        resourceType: 'EVENT_DEFINITION',
        resourceReference: result.value.id,
        correlationId: this.correlation().correlationId,
        identitySubject: input.actor,
        payload: { eventCode: result.value.eventCode, owningService: result.value.owningService }
      });
    }
    return result.value;
  }

  /** Émission Outbox du catalogue : `event.definition.created.v1` (dans la transaction). */
  private async emitDefinitionCreated(
    client: PoolClient, row: EventDefinitionRow,
    correlation: { correlationId: string; causationId: string | null }, at: string
  ): Promise<void> {
    await this.events.definitionCreated(client, { row, ...correlation, occurredAt: at });
  }

  async get(id: string): Promise<EventDefinitionResponse> {
    const row = await this.repository.getDefinition(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', `Définition d'événement ${id} introuvable.`);
    return toEventDefinitionResponse(row);
  }

  async lockForLifecycle(client: PoolClient, id: string): Promise<EventDefinitionRow> {
    const row = await this.repository.lockDefinition(client, id);
    if (!row) throw d08Error(404, 'NOT_FOUND', `Définition d'événement ${id} introuvable.`);
    return row;
  }

  async update(input: {
    clientId: string; idempotencyKey: string; id: string; actor: string;
    body: { eventName?: string | null; description?: string | null };
  }): Promise<EventDefinitionResponse> {
    if (input.body.eventName === undefined && input.body.description === undefined) {
      throw d08Error(400, 'VALIDATION_FAILED', 'Au moins un champ modifiable est requis (eventName ou description).');
    }
    const result = await this.idempotency.execute<EventDefinitionResponse>({
      clientId: input.clientId,
      operationCode: 'UPDATE_EVENT_DEFINITION',
      idempotencyKey: input.idempotencyKey,
      request: { id: input.id, ...input.body },
      responseStatus: 200,
      work: async (client: PoolClient) => {
        const current = await this.repository.lockDefinition(client, input.id);
        if (!current) throw d08Error(404, 'NOT_FOUND', `Définition d'événement ${input.id} introuvable.`);
        // D08 : une définition RETIRED est en lecture seule.
        if (current.status === 'RETIRED') {
          throw d08Error(409, 'EVENT_DEFINITION_RETIRED', 'Une définition RETIRED n’est plus modifiable (D08).');
        }
        const row = await this.repository.updateDefinition(client, input.id, {
          ...(input.body.eventName !== undefined ? { name: input.body.eventName } : {}),
          ...(input.body.description !== undefined ? { description: input.body.description } : {}),
          at: this.now()
        });
        return toEventDefinitionResponse(row);
      }
    });
    if (result.replayed) markReplayed();
    return result.value;
  }

  async list(query: Record<string, string | undefined>): Promise<{
    items: EventDefinitionResponse[];
    page: { hasMore: boolean; nextCursor: string | null };
  }> {
    const limit = normalizeLimit(query['limit'], this.policy.paginationDefault, this.policy.paginationMax);
    const cursor = query['cursor']
      ? decodeCursor<{ code: string; id: string }>(query['cursor'])
      : undefined;
    const { rows, hasMore } = await this.repository.listDefinitions({
      limit,
      ...(cursor ? { cursor } : {}),
      ...(query['status'] ? { status: query['status'] } : {}),
      ...(query['owningService'] ? { owningService: query['owningService'] } : {})
    });
    const last = rows[rows.length - 1];
    return {
      items: rows.map(toEventDefinitionResponse),
      page: {
        hasMore,
        nextCursor: hasMore && last ? encodeCursor({ code: last.event_code, id: last.id }) : null
      }
    };
  }
}
