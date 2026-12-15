import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import {
  DatabaseService, ExternalConfigService, IdempotencyService, TransactionalOutbox, currentCorrelation, d08Error,
  formatUtcMicros, nowUtcMicros, uuidV7
} from '@agrikonnect/core-common';
import {
  IdentifierMappingResponse, IdentifierMappingRow, IdentifierMappingValidationResponse, MappingStatus,
  toMappingResponse, toValidationResponse
} from '../domain/mapping.types';
import { MappingPolicy } from '../domain/mapping-policy';
import { assertTransition, decideInitialStatus, TransitionError, violatesSegregationOfDuties } from '../lifecycle/mapping-state';
import { MappingEventPublisher } from '../outbox/mapping-events';
import { NamespacePolicyTable } from '../namespace/namespace-policy-table';
import { MappingRepository } from './mapping.repository';
import { MappingAuditTrail } from '../audit/mapping-audit-trail';
import { markReplayed } from '../http/replay-context';

/**
 * Cœur métier CORE-MDM-02.
 *
 * Chaque écriture est UNE transaction PostgreSQL contenant : la mutation métier,
 * la trace append-only `identifier_mapping_history`, la ou les lignes Outbox
 * (MDM-02-D12) et le verrou d'idempotence REST. Un échec annule l'ensemble :
 * aucune mutation sans événement, aucun événement sans mutation.
 *
 * SoD (MDM-02-D07) : elle porte sur la PATERNITÉ du contenu — l'acteur qui
 * valide ou résout ne peut pas être le `created_by` de la correspondance, même
 * s'il détient le scope correspondant.
 */
@Injectable()
export class MappingService {
  constructor(
    @Inject(MappingRepository) private readonly repository: MappingRepository,
    @Inject(MappingPolicy) private readonly policy: MappingPolicy,
    @Inject(MappingEventPublisher) private readonly events: MappingEventPublisher,
    @Inject(MappingAuditTrail) private readonly audit: MappingAuditTrail,
    @Inject(NamespacePolicyTable) private readonly policies: NamespacePolicyTable,
    @Inject(DatabaseService) private readonly database: DatabaseService,
    @Inject(IdempotencyService) private readonly idempotency: IdempotencyService,
    @Inject(TransactionalOutbox) private readonly outbox: TransactionalOutbox,
    @Inject(ExternalConfigService) private readonly config: ExternalConfigService
  ) {
    void this.database; void this.outbox; void this.config;
  }

  private now(): string {
    return formatUtcMicros(nowUtcMicros());
  }

  private correlation(): { correlationId: string; causationId: string | null } {
    const current = currentCorrelation();
    return {
      correlationId: current?.correlationId ?? uuidV7(),
      causationId: current?.causationId ?? null
    };
  }

  private snapshot(row: IdentifierMappingRow): Record<string, unknown> {
    return {
      id: row.id.toLowerCase(),
      sourceNamespaceId: row.source_namespace_id.toLowerCase(),
      targetNamespaceId: row.target_namespace_id.toLowerCase(),
      sourceIdentifier: row.source_identifier,
      targetIdentifier: row.target_identifier,
      mappingStatus: row.mapping_status,
      mappingMethod: row.mapping_method,
      confidenceScore: row.confidence_score,
      createdBy: row.created_by,
      updatedAt: row.updated_at
    };
  }

  private async trace(client: PoolClient, input: {
    mappingId: string; actionType: string; previous: Record<string, unknown> | null;
    next: Record<string, unknown> | null; actor: string; at: string; justification?: string | null;
  }): Promise<void> {
    await this.repository.insertHistory(client, {
      id: uuidV7(),
      mappingId: input.mappingId,
      actionType: input.actionType,
      previousState: input.previous,
      // La justification (D10) fait partie de la preuve avant/après : jointe à
      // `new_state`, jamais réécrite (append-only, D13).
      newState: input.next === null ? null : {
        ...input.next,
        ...(input.justification ? { justification: input.justification.slice(0, 2000) } : {})
      },
      actorReference: input.actor,
      changedAt: input.at
    });
  }

