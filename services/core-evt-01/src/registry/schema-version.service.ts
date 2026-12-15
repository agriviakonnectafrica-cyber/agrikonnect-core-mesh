import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import {
  DatabaseService, IdempotencyService, TransactionalOutbox, currentCorrelation, d08Error,
  decodeCursor, encodeCursor, formatUtcMicros, normalizeLimit, nowUtcMicros, uuidV7
} from '@agrikonnect/core-common';
import {
  EventSchemaVersionResponse, EventSchemaVersionRow, toSchemaVersionResponse
} from '../domain/event.types';
import { assertCodeVersionCoherence, classifyVersionChange, compareSemVer } from '../domain/event-naming';
import { assertCompatible, evaluateCompatibility } from '../domain/schema-compatibility';
import { metaValidateSchema, compileForPayloadValidation } from '../domain/schema-meta';
import { RegistryPolicy } from '../domain/registry-policy';
import {
  assertSegregationOfDuties, assertTransition, lifecycleToD08
} from '../lifecycle/schema-state';
import { RegistryAuditTrail } from '../audit/registry-audit-trail';
import { RegistryEventPublisher } from '../outbox/registry-events';
import { RegistryRepository } from './registry.repository';
import { markReplayed } from '../http/replay-context';

/**
 * CORE-EVT-01 — versions de schéma (EVENT_SCHEMA_VERSION) : D01..D08.
 *
 * CRÉATION (D03/D04) :
 *   1. SemVer strict, cohérent avec le MAJOR du `eventCode` ;
 *   2. méta-validation JSON Schema 2020-12 (structure + compilation) ;
 *   3. borne de taille issue de `core.event.inline_payload_max_bytes` ;
 *   4. COMPATIBILITÉ avec la dernière version publiée, dans le mode déclaré
 *      (BACKWARD par défaut) : une mineure/patch cassante est refusée 422.
 *
 * CYCLE DE VIE (D05..D08) : DRAFT → VALIDATED → PUBLISHED → DEPRECATED → RETIRED,
 * avec SoD stricte sur la paternité (l'auteur ne valide pas, le validateur ne
 * publie pas) et gel du contenu dès la publication (trigger moteur + service).
 *
 * PUBLICATION : la version publiée devient la version ACTIVE du type ; les
 * autres versions actives sont désactivées dans la MÊME transaction.
 */
@Injectable()
export class SchemaVersionService {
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

  // ------------------------------------------------------------------ CREATE

