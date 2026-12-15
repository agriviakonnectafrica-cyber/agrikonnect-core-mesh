import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import {
  AuthenticatedIdentity, DatabaseService, IdempotencyService, currentCorrelation, d08Error, decodeCursor,
  encodeCursor, formatUtcMicros, nowUtcMicros, normalizeLimit, uuidV7
} from '@agrikonnect/core-common';
import { MdmPolicy } from '../domain/mdm-policy';
import { PublishedReferenceCache } from '../cache/published-cache';
import { ReferenceEventPublisher } from '../outbox/reference-events';
import { MdmAuditTrail } from '../history/mdm-audit-trail';
import { ReferenceRepository } from '../domain/reference.repository';
import {
  Page, ReferenceVersionResponse, ReferenceVersionRow, VersionStatus, toVersionResponse
} from '../domain/reference.types';
import {
  assertSeparationOfDuties, assertTransition, assertValidatable, SoDTrailEntry
} from './version-state';

export interface TransitionInput {
  targetStatus: 'VALIDATED' | 'PUBLISHED' | 'DEPRECATED' | 'RETIRED';
  reason?: string | null;
  expectedCurrentStatus?: string | null;
  /**
   * Dérogation de chevauchement (MDM-01-D06 : « sauf règle métier
   * documentée »), transmise hors corps JSON. Un motif court est refusé et la
   * dérogation est historisée en `VERSION_TEMPORAL_OVERRIDE`.
   */
  overlapOverrideReason?: string | null;
}

const CHANGE_TYPE_BY_TRANSITION: Record<string, string> = {
  VALIDATED: 'VERSION_VALIDATED',
  PUBLISHED: 'VERSION_PUBLISHED',
  DEPRECATED: 'VERSION_DEPRECATED',
  RETIRED: 'VERSION_RETIRED'
};