  private transitionError(error: unknown): Error {
    if (error instanceof TransitionError) {
      return d08Error(error.reason === 'ILLEGAL' ? 409 : 422, `MAPPING_${error.reason}`, error.message);
    }
    return error as Error;
  }

  // ------------------------------------------------------------------ CREATE

  /**
   * Création (MDM-02-D03/D04/D05/D09) :
   *  - D03/D05 : une seule correspondance active par (namespace source, valeur) ;
   *    un doublon strict est refusé (409) ;
   *  - D04 : partage de cible interdit par défaut, autorisé seulement si la
   *    politique du namespace cible le déclare explicitement ;
   *  - D09 : toute collision place la nouvelle correspondance en CONFLICT ;
   *    aucune résolution automatique.
   */
  async create(input: {
    clientId: string; idempotencyKey: string;
    body: {
      sourceNamespaceId: string; targetNamespaceId: string; sourceIdentifier: string;
      targetIdentifier: string; mappingMethod: string; confidenceScore?: string | null;
    };
    actor: string;
  }): Promise<IdentifierMappingResponse> {
    const method = this.policy.assertMappingMethod(input.body.mappingMethod);
    this.policy.assertConfidence(input.body.confidenceScore ?? null);
    const result = await this.idempotency.execute<IdentifierMappingResponse>({
      clientId: input.clientId,
      operationCode: 'CREATE_IDENTIFIER_MAPPING',
      idempotencyKey: input.idempotencyKey,
      request: input.body,
      responseStatus: 201,
      work: async (client) => {
        const namespaces = await this.repository.lockNamespaces(client, [input.body.sourceNamespaceId, input.body.targetNamespaceId]);
        const source = namespaces.get(input.body.sourceNamespaceId.toLowerCase());
        const target = namespaces.get(input.body.targetNamespaceId.toLowerCase());
        if (!source || !target) throw d08Error(422, 'NAMESPACE_UNKNOWN', 'Namespace source ou cible inexistant.');
        if (source.status !== 'ACTIVE' || target.status !== 'ACTIVE') {
          throw d08Error(409, 'NAMESPACE_NOT_ACTIVE', 'Les deux namespaces doivent être ACTIVE.');
        }
        if (source.id === target.id) throw d08Error(422, 'NAMESPACE_IDENTICAL', 'Source et cible doivent différer (D03).');
        // D06/D02/D11 : normalisation dérivée du TYPE du namespace.
        const normalizedSource = this.policy.normalizeForNamespace(input.body.sourceIdentifier, source.identifier_type);
        const normalizedTarget = this.policy.normalizeForNamespace(input.body.targetIdentifier, target.identifier_type);

        const collisions = await this.repository.findCollisions({
          sourceNamespaceId: source.id, targetNamespaceId: target.id,
          sourceType: source.identifier_type, targetType: target.identifier_type,
          normalizedSource, normalizedTarget
        });
        const competing = collisions.sameSource.filter((row) =>
          ['ACTIVE', 'PENDING_VALIDATION'].includes(row.mapping_status));
        const duplicate = competing.find((row) =>
          row.target_namespace_id.toLowerCase() === target.id.toLowerCase()
          && this.sameIdentifier(row.target_identifier, input.body.targetIdentifier, target.identifier_type));
        if (duplicate) {
          throw d08Error(409, 'DUPLICATE_MAPPING',
            'Correspondance active identique déjà existante (MDM-02-D03/D05).');
        }
        const sharedTarget = collisions.sameTarget.filter((row) =>
          ['ACTIVE', 'PENDING_VALIDATION'].includes(row.mapping_status));

        const decision = decideInitialStatus({
          competingSameSource: competing.length,
          competingSameTarget: sharedTarget.length,
          allowsSharedTarget: this.policy.allowsSharedTarget(this.policies.policyFor(target.namespace_code))
        });
        const status: MappingStatus = decision.status;
        const conflictReason = decision.conflictReason;

        const at = this.now();
        const mappingId = uuidV7();
        const row = await this.repository.insertMapping(client, {
          id: mappingId,
          sourceNamespaceId: source.id,
          targetNamespaceId: target.id,
          sourceIdentifier: input.body.sourceIdentifier,
          targetIdentifier: input.body.targetIdentifier,
          mappingStatus: status,
          mappingMethod: method,
          confidenceScore: input.body.confidenceScore ?? null,
          createdBy: input.actor,
          at
        });

        const correlation = this.correlation();
        await this.trace(client, {
          mappingId, actionType: 'CREATED', previous: null, next: this.snapshot(row),
          actor: input.actor, at, justification: conflictReason
        });
        await this.events.mappingCreated(client, { row, ...correlation, occurredAt: at });
        if (status === 'CONFLICT') {
          await this.trace(client, {
            mappingId, actionType: 'CONFLICT_DETECTED', previous: null,
            next: { reason: conflictReason }, actor: input.actor, at
          });
          await this.events.conflictDetected(client, { row, ...correlation, occurredAt: at });
        }
        return toMappingResponse(row);
      }
    });
    if (result.replayed) markReplayed();
    if (!result.replayed) {
      void this.audit.record({
        actionCode: result.value.mappingStatus === 'CONFLICT'
          ? 'IDENTIFIER_MAPPING_CONFLICT_DETECTED' : 'IDENTIFIER_MAPPING_CREATED',
        resourceReference: result.value.id, identitySubject: input.actor,
        correlationId: this.correlation().correlationId,
        payload: {
          mappingId: result.value.id, mappingStatus: result.value.mappingStatus,
          sourceNamespaceId: result.value.sourceNamespaceId, targetNamespaceId: result.value.targetNamespaceId
        }
      });
    }
    return result.value;
  }