  async create(input: {
    clientId: string;
    idempotencyKey: string;
    definitionId: string;
    actor: string;
    body: {
      version: string;
      schemaFormat: string;
      schemaDefinition: Record<string, unknown>;
      compatibilityMode?: string | null;
    };
  }): Promise<EventSchemaVersionResponse> {
    const format = this.policy.assertSchemaFormat(input.body.schemaFormat);
    const mode = this.policy.compatibilityMode(input.body.compatibilityMode);
    // Méta-validation AVANT transaction : aucune écriture d'un schéma invalide.
    metaValidateSchema(input.body.schemaDefinition);
    const schemaBytes = this.policy.assertSchemaSize(input.body.schemaDefinition);

    const result = await this.idempotency.execute<EventSchemaVersionResponse>({
      clientId: input.clientId,
      operationCode: 'CREATE_EVENT_SCHEMA_VERSION',
      idempotencyKey: input.idempotencyKey,
      request: { definitionId: input.definitionId, ...input.body },
      responseStatus: 201,
      work: async (client: PoolClient) => {
        const definition = await this.repository.lockDefinition(client, input.definitionId);
        if (!definition) throw d08Error(404, 'NOT_FOUND', `Définition d'événement ${input.definitionId} introuvable.`);
        // Cohérence code ↔ version (D02) : le MAJOR doit être celui du type.
        assertCodeVersionCoherence(definition.event_code, input.body.version);
        if (definition.status === 'RETIRED') {
          throw d08Error(409, 'EVENT_DEFINITION_RETIRED', 'Aucune version ne peut être ajoutée à une définition RETIRED.');
        }

        const duplicate = await this.repository.findSchemaVersionByNumber(definition.id, input.body.version, client);
        if (duplicate) {
          throw d08Error(409, 'SCHEMA_VERSION_ALREADY_EXISTS',
            `La version ${input.body.version} existe déjà pour ${definition.event_code}.`);
        }

        // Référence de compatibilité = dernière version non RETIRED (publiée OU en
        // cours). Comparer uniquement à la dernière PUBLIÉE laisserait passer une
        // version cassante tant qu'aucune publication n'a eu lieu.
        const previous = await this.repository.latestReferenceVersion(definition.id, client);
        const change = previous ? classifyVersionChange(previous.version, input.body.version) : 'MAJOR';
        if (previous && change !== 'MAJOR' && compareSemVer(input.body.version, previous.version) <= 0) {
          throw d08Error(422, 'SCHEMA_VERSION_NOT_INCREASING',
            `La version ${input.body.version} doit être strictement supérieure à la dernière publiée ${previous.version}.`);
        }

        // Contrôle automatique de compatibilité (D03/D04) — fail-closed.
        const report = evaluateCompatibility({
          mode,
          previous: previous?.schema_definition ?? {},
          next: input.body.schemaDefinition,
          firstVersion: previous === null,
          majorChange: previous !== null && change === 'MAJOR'
        });
        assertCompatible(report);

        const at = this.now();
        const row = await this.repository.insertSchemaVersion(client, {
          id: uuidV7(),
          definitionId: definition.id,
          version: input.body.version,
          format,
          definition: input.body.schemaDefinition,
          compatibilityMode: mode,
          createdBy: input.actor,
          at
        });
        const correlation = this.correlation();
        await this.events.schemaVersionCreated(client, { row, ...correlation, occurredAt: at });
        // Traçabilité de la décision de compatibilité (mode + volume comparé).
        await this.auditCompatibility(row, report.mode, report.comparedNodes, schemaBytes, input.actor);
        return toSchemaVersionResponse(row);
      }
    });
    if (result.replayed) markReplayed();
    if (!result.replayed) {
      void this.audit.record({
        actionCode: 'EVENT_SCHEMA_VERSION_CREATED',
        resourceType: 'EVENT_SCHEMA_VERSION',
        resourceReference: result.value.id,
        correlationId: this.correlation().correlationId,
        identitySubject: input.actor,
        payload: {
          eventDefinitionId: result.value.eventDefinitionId,
          version: result.value.version,
          schemaFormat: result.value.schemaFormat,
          compatibilityMode: mode,
          schemaBytes
        }
      });
    }
    return result.value;
  }

  /**
   * Trace de la décision de compatibilité : le mode appliqué et le volume de
   * nœuds réellement comparés sont journalisés (aucune décision « silencieuse »).
   */
  private async auditCompatibility(
    row: EventSchemaVersionRow, mode: string, comparedNodes: number, schemaBytes: number, actor: string
  ): Promise<void> {
    void this.audit.record({
      actionCode: 'EVENT_SCHEMA_COMPATIBILITY_CHECKED',
      resourceType: 'EVENT_SCHEMA_VERSION',
      resourceReference: row.id,
      correlationId: this.correlation().correlationId,
      identitySubject: actor,
      payload: { version: row.version, compatibilityMode: mode, comparedNodes, schemaBytes }
    });
  }

  // ------------------------------------------------------------- LIFECYCLE