@Injectable()
export class ReferenceVersionService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ReferenceRepository) private readonly repository: ReferenceRepository,
    private readonly policy: MdmPolicy,
    private readonly cache: PublishedReferenceCache,
    private readonly idempotency: IdempotencyService,
    private readonly events: ReferenceEventPublisher,
    private readonly auditTrail: MdmAuditTrail
  ) {}

  async list(domainId: string, query: Record<string, string | undefined>): Promise<Page<ReferenceVersionResponse>> {
    const domain = await this.repository.getDomain(domainId);
    if (!domain) throw d08Error(404, 'NOT_FOUND', 'Domaine de référentiel introuvable.');
    const { defaultLimit, maxLimit } = this.policy.paginationDefaults;
    const limit = normalizeLimit(query.limit, defaultLimit, maxLimit);
    let cursor: { versionNumber: number; id: string } | undefined;
    if (query.cursor) {
      const decoded = decodeCursor<{ versionNumber?: unknown; id?: unknown }>(query.cursor);
      if (typeof decoded.versionNumber !== 'number' || typeof decoded.id !== 'string') {
        throw d08Error(400, 'VALIDATION_FAILED', 'Curseur de pagination invalide.');
      }
      cursor = { versionNumber: decoded.versionNumber, id: decoded.id };
    }
    const result = await this.repository.listVersions(domainId, { limit, cursor, status: query.status });
    const last = result.rows.at(-1);
    return {
      items: result.rows.map(toVersionResponse),
      page: {
        hasMore: result.hasMore,
        nextCursor: result.hasMore && last ? encodeCursor({ versionNumber: Number(last.version_number), id: last.id }) : null
      }
    };
  }

  async get(id: string): Promise<ReferenceVersionResponse> {
    const row = await this.repository.getVersion(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Version de référentiel introuvable.');
    return toVersionResponse(row);
  }

  /**
   * Consultation servie depuis le cache des versions publiées (MDM-01-D11) :
   * la clé contient domaine + identifiant + numéro de version, et un défaut de
   * cache retombe toujours sur la base, jamais sur une valeur antérieure.
   */
  async getWithCache(id: string): Promise<ReferenceVersionResponse> {
    const row = await this.repository.getVersion(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Version de référentiel introuvable.');
    if (this.policy.isFrozen(row.version_status)) {
      const cached = this.cache.get<ReferenceVersionResponse>(row.domain_id, row.id, Number(row.version_number));
      if (cached) return cached;
      const response = toVersionResponse(row);
      this.cache.set(row.domain_id, row.id, Number(row.version_number), response);
      return response;
    }
    return toVersionResponse(row);
  }

  async create(domainId: string, input: {
    versionNumber?: number; effectiveFrom?: string | null; effectiveUntil?: string | null;
  }, identity: AuthenticatedIdentity, idempotencyKey: string): Promise<{ response: ReferenceVersionResponse; replayed: boolean }> {
    this.assertPeriod(input.effectiveFrom ?? null, input.effectiveUntil ?? null);
    // Le format de version est vérifié contre la configuration externe avant toute écriture.
    this.policy.versionFormat;
    const result = await this.idempotency.execute<ReferenceVersionResponse>({
      clientId: identity.clientId,
      operationCode: 'createReferenceVersion',
      idempotencyKey,
      request: {
        domainId, versionNumber: input.versionNumber ?? null,
        effectiveFrom: input.effectiveFrom ?? null, effectiveUntil: input.effectiveUntil ?? null
      },
      work: async (client) => this.createInTransaction(client, domainId, input, identity)
    });
    return { response: result.value, replayed: result.replayed };
  }

  private async createInTransaction(client: PoolClient, domainId: string, input: {
    versionNumber?: number; effectiveFrom?: string | null; effectiveUntil?: string | null;
  }, identity: AuthenticatedIdentity): Promise<ReferenceVersionResponse> {
    const domain = await this.repository.lockDomain(domainId, client);
    if (!domain) throw d08Error(404, 'NOT_FOUND', 'Domaine de référentiel introuvable.');
    if (domain.status !== 'ACTIVE') throw d08Error(409, 'DOMAIN_NOT_ACTIVE', `Domaine ${domain.domain_code} non actif : création de version refusée.`);
    const next = await this.repository.nextVersionNumber(client, domainId);
    if (input.versionNumber !== undefined && input.versionNumber !== next) {
      throw d08Error(409, 'VERSION_NUMBER_CONFLICT', `Numérotation séquentielle par domaine : la prochaine version est ${next}.`);
    }
    const at = formatUtcMicros(nowUtcMicros());
    const id = uuidV7();
    const row = await this.repository.insertVersion(client, {
      id, domainId, versionNumber: next, status: 'DRAFT',
      effectiveFrom: input.effectiveFrom ?? null, effectiveUntil: input.effectiveUntil ?? null, at
    });
    const correlation = currentCorrelation();
    const changeId = uuidV7();
    await this.repository.insertChangeHistory(client, {
      id: changeId, domainId, referenceItemId: null, referenceVersionId: id,
      changeType: 'VERSION_CREATED', previousValue: null,
      newValue: {
        versionNumber: next, effectiveFrom: row.effective_from, effectiveUntil: row.effective_until, status: 'DRAFT'
      },
      changedBy: identity.subject, changedAt: at
    });
    await this.events.versionEvent(client, 'created', {
      versionId: id, domainId, versionNumber: next, versionStatus: 'DRAFT',
      effectiveFrom: row.effective_from, effectiveUntil: row.effective_until, publishedAt: null,
      correlationId: correlation?.correlationId ?? uuidV7(), causationId: correlation?.causationId ?? null, occurredAt: at
    });
    return toVersionResponse(row);
  }

  /**
   * Transition de cycle de vie : machine d'états (MDM-01-D04) + séparation des
   * tâches (MDM-01-D13/RES-14) + non-chevauchement temporel (MDM-01-D06/D14).
   */
  async transition(versionId: string, input: TransitionInput, identity: AuthenticatedIdentity, idempotencyKey: string): Promise<{ response: ReferenceVersionResponse; replayed: boolean }> {
    if (input.overlapOverrideReason !== undefined && input.overlapOverrideReason !== null
      && input.overlapOverrideReason.trim().length < 8) {
      throw d08Error(422, 'TEMPORAL_OVERRIDE_REASON_REQUIRED', 'Une dérogation de chevauchement exige un motif explicite (8 caractères minimum).');
    }
    const result = await this.idempotency.execute<ReferenceVersionResponse>({
      clientId: identity.clientId,
      operationCode: 'transitionReferenceVersion',
      idempotencyKey,
      request: { versionId, ...input },
      work: async (client) => this.transitionInTransaction(client, versionId, input, identity)
    });
    // Audit post-commit : ne peut jamais invalider une transition déjà validée,
    // mais reste corrélé et exposé en métrique en cas d'indisponibilité.
    await this.auditTrail.versionTransition({
      versionId, domainId: result.value.domainId,
      from: this.previousStatusOf(result.value, input.targetStatus) ?? result.value.versionStatus,
      to: input.targetStatus, changedBy: identity.subject,
      at: result.value.publishedAt ?? result.value.createdAt, reason: input.reason ?? null
    });
    return { response: result.value, replayed: result.replayed };
  }

  private async transitionInTransaction(client: PoolClient, versionId: string, input: TransitionInput, identity: AuthenticatedIdentity): Promise<ReferenceVersionResponse> {
    const current = await this.repository.lockVersion(versionId, client);
    if (!current) throw d08Error(404, 'NOT_FOUND', 'Version de référentiel introuvable.');
    const from = current.version_status as VersionStatus;
    const to = input.targetStatus as VersionStatus;
    this.assertScopeForTarget(to, identity);
    assertTransition(from, to, (input.expectedCurrentStatus ?? null) as VersionStatus | null);

    // SoD (MDM-01-D13/D05) : le validateur ne peut pas être un auteur du
    // contenu de la version, et le publicateur ne peut être ni auteur du
    // contenu ni validateur. L'historique append-only est la source de vérité.
    const trail: SoDTrailEntry[] = (await this.repository.contentAuthors(versionId, client))
      .map((actor) => ({ status: 'DRAFT' as VersionStatus, actor }));
    const last = await this.repository.latestTransitionActor(versionId, client);
    if (last) trail.push({ status: this.changeTypeToStatus(last.changeType), actor: last.changedBy });
    assertSeparationOfDuties(to, identity.subject, trail);

    if (to === 'VALIDATED') {
      const itemCount = await this.repository.countItems(versionId, client);
      assertValidatable(from, itemCount);
    }

    const effectiveFrom = current.effective_from;
    const effectiveUntil = current.effective_until;
    if (to === 'PUBLISHED') {
      if (!effectiveFrom) throw d08Error(422, 'EFFECTIVE_FROM_REQUIRED', 'Une publication exige une date d\'effet (effectiveFrom) posée à la création de la version.');
      const overlap = await this.repository.findOverlappingPublished(client, {
        domainId: current.domain_id, excludeId: versionId, effectiveFrom, effectiveUntil
      });
      if (overlap && !input.overlapOverrideReason) {
        throw d08Error(409, 'TEMPORAL_OVERLAP', `Chevauchement temporel avec la version ${overlap.version_number} publiée (MDM-01-D06).`);
      }
      if (overlap && input.overlapOverrideReason) {
        // Dérogation explicitement historisée : la configuration PostgreSQL
        // n'est posée que dans cette transaction, jamais au niveau du rôle.
        await this.db.transactionQuery(client, `SELECT set_config('app.mdm_allow_temporal_overlap','on',true)`);
      }
    }

    const at = formatUtcMicros(nowUtcMicros());
    const publishedAt = to === 'PUBLISHED' ? at : null;
    const row = await this.repository.updateVersionStatus(client, versionId, { status: to, publishedAt });
    const changeType = CHANGE_TYPE_BY_TRANSITION[to] as string;
    const correlation = currentCorrelation();
    const historyId = uuidV7();
    await this.repository.insertChangeHistory(client, {
      id: historyId, domainId: current.domain_id, referenceItemId: null, referenceVersionId: versionId,
      changeType, previousValue: { versionStatus: from, effectiveFrom: current.effective_from, effectiveUntil: current.effective_until },
      newValue: {
        versionStatus: to, effectiveFrom: row.effective_from, effectiveUntil: row.effective_until,
        publishedAt: row.published_at, reason: input.reason ?? null
      },
      changedBy: identity.subject, changedAt: at
    });
    if (to === 'PUBLISHED' && overlapOverrideReasonPresent(input)) {
      await this.repository.insertChangeHistory(client, {
        id: uuidV7(), domainId: current.domain_id, referenceItemId: null, referenceVersionId: versionId,
        changeType: 'VERSION_TEMPORAL_OVERRIDE', previousValue: null,
        newValue: { reason: input.overlapOverrideReason, effectiveFrom: row.effective_from, effectiveUntil: row.effective_until },
        changedBy: identity.subject, changedAt: at
      });
    }
    await this.events.versionEvent(client, to.toLowerCase() as 'validated' | 'published' | 'deprecated' | 'retired', {
      versionId, domainId: current.domain_id, versionNumber: Number(row.version_number), versionStatus: to,
      effectiveFrom: row.effective_from, effectiveUntil: row.effective_until, publishedAt: row.published_at,
      correlationId: correlation?.correlationId ?? uuidV7(), causationId: correlation?.causationId ?? null, occurredAt: at
    });
    // Toute transition invalide le cache du domaine : une version dépréciée ou
    // retirée ne doit jamais être servie comme courante (MDM-01-D11).
    this.cache.invalidateDomain(current.domain_id);
    return toVersionResponse(row);
  }

  /** x-authorization-by-target : validation ≠ publication (MDM-01-D05/D19). */
  private assertScopeForTarget(target: VersionStatus, identity: AuthenticatedIdentity): void {
    const required = target === 'VALIDATED' ? 'core_mdm_01.validate' : 'core_mdm_01.publish';
    if (!identity.scopes.includes(required)) {
      throw d08Error(403, 'FORBIDDEN', `Habilitation ${required} requise pour une transition vers ${target}.`);
    }
  }

  private previousStatusOf(value: ReferenceVersionResponse, target: VersionStatus): VersionStatus | null {
    return target === 'VALIDATED' ? 'DRAFT' : target === 'PUBLISHED' ? 'VALIDATED'
      : target === 'DEPRECATED' ? 'PUBLISHED' : target === 'RETIRED' ? 'DEPRECATED' : null;
  }

  private changeTypeToStatus(changeType: string): VersionStatus {
    switch (changeType) {
      case 'VERSION_VALIDATED': return 'VALIDATED';
      case 'VERSION_PUBLISHED': return 'PUBLISHED';
      case 'VERSION_DEPRECATED': return 'DEPRECATED';
      case 'VERSION_RETIRED': return 'RETIRED';
      default: return 'DRAFT';
    }
  }

  private assertPeriod(from: string | null, until: string | null): void {
    for (const [field, value] of [['effectiveFrom', from], ['effectiveUntil', until]] as const) {
      if (value === null) continue;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw d08Error(400, 'VALIDATION_FAILED', `${field} doit être une date AAAA-MM-JJ.`);
      const parsed = new Date(`${value}T00:00:00Z`);
      if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
        throw d08Error(400, 'VALIDATION_FAILED', `${field} n'est pas une date calendaire valide.`);
      }
    }
    if (from && until && until < from) throw d08Error(422, 'TEMPORAL_PERIOD_INVALID', 'effectiveUntil précède effectiveFrom.');
  }

  async findRowOrThrow(id: string, client?: PoolClient): Promise<ReferenceVersionRow> {
    const row = await this.repository.getVersion(id, client);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Version de référentiel introuvable.');
    return row;
  }
}

function overlapOverrideReasonPresent(input: TransitionInput): boolean {
  return Boolean(input.overlapOverrideReason && input.overlapOverrideReason.trim().length >= 8);
}