  private sameIdentifier(left: string, right: string, type: string): boolean {
    const identifierType = this.policy.assertIdentifierType(type);
    return this.policy.normalizeIdentifier(left, identifierType) === this.policy.normalizeIdentifier(right, identifierType);
  }

  // -------------------------------------------------------------------- READ

  async get(id: string): Promise<IdentifierMappingResponse> {
    const row = await this.repository.getMapping(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Correspondance introuvable.');
    return toMappingResponse(row);
  }

  async etagForId(id: string): Promise<string | null> {
    const row = await this.repository.getMapping(id);
    return row ? this.etagFor(row) : null;
  }

  /** ETag faible adossé à `updated_at` (précision microseconde) et à l'identité. */
  etagFor(row: IdentifierMappingRow): string {
    return `W/"${row.id.toLowerCase()}-${row.updated_at}"`;
  }

  private assertEtag(ifMatch: string | null, row: IdentifierMappingRow): void {
    if (ifMatch === null || ifMatch.trim() === '' || ifMatch.trim() === '*') return;
    const expected = this.etagFor(row);
    const raw = ifMatch.trim();
    if (raw !== expected && raw !== expected.slice(2, -1)) {
      throw d08Error(412, 'PRECONDITION_FAILED', 'If-Match ne correspond pas à la version courante.');
    }
  }

  // ------------------------------------------------------------------ UPDATE

  /**
   * PATCH : seuls `mappingMethod` et `confidenceScore` sont modifiables.
   * Toute transition de statut passe par les actions dédiées (validation,
   * résolution, cycle de vie) : la machine d'états n'est jamais contournable
   * par une simple modification de champ (D07/D09).
   */
  async update(input: {
    clientId: string; idempotencyKey: string; id: string; ifMatch: string | null;
    body: { mappingStatus?: string | null; mappingMethod?: string | null; confidenceScore?: string | null };
    actor: string;
  }): Promise<IdentifierMappingResponse> {
    if (input.body.mappingStatus !== undefined && input.body.mappingStatus !== null) {
      throw d08Error(422, 'STATUS_TRANSITION_REQUIRED',
        'Le statut ne se modifie pas par PATCH : utiliser validation, résolution ou cycle de vie.');
    }
    const method = input.body.mappingMethod === undefined || input.body.mappingMethod === null
      ? undefined : this.policy.assertMappingMethod(input.body.mappingMethod);
    if (input.body.confidenceScore !== undefined) this.policy.assertConfidence(input.body.confidenceScore);
    const result = await this.idempotency.execute<IdentifierMappingResponse>({
      clientId: input.clientId, operationCode: 'UPDATE_IDENTIFIER_MAPPING',
      idempotencyKey: input.idempotencyKey, request: { id: input.id, ...input.body }, responseStatus: 200,
      work: async (client) => {
        const current = await this.repository.lockMapping(client, input.id);
        if (!current) throw d08Error(404, 'NOT_FOUND', 'Correspondance introuvable.');
        this.assertEtag(input.ifMatch, current);
        if (current.mapping_status === 'REVOKED' || current.mapping_status === 'MERGED') {
          throw d08Error(409, 'MAPPING_TERMINAL', `Correspondance ${current.mapping_status} : aucune modification possible.`);
        }
        const at = this.now();
        const row = await this.repository.updateMapping(client, input.id, {
          mappingMethod: method, confidenceScore: input.body.confidenceScore, at
        });
        await this.trace(client, {
          mappingId: row.id.toLowerCase(), actionType: 'UPDATED',
          previous: this.snapshot(current), next: this.snapshot(row), actor: input.actor, at
        });
        await this.events.mappingUpdated(client, { row, ...this.correlation(), occurredAt: at });
        return toMappingResponse(row);
      }
    });
    return result.value;
  }

  // -------------------------------------------------------------- VALIDATION

  /**
   * Workflow de validation (MDM-02-D07/D08/D09) :
   *  - validation `PENDING` puis décision `VALIDATED` / `REJECTED` ;
   *  - D07 : SoD — l'acteur qui valide ne peut pas être l'auteur ;
   *  - D08 : la réactivation d'une correspondance SUSPENDED exige la validation ;
   *  - D09 : une correspondance en CONFLICT exige une résolution explicite.
   */
  async submitValidation(input: {
    clientId: string; idempotencyKey: string; mappingId: string;
    body: { validationType: string; validationResult?: Record<string, unknown> | null;
      decision?: 'VALIDATED' | 'REJECTED'; justification?: string | null };
    actor: string;
  }): Promise<IdentifierMappingValidationResponse> {
    this.policy.assertValidationType(input.body.validationType);
    this.policy.assertValidationResult(input.body.validationResult ?? null);
    const decision: 'PENDING' | 'VALIDATED' | 'REJECTED' = input.body.decision ?? 'PENDING';
    const result = await this.idempotency.execute<IdentifierMappingValidationResponse>({
      clientId: input.clientId, operationCode: 'SUBMIT_MAPPING_VALIDATION',
      idempotencyKey: input.idempotencyKey,
      request: { mappingId: input.mappingId, ...input.body }, responseStatus: 201,
      work: async (client) => {
        const mapping = await this.repository.lockMapping(client, input.mappingId);
        if (!mapping) throw d08Error(404, 'NOT_FOUND', 'Correspondance introuvable.');
        if (decision !== 'PENDING') {
          if (violatesSegregationOfDuties(mapping.created_by, input.actor)) {
            throw d08Error(403, 'SOD_VIOLATION', 'Le créateur ne peut pas valider sa propre correspondance (MDM-02-D07).');
          }
          if (mapping.mapping_status === 'CONFLICT') {
            throw d08Error(409, 'CONFLICT_REQUIRES_RESOLUTION',
              'Une correspondance en conflit exige une résolution explicite (MDM-02-D09/D10).');
          }
          if (!['PENDING_VALIDATION', 'SUSPENDED'].includes(mapping.mapping_status)) {
            throw d08Error(409, 'INVALID_MAPPING_STATE',
              `Validation impossible depuis l'état ${mapping.mapping_status}.`);
          }
        }
        const at = this.now();
        const validation = await this.repository.insertValidation(client, {
          id: uuidV7(), mappingId: mapping.id.toLowerCase(),
          validationType: input.body.validationType,
          validationStatus: decision === 'PENDING' ? 'PENDING' : decision,
          validationResult: input.body.validationResult ?? null,
          validatedBy: decision === 'PENDING' ? null : input.actor,
          validatedAt: decision === 'PENDING' ? null : at
        });
        await this.trace(client, {
          mappingId: mapping.id.toLowerCase(),
          actionType: decision === 'PENDING' ? 'UPDATED' : decision,
          previous: this.snapshot(mapping),
          next: {
            validationId: validation.id.toLowerCase(), validationType: validation.validation_type,
            validationStatus: validation.validation_status
          },
          actor: input.actor, at, justification: input.body.justification ?? null
        });
        if (decision === 'PENDING') return toValidationResponse(validation);

        const nextStatus: MappingStatus = decision === 'VALIDATED' ? 'ACTIVE' : 'REJECTED';
        try {
          assertTransition({
            from: mapping.mapping_status as MappingStatus, to: nextStatus,
            justification: input.body.justification ?? null,
            hasRevalidationSinceSuspension: true, changesContent: false
          });
        } catch (error) {
          throw this.transitionError(error);
        }
        const updated = await this.repository.updateMapping(client, mapping.id, { mappingStatus: nextStatus, at });
        await this.trace(client, {
          mappingId: updated.id.toLowerCase(),
          actionType: nextStatus === 'ACTIVE' ? 'VALIDATED' : 'REJECTED',
          previous: this.snapshot(mapping), next: this.snapshot(updated), actor: input.actor, at
        });
        const correlation = this.correlation();
        await this.events.validationResolved(client, {
          row: updated, validation, status: decision === 'VALIDATED' ? 'validated' : 'rejected',
          ...correlation, occurredAt: at
        });
        if (nextStatus === 'ACTIVE' && mapping.mapping_status === 'SUSPENDED') {
          await this.events.mappingLifecycle(client, { row: updated, action: 'reactivated', ...correlation, occurredAt: at });
        }
        return toValidationResponse(validation);
      }
    });
    if (result.replayed) markReplayed();
    if (!result.replayed) {
      void this.audit.record({
        actionCode: `IDENTIFIER_MAPPING_VALIDATION_${result.value.validationStatus}`,
        resourceReference: result.value.mappingId, identitySubject: input.actor,
        correlationId: this.correlation().correlationId,
        payload: {
          validationId: result.value.id, mappingId: result.value.mappingId,
          validationType: result.value.validationType, validationStatus: result.value.validationStatus
        }
      });
    }
    return result.value;
  }

  // -------------------------------------------------------------- RESOLUTION

  /**
   * Résolution EXPLICITE d'un conflit (MDM-02-D09/D10/D15).
   *  - scope `core_mdm_02.resolve` exigé par le contrôleur ;
   *  - SoD : le résolveur ne peut pas être l'auteur ;
   *  - justification obligatoire, tracée avant/après ;
   *  - aucune fusion automatique : la cible n'est JAMAIS réécrite.
   */
  async resolve(input: {
    clientId: string; idempotencyKey: string; mappingId: string;
    body: { resolution: 'CONFIRMED' | 'REJECTED' | 'CONFLICT_RESOLVED';
      targetIdentifier?: string | null; justification: string; evidenceReference?: string | null };
    actor: string;
  }): Promise<IdentifierMappingResponse> {
    if (!input.body.justification || input.body.justification.trim().length === 0) {
      throw d08Error(422, 'JUSTIFICATION_REQUIRED', 'Une résolution exige une justification documentée (MDM-02-D10).');
    }
    const result = await this.idempotency.execute<IdentifierMappingResponse>({
      clientId: input.clientId, operationCode: 'RESOLVE_IDENTIFIER_MAPPING',
      idempotencyKey: input.idempotencyKey, request: { mappingId: input.mappingId, ...input.body }, responseStatus: 200,
      work: async (client) => {
        const mapping = await this.repository.lockMapping(client, input.mappingId);
        if (!mapping) throw d08Error(404, 'NOT_FOUND', 'Correspondance introuvable.');
        if (violatesSegregationOfDuties(mapping.created_by, input.actor)) {
          throw d08Error(403, 'SOD_VIOLATION', 'Le créateur ne peut pas résoudre son propre conflit (MDM-02-D07/D10).');
        }
        if (mapping.mapping_status !== 'CONFLICT') {
          throw d08Error(409, 'NOT_IN_CONFLICT', `Résolution impossible : la correspondance est ${mapping.mapping_status}.`);
        }
        if (input.body.targetIdentifier && input.body.targetIdentifier !== mapping.target_identifier) {
          throw d08Error(422, 'NO_AUTOMATIC_MERGE',
            'La cible ne se réécrit jamais par résolution (MDM-02-D15) : créer une nouvelle correspondance.');
        }
        const nextStatus: MappingStatus = input.body.resolution === 'REJECTED' ? 'REJECTED' : 'ACTIVE';
        try {
          assertTransition({ from: 'CONFLICT', to: nextStatus, justification: input.body.justification, changesContent: false });
        } catch (error) {
          throw this.transitionError(error);
        }
        const at = this.now();
        const updated = await this.repository.updateMapping(client, mapping.id, { mappingStatus: nextStatus, at });
        await this.trace(client, {
          mappingId: updated.id.toLowerCase(), actionType: 'RESOLVED',
          previous: this.snapshot(mapping),
          next: {
            ...this.snapshot(updated),
            resolution: input.body.resolution,
            evidenceReference: input.body.evidenceReference ?? null
          },
          actor: input.actor, at, justification: input.body.justification
        });
        await this.events.conflictResolved(client, {
          row: updated, ...this.correlation(), occurredAt: at,
          resolution: input.body.resolution,
          targetIdentifier: input.body.targetIdentifier ?? null,
          justification: input.body.justification,
          evidenceReference: input.body.evidenceReference ?? null,
          resolvedBy: input.actor
        });
        return toMappingResponse(updated);
      }
    });
    return result.value;
  }

  // -------------------------------------------------------------- LIFECYCLE

  /** Cycle de vie D11–D15 : SUSPENDED / REVOKED / MERGED, transitions explicites. */
  async transition(input: {
    clientId: string; idempotencyKey: string; id: string; target: MappingStatus;
    justification: string | null; ifMatch: string | null; actor: string;
  }): Promise<IdentifierMappingResponse> {
    const result = await this.idempotency.execute<IdentifierMappingResponse>({
      clientId: input.clientId, operationCode: 'TRANSITION_IDENTIFIER_MAPPING',
      idempotencyKey: input.idempotencyKey, request: { id: input.id, target: input.target }, responseStatus: 200,
      work: async (client) => {
        const mapping = await this.repository.lockMapping(client, input.id);
        if (!mapping) throw d08Error(404, 'NOT_FOUND', 'Correspondance introuvable.');
        this.assertEtag(input.ifMatch, mapping);
        const from = mapping.mapping_status as MappingStatus;
        const revalidation = from === 'SUSPENDED'
          ? await this.repository.latestValidatedSince(mapping.id.toLowerCase(), mapping.updated_at) : null;
        try {
          assertTransition({
            from, to: input.target, justification: input.justification,
            hasRevalidationSinceSuspension: revalidation !== null, changesContent: false
          });
        } catch (error) {
          throw this.transitionError(error);
        }
        const at = this.now();
        const updated = await this.repository.updateMapping(client, mapping.id, { mappingStatus: input.target, at });
        const action = input.target === 'SUSPENDED' ? 'SUSPENDED'
          : input.target === 'REVOKED' ? 'REVOKED' : input.target === 'MERGED' ? 'MERGED' : 'UPDATED';
        await this.trace(client, {
          mappingId: updated.id.toLowerCase(), actionType: action,
          previous: this.snapshot(mapping), next: this.snapshot(updated),
          actor: input.actor, at, justification: input.justification
        });
        const correlation = this.correlation();
        if (input.target === 'SUSPENDED' || input.target === 'REVOKED') {
          await this.events.mappingLifecycle(client, { row: updated, action: 'deactivated', ...correlation, occurredAt: at });
        }
        return toMappingResponse(updated);
      }
    });
    if (result.replayed) markReplayed();
    if (!result.replayed) {
      void this.audit.record({
        actionCode: `IDENTIFIER_MAPPING_${input.target}`,
        resourceReference: input.id, identitySubject: input.actor,
        correlationId: this.correlation().correlationId,
        payload: { mappingId: input.id, targetStatus: input.target }
      });
    }
    return result.value;
  }
}
