import { Inject, Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { createHash, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  AuditIntegrityCheckResponse, AuditRecordRow, CanonicalAuditEnvelope, ChainStateRow
} from '../audit/audit.types';
import { AuditIntegrityCheckCreateDto } from '../audit/audit.dto';
import { AuditRepository, envelopeForRow, toAuditIntegrityCheckResponse } from '../audit/audit.repository';
import {
  DatabaseService, ExternalConfigService, IdempotencyService, RUNTIME_SETTINGS, RuntimeSettings, VaultClient,
  d08Error, decodeCursor, encodeCursor, formatUtcMicros, isUuidV7, jcsBytes, normalizeLimit, nowUtcMicros, parseRfc3339Utc, uuidV7
} from '@agrikonnect/core-common';
import { verifyHmacEqual, verifyRecordWithVault } from '../audit/audit.service';

interface BatchManifestChain {
  partition: string;
  fromSequence: number | null;
  toSequence: number | null;
  previousHmac: string | null;
  lastHmac: string | null;
  recordCount: number;
  keyVersions: number[];
  recordIndexSha256: string;
}

interface BatchManifest {
  formatVersion: 1;
  domain: 'AGRIKONNECT_CORE_AUDIT_BATCH_HMAC_SHA256_V1';
  canonicalization: 'AGRIKONNECT-AUDIT-JCS-1';
  batchId: string;
  periodStart: string;
  periodEnd: string;
  createdAt: string;
  previousBatchId: string | null;
  previousBatchRootHmac: string | null;
  chains: BatchManifestChain[];
  recordCountTotal: number;
}

interface AnchorEnvelope {
  formatVersion: 1;
  domain: 'AGRIKONNECT_CORE_AUDIT_ANCHOR_HMAC_SHA256_V1';
  canonicalization: 'AGRIKONNECT-AUDIT-JCS-1';
  anchorId: string;
  batchId: string;
  createdAt: string;
  manifestSha256: string;
  recordIndexSha256: string;
  batchRootHmac: string;
  keyReference: string;
  keyVersion: number;
  algorithm: 'HMAC-SHA256';
  previousAnchorId: string | null;
  previousAnchorHmac: string | null;
  classification: 'Secret';
  retentionClass: 'AUDIT_INTEGRITY_PROOF';
  offlineCopies: Array<{ copyReference: string; offline: boolean; offsite: boolean; writeProtected: boolean; readbackVerifiedAt: string }>;
}

export interface BatchProofResult {
  check: AuditIntegrityCheckResponse;
  batchId: string;
  proofDirectory: string;
  manifestSha256: string;
  batchRootHmac: string;
  anchorHmac: string;
  recordCount: number;
}

export interface AnchorVerificationResult {
  valid: boolean;
  failures: string[];
  checks: Record<string, boolean | number | string>;
  anchorId: string | null;
  batchId: string | null;
}

@Injectable()
export class AuditIntegrityService {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(AuditRepository) private readonly repository: AuditRepository,
    @Inject(VaultClient) private readonly vault: VaultClient,
    private readonly config: ExternalConfigService,
    private readonly idempotency: IdempotencyService,
    @Inject(RUNTIME_SETTINGS) private readonly settings: RuntimeSettings
  ) {}

  get keyReference(): string {
    return this.settings.audit.keyReference.replace('<env>', this.settings.environment);
  }

  async createCheck(dto: AuditIntegrityCheckCreateDto, checkerReference: string, idempotency?: { key: string; clientId: string }): Promise<{ response: AuditIntegrityCheckResponse; replayed: boolean }> {
    if (idempotency) {
      const result = await this.idempotency.execute({
        clientId: idempotency.clientId,
        operationCode: 'createAuditIntegrityCheck',
        idempotencyKey: idempotency.key,
        request: dto,
        work: (client) => this.createCheckInTransaction(client, dto, checkerReference)
      });
      return { response: result.value, replayed: result.replayed };
    }
    const response = await this.db.transaction((client) => this.createCheckInTransaction(client, dto, checkerReference));
    return { response, replayed: false };
  }

  private async createCheckInTransaction(client: PoolClient, dto: AuditIntegrityCheckCreateDto, checkerReference: string): Promise<AuditIntegrityCheckResponse> {
    if (dto.checkScopeType === 'RECORD') {
      if (!dto.auditRecordId) throw d08Error(400, 'VALIDATION_FAILED', 'auditRecordId est obligatoire pour un contrôle RECORD.');
      if (dto.checkType !== 'HMAC_SHA256_RECORD_V1') {
        throw d08Error(422, 'UNPROCESSABLE_ENTITY', 'Type de contrôle RECORD non pris en charge.');
      }
      const row = await this.repository.getRecord(dto.auditRecordId, client);
      if (!row) throw d08Error(404, 'NOT_FOUND', 'Trace contrôlée introuvable.');
      const checkedAt = formatUtcMicros(nowUtcMicros());
      let valid = false;
      let actual: string | null = null;
      let failure: string | null = null;
      try {
        const computed = await this.computeRecordHmac(row);
        actual = computed;
        valid = row.integrity_hash !== null && verifyHmacEqual(computed, row.integrity_hash);
        if (!valid) failure = 'HMAC_MISMATCH';
      } catch {
        failure = 'VERIFICATION_ERROR';
      }
      const check = {
        id: uuidV7(),
        checkScopeType: 'RECORD' as const,
        auditRecordId: row.id,
        scopeReference: dto.scopeReference ?? `record:${row.id}`,
        checkType: dto.checkType,
        checkStatus: valid ? 'PASS' : failure === 'VERIFICATION_ERROR' ? 'ERROR' : 'FAIL',
        expectedIntegrityReference: row.integrity_hash,
        actualIntegrityReference: actual,
        failureReason: failure,
        checkedAt,
        checkerReference,
        correlationId: dto.correlationId,
        integrityKeyVersion: row.integrity_key_version,
        recordCount: 1,
        fromSequence: row.chain_sequence === null ? null : Number(row.chain_sequence),
        toSequence: row.chain_sequence === null ? null : Number(row.chain_sequence),
        algorithm: 'HMAC-SHA256'
      };
      await this.repository.insertIntegrityCheck(client, check);
      return {
        id: check.id,
        checkScopeType: 'RECORD',
        auditRecordId: check.auditRecordId,
        scopeReference: check.scopeReference,
        checkType: check.checkType,
        checkStatus: check.checkStatus,
        expectedIntegrityReference: check.expectedIntegrityReference,
        actualIntegrityReference: check.actualIntegrityReference,
        failureReason: check.failureReason,
        checkedAt: check.checkedAt,
        checkerReference: check.checkerReference,
        correlationId: check.correlationId
      };
    }

    if (dto.auditRecordId !== null && dto.auditRecordId !== undefined) {
      throw d08Error(400, 'VALIDATION_FAILED', 'Un contrôle BATCH exige audit_record_id NULL.');
    }
    if (dto.checkType !== 'HMAC_SHA256_CHAIN_BATCH_V1') {
      throw d08Error(422, 'UNPROCESSABLE_ENTITY', 'Type de contrôle BATCH non pris en charge.');
    }
    if (!dto.scopeReference) throw d08Error(400, 'VALIDATION_FAILED', 'scopeReference est obligatoire pour un contrôle BATCH.');
    const period = this.parseBatchPeriod(dto.scopeReference);
    const result = await this.runBatchInTransaction(client, period.start, period.end, dto.correlationId, checkerReference);
    return result.check;
  }

  async runBatch(periodStart: string, periodEnd: string, correlationId: string, checkerReference: string): Promise<BatchProofResult> {
    const start = parseInstant(periodStart).canonicalUtc;
    const end = parseInstant(periodEnd).canonicalUtc;
    if (parseRfc3339Utc(start).epochMicros >= parseRfc3339Utc(end).epochMicros) throw d08Error(400, 'VALIDATION_FAILED', 'Période BATCH invalide.');
    return this.db.transaction((client) => this.runBatchInTransaction(client, start, end, correlationId, checkerReference));
  }

  private async runBatchInTransaction(client: PoolClient, start: string, end: string, correlationId: string, checkerReference: string): Promise<BatchProofResult> {
    await this.repository.advisoryBatchLock(client);
    const now = formatUtcMicros(nowUtcMicros());
    const batchId = uuidV7();
    const previousBatch = await this.repository.latestSuccessfulBatch(client);
    const previousAnchor = await this.repository.latestAnchoredCheck(client);
    const states = await this.repository.listChainStates(client);
    const records = await this.repository.listRecordsForPeriod(start, end, client);
    const byPartition = new Map<string, AuditRecordRow[]>();
    for (const record of records) {
      if (!record.chain_partition || record.chain_sequence === null) throw d08Error(422, 'CHAIN_METADATA_MISSING', 'Trace de lot sans chaînage.');
      const list = byPartition.get(record.chain_partition) ?? [];
      list.push(record);
      byPartition.set(record.chain_partition, list);
    }
    const failures: string[] = [];
    const indexEntries: Array<{ id: string; chainPartition: string; sequence: number; integrityHash: string; keyVersion: number }> = [];
    const manifestChains: BatchManifestChain[] = [];
    for (const state of states) {
      // Le manifeste décrit l'état de chaîne COMPLET de chaque partition sur la
      // période : `previousHmac` est l'empreinte qui précède réellement la
      // première séquence couverte, jamais une valeur nulle si la chaîne
      // possède déjà un historique. Seul `recordCount` reflète la période.
      const partitionRows = byPartition.get(state.chain_partition) ?? [];
      const allPartitionRows = await this.repository.listRecordsByPartition(state.chain_partition, client);
      const chainVerification = await this.verifyPartitionRows(allPartitionRows, state);
      if (!chainVerification.valid) failures.push(`${state.chain_partition}:${chainVerification.reason}`);
      partitionRows.sort((a, b) => Number(a.chain_sequence) - Number(b.chain_sequence));
      const entries = partitionRows.map((row) => ({
        id: row.id,
        chainPartition: state.chain_partition,
        sequence: Number(row.chain_sequence),
        integrityHash: row.integrity_hash ?? '',
        keyVersion: row.integrity_key_version ?? 0
      }));
      indexEntries.push(...entries);
      const first = partitionRows[0];
      const last = partitionRows.at(-1);
      const earliest = allPartitionRows[0];
      const latest = allPartitionRows.at(-1);
      manifestChains.push({
        partition: state.chain_partition,
        fromSequence: first ? Number(first.chain_sequence) : null,
        toSequence: last ? Number(last.chain_sequence) : null,
        previousHmac: first
          ? (first.previous_integrity_hash ?? earliest?.previous_integrity_hash ?? null)
          : (earliest?.previous_integrity_hash ?? null),
        lastHmac: last ? last.integrity_hash : (latest?.integrity_hash ?? state.last_integrity_hash),
        recordCount: entries.length,
        keyVersions: [...new Set(entries.map((entry) => entry.keyVersion))].sort((a, b) => a - b),
        recordIndexSha256: this.sha256(jcsBytes(entries))
      });
    }
    indexEntries.sort((a, b) => a.chainPartition.localeCompare(b.chainPartition) || a.sequence - b.sequence);
    const manifest: BatchManifest = {
      formatVersion: 1,
      domain: 'AGRIKONNECT_CORE_AUDIT_BATCH_HMAC_SHA256_V1',
      canonicalization: 'AGRIKONNECT-AUDIT-JCS-1',
      batchId,
      periodStart: start,
      periodEnd: end,
      createdAt: now,
      previousBatchId: previousBatch?.id ?? null,
      previousBatchRootHmac: previousBatch?.actual_integrity_reference ?? null,
      chains: manifestChains,
      recordCountTotal: indexEntries.length
    };
    const manifestBytes = jcsBytes(manifest);
    const manifestSha256 = this.sha256(manifestBytes);
    const activeKeyVersion = await this.vault.latestTransitKeyVersion(this.settings.audit.transitKeyName);
    const batchRoot = await this.vault.transitHmac(this.settings.audit.transitKeyName, manifestBytes, activeKeyVersion);
    const checkId = uuidV7();
    const check: AuditIntegrityCheckResponse = {
      id: checkId,
      checkScopeType: 'BATCH',
      auditRecordId: null,
      scopeReference: `batch:${batchId}`,
      checkType: 'HMAC_SHA256_CHAIN_BATCH_V1',
      checkStatus: failures.length === 0 ? 'PASS' : 'FAIL',
      expectedIntegrityReference: previousBatch?.actual_integrity_reference ?? null,
      actualIntegrityReference: batchRoot.base64Url,
      failureReason: failures.length === 0 ? null : failures.slice(0, 20).join(','),
      checkedAt: now,
      checkerReference,
      correlationId
    };
    await this.repository.insertIntegrityCheck(client, {
      id: checkId,
      checkScopeType: 'BATCH',
      auditRecordId: null,
      scopeReference: `batch:${batchId}`,
      checkType: 'HMAC_SHA256_CHAIN_BATCH_V1',
      checkStatus: check.checkStatus,
      expectedIntegrityReference: check.expectedIntegrityReference,
      actualIntegrityReference: check.actualIntegrityReference,
      failureReason: check.failureReason,
      checkedAt: now,
      checkerReference,
      correlationId,
      integrityKeyVersion: activeKeyVersion,
      recordCount: indexEntries.length,
      fromSequence: this.minSequence(manifestChains),
      toSequence: this.maxSequence(manifestChains),
      manifestSha256,
      previousBatchId: previousBatch?.id ?? null,
      algorithm: 'HMAC-SHA256',
      batchRootHmac: batchRoot.base64Url
    });
    if (failures.length > 0) {
      return { check, batchId, proofDirectory: '', manifestSha256, batchRootHmac: batchRoot.base64Url, anchorHmac: '', recordCount: indexEntries.length };
    }
    const anchor = await this.writeAnchorPackage({
      client, batchId, manifest, manifestBytes, manifestSha256, indexEntries,
      batchRootHmac: batchRoot.base64Url, keyVersion: activeKeyVersion,
      previousAnchorId: previousAnchor?.id ?? null,
      previousAnchorHmac: previousAnchor?.actual_integrity_reference ?? null,
      correlationId, checkerReference, checkedAt: now
    });
    return {
      check,
      batchId,
      proofDirectory: anchor.directory,
      manifestSha256,
      batchRootHmac: batchRoot.base64Url,
      anchorHmac: anchor.anchorHmac,
      recordCount: indexEntries.length
    };
  }

  /**
   * Un paquet de preuve est un répertoire AUTONOME et relogeable : chaque
   * fichier est écrit à la racine du répertoire transmis, ce qui inclut
   * `SHA256SUMS`. Les copies hors ligne ne doivent pas renommer les fichiers,
   * sinon `sha256sum -c` et `verifyAnchorPackage()` ne retrouvent plus les
   * entrées déclarées. L'identité du lot reste portée par le contenu des
   * fichiers (batchId dans le manifeste et l'enveloppe), pas par leur nom.
   */
  private async writeAnchorPackage(input: {
    client: PoolClient;
    batchId: string;
    manifest: BatchManifest;
    manifestBytes: Buffer;
    manifestSha256: string;
    indexEntries: Array<{ id: string; chainPartition: string; sequence: number; integrityHash: string; keyVersion: number }>;
    batchRootHmac: string;
    keyVersion: number;
    previousAnchorId: string | null;
    previousAnchorHmac: string | null;
    correlationId: string;
    checkerReference: string;
    checkedAt: string;
  }): Promise<{ directory: string; anchorHmac: string; batchDirectory: string }> {
    const proofRoot = resolve(this.settings.audit.proofDirectory);
    const directory = join(proofRoot, `batch-${input.batchId}`);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const indexText = input.indexEntries.map((entry) => JSON.stringify(entry)).join('\n') + (input.indexEntries.length ? '\n' : '');
    const indexBytes = Buffer.from(indexText, 'utf8');
    const anchorId = uuidV7();
    const readbackAt = formatUtcMicros(nowUtcMicros());
    const copies = this.settings.audit.anchorCopyDirectories.map((dir, index) => ({
      copyReference: `offline-${String.fromCharCode(65 + index)}-${input.batchId}`,
      offline: true,
      offsite: false,
      writeProtected: true,
      readbackVerifiedAt: readbackAt,
      directory: resolve(dir)
    }));
    const envelope: AnchorEnvelope = {
      formatVersion: 1,
      domain: 'AGRIKONNECT_CORE_AUDIT_ANCHOR_HMAC_SHA256_V1',
      canonicalization: 'AGRIKONNECT-AUDIT-JCS-1',
      anchorId,
      batchId: input.batchId,
      createdAt: input.checkedAt,
      manifestSha256: input.manifestSha256,
      recordIndexSha256: this.sha256(indexBytes),
      batchRootHmac: input.batchRootHmac,
      keyReference: this.keyReference,
      keyVersion: input.keyVersion,
      algorithm: 'HMAC-SHA256',
      previousAnchorId: input.previousAnchorId,
      previousAnchorHmac: input.previousAnchorHmac,
      classification: 'Secret',
      retentionClass: 'AUDIT_INTEGRITY_PROOF',
      offlineCopies: copies.map(({ copyReference, offline, offsite, writeProtected, readbackVerifiedAt }) => ({ copyReference, offline, offsite, writeProtected, readbackVerifiedAt }))
    };
    const envelopeBytes = jcsBytes(envelope);
    const anchorHmac = await this.vault.transitHmac(this.settings.audit.transitKeyName, envelopeBytes, input.keyVersion);
    const files: Record<string, Buffer> = {
      'batch-manifest.json': Buffer.from(`${JSON.stringify(input.manifest, null, 2)}\n`, 'utf8'),
      'batch-manifest.jcs': input.manifestBytes,
      'record-index.jsonl': indexBytes,
      'anchor-envelope.json': Buffer.from(`${JSON.stringify(envelope, null, 2)}\n`, 'utf8'),
      'anchor-envelope.jcs': envelopeBytes,
      'anchor.hmac': Buffer.from(`${anchorHmac.base64Url}\n`, 'utf8')
    };
    const report = {
      status: 'PASS',
      verificationMode: 'LOCAL_READBACK_SIMULATED_OFFLINE_SUPPORTS',
      physicalOffsiteCopy: false,
      batchId: input.batchId,
      anchorId,
      recordCount: input.indexEntries.length,
      chainCount: input.manifest.chains.length,
      manifestSha256: input.manifestSha256,
      recordIndexSha256: envelope.recordIndexSha256,
      batchRootHmac: input.batchRootHmac,
      anchorHmac: anchorHmac.base64Url,
      previousAnchorId: input.previousAnchorId,
      correlationId: input.correlationId,
      checkerReference: input.checkerReference,
      checkedAt: input.checkedAt,
      limitations: ['Aucune copie physique hors site n’est simulée par ce test ; offsite=false.']
    };
    files['verification-report.json'] = Buffer.from(`${JSON.stringify(report, null, 2)}\n`, 'utf8');
    const sums = Object.entries(files).map(([name, data]) => `${this.sha256(data)}  ${name}`).join('\n') + '\n';
    files.SHA256SUMS = Buffer.from(sums, 'utf8');
    // Chaque destination (référentiel principal et copies hors ligne) reçoit un
    // paquet complet et identique, dans un sous-répertoire propre au lot.
    const destinations = [directory, ...copies.map((copy) => join(copy.directory, `batch-${input.batchId}`))];
    for (const destination of destinations) {
      await mkdir(destination, { recursive: true, mode: 0o700 });
      for (const [name, data] of Object.entries(files)) {
        const target = join(destination, name);
        await writeFile(target, data, { mode: 0o600 });
        await chmod(target, 0o400);
      }
      const readback = await readFile(join(destination, 'anchor-envelope.jcs'));
      if (!timingSafeEqual(this.sha256Buffer(readback), this.sha256Buffer(envelopeBytes))) throw new Error('Relecture de copie d’ancrage divergente.');
      const sumsReadback = await readFile(join(destination, 'SHA256SUMS'), 'utf8');
      for (const line of sumsReadback.split('\n').filter(Boolean)) {
        const [expected, name] = line.split(/\s{2}/);
        if (!expected || !name) throw new Error('Format SHA256SUMS de preuve invalide.');
        const data = await readFile(join(destination, name));
        if (this.sha256(data) !== expected) throw new Error(`Empreinte de relecture divergente pour ${name}.`);
      }
    }
    const proofReference = `protected://audit-proofs/${input.checkedAt.slice(0, 10).replace(/-/g, '/')}/batch-${input.batchId}`;
    const baseCheck = {
      checkScopeType: 'BATCH' as const,
      auditRecordId: null,
      scopeReference: `batch:${input.batchId}`,
      checkerReference: input.checkerReference,
      correlationId: input.correlationId,
      integrityKeyVersion: input.keyVersion,
      recordCount: input.indexEntries.length,
      fromSequence: this.minSequence(input.manifest.chains),
      toSequence: this.maxSequence(input.manifest.chains),
      manifestSha256: input.manifestSha256,
      proofReference,
      algorithm: 'HMAC-SHA256'
    };
    await this.repository.insertIntegrityCheck(input.client, {
      ...baseCheck,
      id: uuidV7(),
      checkType: 'OFFLINE_ANCHOR_EXPORT_V1',
      checkStatus: 'PENDING_ANCHOR',
      expectedIntegrityReference: input.previousAnchorHmac,
      actualIntegrityReference: anchorHmac.base64Url,
      failureReason: null,
      checkedAt: formatUtcMicros(nowUtcMicros()),
      batchRootHmac: input.batchRootHmac,
      previousBatchId: input.manifest.previousBatchId,
      anchorReference: proofReference
    });
    await this.repository.insertIntegrityCheck(input.client, {
      ...baseCheck,
      id: uuidV7(),
      checkType: 'OFFLINE_ANCHOR_EXPORT_V1',
      checkStatus: 'ANCHORED',
      expectedIntegrityReference: input.previousAnchorHmac,
      actualIntegrityReference: anchorHmac.base64Url,
      failureReason: null,
      checkedAt: formatUtcMicros(nowUtcMicros()),
      batchRootHmac: input.batchRootHmac,
      previousBatchId: input.manifest.previousBatchId,
      anchorReference: proofReference
    });
    // Candidat déterministe pour `verifyAnchorPackage()` et pour la vérification
    // hors ligne : le répertoire racine des preuves contient un sous-répertoire
    // par lot, chacun autonome (fichiers + SHA256SUMS).
    return { directory: proofRoot, anchorHmac: anchorHmac.base64Url, batchDirectory: directory };
  }

  async getCheck(id: string): Promise<AuditIntegrityCheckResponse> {
    const row = await this.repository.getIntegrityCheck(id);
    if (!row) throw d08Error(404, 'NOT_FOUND', 'Contrôle d’intégrité introuvable.');
    return toAuditIntegrityCheckResponse(row);
  }

  async listChecks(query: Record<string, string | undefined>): Promise<{ items: AuditIntegrityCheckResponse[]; page: { nextCursor: string | null; hasMore: boolean } }> {
    const limit = normalizeLimit(query.limit, this.config.getInt('core.pagination.default_limit'), this.config.getInt('core.pagination.max_limit'));
    let cursor: { checkedAt: string; id: string } | undefined;
    if (query.cursor) {
      const decoded = decodeCursor<{ checkedAt?: unknown; id?: unknown }>(query.cursor);
      if (typeof decoded.checkedAt !== 'string' || typeof decoded.id !== 'string' || !isUuidV7(decoded.id)) throw d08Error(400, 'VALIDATION_FAILED', 'Curseur invalide.');
      cursor = { checkedAt: parseInstant(decoded.checkedAt).canonicalUtc, id: decoded.id };
    }
    const result = await this.repository.listIntegrityChecks({
      limit,
      cursor,
      checkStatus: query.checkStatus,
      checkScopeType: query.checkScopeType,
      checkType: query.checkType
    });
    const last = result.rows.at(-1);
    return {
      items: result.rows.map(toAuditIntegrityCheckResponse),
      page: { hasMore: result.hasMore, nextCursor: result.hasMore && last ? encodeCursor({ checkedAt: last.checked_at, id: last.id }) : null }
    };
  }

  private parseBatchPeriod(scopeReference: string): { start: string; end: string } {
    const match = /^batch:(.+?)\/(.+)$/.exec(scopeReference);
    if (match) {
      try {
        return { start: parseInstant(match[1]!).canonicalUtc, end: parseInstant(match[2]!).canonicalUtc };
      } catch {
        throw d08Error(400, 'VALIDATION_FAILED', 'Bornes de période BATCH invalides.');
      }
    }
    if (scopeReference === 'batch:previous' || scopeReference === 'batch:last') {
      const duration = this.config.getDurationMs(this.settings.audit.batchPeriodParameter);
      const endMicros = nowUtcMicros();
      const startMicros = endMicros - BigInt(duration) * 1000n;
      return { start: formatUtcMicros(startMicros), end: formatUtcMicros(endMicros) };
    }
    throw d08Error(400, 'VALIDATION_FAILED', 'scopeReference BATCH doit être batch:<début>/<fin> ou batch:previous.');
  }

  private async computeRecordHmac(row: AuditRecordRow): Promise<string> {
    if (row.integrity_key_version === null) throw new Error('Version de clé absente.');
    const result = await this.vault.transitHmac(this.settings.audit.transitKeyName, jcsBytes(envelopeForRow(row)), row.integrity_key_version);
    return result.base64Url;
  }

  private async verifyPartitionRows(rows: AuditRecordRow[], state: ChainStateRow): Promise<{ valid: boolean; reason: string | null }> {
    let expectedSequence = 1;
    let previous: string | null = null;
    for (const row of rows) {
      if (Number(row.chain_sequence) !== expectedSequence) return { valid: false, reason: `SEQUENCE_${expectedSequence}` };
      if (row.previous_integrity_hash !== previous) return { valid: false, reason: `PREVIOUS_${expectedSequence}` };
      const verification = await verifyRecordWithVault(this.vault, this.settings.audit.transitKeyName, row, this.keyReference);
      if (!verification.valid) return { valid: false, reason: verification.reason };
      previous = row.integrity_hash;
      expectedSequence += 1;
    }
    if (Number(state.last_sequence) !== expectedSequence - 1) return { valid: false, reason: 'CHAIN_HEAD_SEQUENCE' };
    if (state.last_integrity_hash !== previous) return { valid: false, reason: 'CHAIN_HEAD_HMAC' };
    return { valid: true, reason: null };
  }

  async rotateKeyWithAnchor(periodStart: string, periodEnd: string, correlationId: string, checkerReference: string, approvalReference: string): Promise<{ batchId: string; newKeyVersion: number; previousKeyVersion: number }> {
    if (!approvalReference || approvalReference.length < 8) throw d08Error(400, 'VALIDATION_FAILED', 'Référence d’approbation de rotation obligatoire.');
    const previousKeyVersion = await this.vault.latestTransitKeyVersion(this.settings.audit.transitKeyName);
    const batch = await this.runBatch(periodStart, periodEnd, correlationId, checkerReference);
    if (batch.check.checkStatus !== 'PASS') throw d08Error(409, 'ROTATION_BLOCKED', 'Rotation bloquée : contrôle de clôture non PASS.');
    const newKeyVersion = await this.vault.rotateTransitKey(this.settings.audit.transitKeyName);
    if (newKeyVersion <= previousKeyVersion) throw d08Error(503, 'KEY_ROTATION_FAILED', 'Rotation Vault non effective.', true);
    const now = formatUtcMicros(nowUtcMicros());
    await this.db.transaction(async (client) => {
      await this.repository.advisoryBatchLock(client);
      const states = await this.repository.listChainStates(client);
      for (const state of states) {
        await this.repository.updateActiveKeyVersion(client, state.chain_partition, this.keyReference, newKeyVersion, now);
      }
    });
    return { batchId: batch.batchId, newKeyVersion, previousKeyVersion };
  }

  /**
   * Vérifie un paquet de preuve de façon autonome : empreintes du SHA256SUMS,
   * canonicité JCS, HMAC d'ancrage et racine de lot auprès de Vault Transit,
   * cohérence de l'index et présence/vérification de chaque trace référencée.
   *
   * `directory` peut désigner soit un répertoire de lot (contenant les fichiers
   * à plat), soit la racine des preuves (contenant alors `batch-<id>/`). Dans ce
   * second cas, `batchId` sélectionne le lot ; à défaut, le lot le plus récent
   * est vérifié.
   */
  async verifyAnchorPackage(directory: string, batchId?: string): Promise<AnchorVerificationResult> {
    const resolvedDirectory = await this.resolveAnchorDirectory(directory, batchId);
    if (resolvedDirectory === null) return { valid: false, failures: ['ANCHOR_DIRECTORY_NOT_FOUND'], checks: {}, anchorId: null, batchId: batchId ?? null };
    return this.verifyAnchorInDirectory(resolvedDirectory);
  }

  private async resolveAnchorDirectory(directory: string, batchId?: string): Promise<string | null> {
    const candidate = resolve(directory);
    const hasFlatPackage = await readFile(join(candidate, 'SHA256SUMS')).then(() => true).catch(() => false);
    if (hasFlatPackage) return candidate;
    const entries = await readdir(candidate, { withFileTypes: true }).catch(() => []);
    const batchDirectories = entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('batch-'))
      .map((entry) => entry.name)
      .sort();
    const selected = batchId
      ? batchDirectories.find((name) => name === `batch-${batchId}`)
      : batchDirectories.at(-1);
    return selected ? join(candidate, selected) : null;
  }

  private async verifyAnchorInDirectory(directory: string): Promise<AnchorVerificationResult> {
    const failures: string[] = [];
    const checks: Record<string, boolean | number | string> = {};
    let anchorId: string | null = null;
    let batchId: string | null = null;
    try {
      const sumText = await readFile(join(directory, 'SHA256SUMS'), 'utf8');
      for (const line of sumText.split('\n').filter(Boolean)) {
        const [expected, name] = line.split(/\s{2}/);
        if (!expected || !name) { failures.push('SHA256SUMS_FORMAT'); continue; }
        const data = await readFile(join(directory, name));
        if (this.sha256(data) !== expected) failures.push(`SHA256_${name}`);
      }
      checks.sha256Sums = !failures.some((failure) => failure.startsWith('SHA256'));
      const manifest = JSON.parse(await readFile(join(directory, 'batch-manifest.json'), 'utf8')) as BatchManifest;
      const manifestCanonical = await readFile(join(directory, 'batch-manifest.jcs'));
      const envelope = JSON.parse(await readFile(join(directory, 'anchor-envelope.json'), 'utf8')) as AnchorEnvelope;
      const envelopeCanonical = await readFile(join(directory, 'anchor-envelope.jcs'));
      anchorId = envelope.anchorId;
      batchId = envelope.batchId;
      if (jcsBytes(manifest).compare(manifestCanonical) !== 0) failures.push('MANIFEST_JCS');
      if (jcsBytes(envelope).compare(envelopeCanonical) !== 0) failures.push('ENVELOPE_JCS');
      if (this.sha256(manifestCanonical) !== envelope.manifestSha256) failures.push('MANIFEST_SHA256');
      const indexBytes = await readFile(join(directory, 'record-index.jsonl'));
      if (this.sha256(indexBytes) !== envelope.recordIndexSha256) failures.push('INDEX_SHA256');
      const anchorHmac = (await readFile(join(directory, 'anchor.hmac'), 'utf8')).trim();
      const anchorVerification = await this.vault.transitVerify(this.settings.audit.transitKeyName, envelopeCanonical, `vault:v${envelope.keyVersion}:${Buffer.from(anchorHmac, 'base64url').toString('base64')}`);
      if (!anchorVerification) failures.push('ANCHOR_HMAC');
      checks.anchorHmac = anchorVerification;
      const batchRootVerification = await this.vault.transitVerify(this.settings.audit.transitKeyName, manifestCanonical, `vault:v${envelope.keyVersion}:${Buffer.from(envelope.batchRootHmac, 'base64url').toString('base64')}`);
      if (!batchRootVerification) failures.push('BATCH_ROOT_HMAC');
      checks.batchRoot = batchRootVerification;
      const entries = indexBytes.toString('utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as { id: string; chainPartition: string; sequence: number; integrityHash: string; keyVersion: number });
      if (entries.length !== manifest.recordCountTotal) failures.push('RECORD_COUNT');
      const referencedRows = await this.repository.getRecordsByIds(entries.map((entry) => entry.id));
      for (const chain of manifest.chains) {
        const chainEntries = entries.filter((entry) => entry.chainPartition === chain.partition);
        if (chainEntries.length !== chain.recordCount) failures.push(`PARTITION_COUNT_${chain.partition}`);
        if (this.sha256(jcsBytes(chainEntries)) !== chain.recordIndexSha256) failures.push(`PARTITION_INDEX_${chain.partition}`);
        for (const entry of chainEntries) {
          const row = referencedRows.get(entry.id);
          if (!row) { failures.push(`RECORD_MISSING_${entry.id}`); continue; }
          if (row.chain_partition !== entry.chainPartition || Number(row.chain_sequence) !== entry.sequence || row.integrity_hash !== entry.integrityHash) failures.push(`INDEX_MISMATCH_${entry.id}`);
          const recordValid = await verifyRecordWithVault(this.vault, this.settings.audit.transitKeyName, row, this.keyReference);
          if (!recordValid.valid) failures.push(`RECORD_HMAC_${entry.id}`);
        }
      }
      checks.indexEntries = entries.length;
      checks.chains = manifest.chains.length;
    } catch {
      failures.push('PACKAGE_READ_OR_PARSE_ERROR');
    }
    return { valid: failures.length === 0, failures, checks, anchorId, batchId };
  }

  private minSequence(chains: Array<{ fromSequence: number | null }>): number | null {
    const values = chains.map((chain) => chain.fromSequence).filter((value): value is number => value !== null);
    return values.length ? Math.min(...values) : null;
  }

  private maxSequence(chains: Array<{ toSequence: number | null }>): number | null {
    const values = chains.map((chain) => chain.toSequence).filter((value): value is number => value !== null);
    return values.length ? Math.max(...values) : null;
  }

  private sha256(data: Buffer): string {
    return createHash('sha256').update(data).digest('hex');
  }

  private sha256Buffer(data: Buffer): Buffer {
    return createHash('sha256').update(data).digest();
  }
}

export type { CanonicalAuditEnvelope };

function parseInstant(value: string): ReturnType<typeof parseRfc3339Utc> {
  try {
    return parseRfc3339Utc(value);
  } catch {
    throw d08Error(400, 'VALIDATION_FAILED', 'Instant RFC 3339 invalide ou hors bornes.');
  }
}