  /**
   * Transition de cycle de vie. Les trois transitions VALIDATED/PUBLISHED et les
   * deux suivantes (DEPRECATED/RETIRED) partagent la même mécanique :
   *   1. verrou de la version ;
   *   2. machine d'états ;
   *   3. SoD (validation : auteur ≠ validateur ; publication : ≠ auteur et ≠ validateur) ;
   *   4. gel du contenu (aucune écriture de `schema_definition` ici) ;
   *   5. événement Outbox dédié + mise à jour du statut agrégé de la définition.
   */
  async transition(input: {
    clientId: string;
    idempotencyKey: string;
    id: string;
    target: 'VALIDATED' | 'PUBLISHED' | 'DEPRECATED' | 'RETIRED';
    reason?: string | null;
    expectedCurrentStatus?: string | null;
    actor: string;
  }): Promise<EventSchemaVersionResponse> {
    const result = await this.idempotency.execute<EventSchemaVersionResponse>({
      clientId: input.clientId,
      operationCode: `TRANSITION_EVENT_SCHEMA_VERSION_${input.target}`,
      idempotencyKey: input.idempotencyKey,
      request: { id: input.id, target: input.target, reason: input.reason ?? null },
      responseStatus: 200,
      work: async (client: PoolClient) => {
        const current = await this.repository.lockSchemaVersion(client, input.id);
        if (!current) throw d08Error(404, 'NOT_FOUND', `Version de schéma ${input.id} introuvable.`);
        if (input.expectedCurrentStatus && input.expectedCurrentStatus !== current.version_status) {
          throw d08Error(409, 'SCHEMA_STATE_MISMATCH',
            `Statut attendu ${input.expectedCurrentStatus}, statut réel ${current.version_status}.`);
        }
        try {
          assertTransition(current.version_status, input.target);
          if (input.target === 'VALIDATED') {
            assertSegregationOfDuties('VALIDATE', input.actor, {
              createdBy: current.created_by ?? null,
              validatedBy: current.validated_by ?? null,
              publishedBy: current.published_by ?? null
            });
          }
          if (input.target === 'PUBLISHED') {
            if (!current.validated_by) {
              throw d08Error(409, 'SCHEMA_NOT_VALIDATED', 'Une version doit être VALIDATED avant PUBLISHED.');
            }
            assertSegregationOfDuties('PUBLISH', input.actor, {
              createdBy: current.created_by ?? null,
              validatedBy: current.validated_by ?? null,
              publishedBy: current.published_by ?? null
            });
            // Re-contrôle de compatibilité contre la dernière version publiée
            // AU MOMENT de la publication (une autre version a pu être publiée entre-temps).
            const previous = await this.repository.latestPublished(current.event_definition_id, client);
            if (previous && previous.id !== current.id) {
              const mode = this.policy.compatibilityMode(current.compatibility_mode ?? null);
              const report = evaluateCompatibility({
                mode,
                previous: previous.schema_definition,
                next: current.schema_definition,
                firstVersion: false,
                majorChange: classifyVersionChange(previous.version, current.version) === 'MAJOR'
              });
              assertCompatible(report);
            }
          }
          // Gel du contenu : le SERVICE ne réécrit jamais `schema_definition` lors
          // d'une transition. On ne teste donc pas la mutabilité du statut courant
          // (sinon DEPRECATED/RETIRED seraient impossibles depuis PUBLISHED) :
          // le gel effectif est porté par le trigger moteur (V001), vérifié par
          // le test d'immuabilité. La règle D07 interdit de MODIFIER le contenu,
          // pas de faire avancer le cycle de vie.
        } catch (error) {
          throw lifecycleToD08(error);
        }

        const at = this.now();
        const role = input.target === 'VALIDATED' ? 'validator' : 'publisher';
        const row = await this.repository.transitionSchemaVersion(client, input.id, {
          status: input.target, actor: input.actor, at, role
        });
        if (input.target === 'PUBLISHED') {
          await this.repository.deactivateOtherVersions(client, current.event_definition_id, current.id);
        }
        const correlation = this.correlation();
        const action = input.target.toLowerCase() as 'validated' | 'published' | 'deprecated' | 'retired';
        await this.events.schemaVersionTransition(client, { row, action, ...correlation, occurredAt: at });
        await this.syncDefinitionStatus(client, current.event_definition_id, input.target, correlation, at);
        return toSchemaVersionResponse(row);
      }
    });
    if (result.replayed) markReplayed();
    if (!result.replayed) {
      void this.audit.record({
        actionCode: `EVENT_SCHEMA_VERSION_${input.target}`,
        resourceType: 'EVENT_SCHEMA_VERSION',
        resourceReference: result.value.id,
        correlationId: this.correlation().correlationId,
        identitySubject: input.actor,
        payload: {
          eventDefinitionId: result.value.eventDefinitionId,
          version: result.value.version,
          versionStatus: result.value.versionStatus,
          ...(input.reason ? { reason: input.reason.slice(0, 500) } : {})
        }
      });
    }
    return result.value;
  }

  /**
   * Statut agrégé de la définition : progression monotone DRAFT → VALIDATED →
   * PUBLISHED → DEPRECATED → RETIRED. Seule une transition en AVANT est écrite.
   */
  private async syncDefinitionStatus(
    client: PoolClient, definitionId: string, target: string,
    _correlation: { correlationId: string; causationId: string | null }, at: string
  ): Promise<void> {
    const order = ['DRAFT', 'VALIDATED', 'PUBLISHED', 'DEPRECATED', 'RETIRED'];
    const definition = await this.repository.lockDefinition(client, definitionId);
    if (!definition) return;
    if (order.indexOf(target) <= order.indexOf(definition.status)) return;
    await this.repository.updateDefinition(client, definitionId, { status: target, at });
  }

  // ------------------------------------------------------------------ LECTURE

  async get(id: string): Promise<EventSchemaVersionResponse> {
    const row = await this.repository.getSchemaVersion(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', `Version de schéma ${id} introuvable.`);
    return toSchemaVersionResponse(row);
  }

  async list(definitionId: string, query: Record<string, string | undefined>): Promise<{
    items: EventSchemaVersionResponse[];
    page: { hasMore: boolean; nextCursor: string | null };
  }> {
    const definition = await this.repository.getDefinition(definitionId);
    if (!definition) throw d08Error(404, 'NOT_FOUND', `Définition d'événement ${definitionId} introuvable.`);
    const limit = normalizeLimit(query['limit'], this.policy.paginationDefault, this.policy.paginationMax);
    const cursor = query['cursor'] ? decodeCursor<{ version: string; id: string }>(query['cursor']) : undefined;
    // Filtres du contrat : `versionStatus` et `isActive` (jamais `status`).
    const status = query['versionStatus'];
    const isActive = query['isActive'] === undefined ? undefined : query['isActive'] === 'true';
    const { rows, hasMore } = await this.repository.listSchemaVersions(definition.id, {
      limit,
      ...(cursor ? { cursor } : {}),
      ...(status ? { status } : {}),
      ...(isActive === undefined ? {} : { isActive })
    });
    const last = rows[rows.length - 1];
    return {
      items: rows.map(toSchemaVersionResponse),
      page: {
        hasMore,
        nextCursor: hasMore && last ? encodeCursor({ version: last.version, id: last.id }) : null
      }
    };
  }

  /**
   * Validation d'un payload contre la version PUBLIÉE courante du type (D09/D10).
   * Retourne la liste d'anomalies ; aucune écriture n'est effectuée.
   */
  async validatePayload(definitionId: string, payload: unknown): Promise<{
    valid: boolean; errors: string[]; version: string | null;
  }> {
    const definition = await this.repository.getDefinition(definitionId);
    if (!definition) throw d08Error(404, 'NOT_FOUND', `Définition d'événement ${definitionId} introuvable.`);
    const current = await this.repository.latestPublished(definition.id);
    if (!current) {
      throw d08Error(409, 'NO_PUBLISHED_SCHEMA',
        `Le type ${definition.event_code} n'a aucune version publiée : aucun payload ne peut être validé.`);
    }
    const validate = compileForPayloadValidation(current.schema_definition);
    const outcome = validate(payload);
    return { ...outcome, version: current.version };
  }
}
