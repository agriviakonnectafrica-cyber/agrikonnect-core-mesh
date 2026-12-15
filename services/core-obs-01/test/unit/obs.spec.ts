import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { requireIdempotencyKey, requireUuidV7 } from '../../src/http/http.decorators';
import { SOURCE_CORE_MESH, verifyHmacEqual } from '../../src/audit/audit.service';
import { envelopeForRow, toAuditRecordResponse } from '../../src/audit/audit.repository';
import { AuditRecordRow } from '../../src/audit/audit.types';
import { DomainError, uuidV7 } from '@agrikonnect/core-common';

function row(overrides: Partial<AuditRecordRow> = {}): AuditRecordRow {
  return {
    id: uuidV7(),
    audit_event_code: 'core.audit.test.recorded',
    event_version: '1.0.0',
    source_service_code: 'CORE-MDM-01',
    source_system_code: 'AGRIKONNECT-CORE-MESH-UNIT',
    actor_type: 'TECHNICAL_TEST',
    actor_reference: 'actor-unit-001',
    action_code: 'RECORD_TEST',
    resource_type: 'SYNTHETIC_RESOURCE',
    resource_reference: 'resource-unit-001',
    result: 'SUCCESS',
    reason_code: null,
    correlation_id: randomUUID(),
    causation_id: null,
    event_data: { source: 'unit', secret: 'must-not-be-returned' },
    occurred_at: '2026-12-08T20:00:00.000000Z',
    recorded_at: '2026-12-08T20:00:00.000001Z',
    integrity_hash: 'abc',
    chain_partition: 'CORE-MDM-01',
    chain_sequence: 7,
    previous_integrity_hash: null,
    integrity_algorithm: 'HMAC-SHA256',
    canonicalization_version: 'AGRIKONNECT-AUDIT-JCS-1',
    integrity_key_reference: 'agrikonnect-test/audit/hmac',
    integrity_key_version: 3,
    anchored_at: null,
    ...overrides
  };
}

describe('CORE-OBS-01 — garde-fous HTTP', () => {
  it('exige un UUIDv7 minuscule pour les identifiants de ressource', () => {
    const id = uuidV7();
    expect(requireUuidV7(id)).toBe(id);
    expect(() => requireUuidV7(id.toUpperCase())).toThrow(/UUIDv7/);
    expect(() => requireUuidV7(randomUUID())).toThrow(/UUIDv7/);
    expect(() => requireUuidV7('')).toThrow(/UUIDv7/);
  });

  it('produit des refus D08 typés et non rétentifs', () => {
    try {
      requireUuidV7('pas-un-uuid');
      throw new Error('refus attendu');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      const domain = error as DomainError;
      expect(domain.statusCode).toBe(400);
      expect(domain.code).toBe('VALIDATION_FAILED');
      expect(domain.retryable).toBe(false);
    }
  });

  it('exige une clé d’idempotence non vide bornée à 255 caractères', () => {
    const key = 'idem-0123456789abcdef0123456789abcdef';
    expect(requireIdempotencyKey(key)).toBe(key);
    expect(requireIdempotencyKey('a'.repeat(255))).toHaveLength(255);
    expect(() => requireIdempotencyKey(undefined)).toThrow(/Idempotency-Key/);
    expect(() => requireIdempotencyKey('')).toThrow(/Idempotency-Key/);
    expect(() => requireIdempotencyKey('a'.repeat(256))).toThrow(/Idempotency-Key/);
  });
});

describe('CORE-OBS-01 — vérification HMAC', () => {
  it('compare sans court-circuit deux empreintes base64url', () => {
    const a = Buffer.from('empreinte-de-test-0001').toString('base64url');
    const b = Buffer.from('empreinte-de-test-0002').toString('base64url');
    expect(verifyHmacEqual(a, a)).toBe(true);
    expect(verifyHmacEqual(a, b)).toBe(false);
    expect(verifyHmacEqual(a, a.slice(0, -1))).toBe(false);
    expect(verifyHmacEqual('', '')).toBe(true);
  });
});

describe('CORE-OBS-01 — enveloppe canonique de traçabilité', () => {
  it('construit une enveloppe stable et refuse une trace non chaînée', () => {
    const source = row();
    const envelope = envelopeForRow(source);
    expect(envelope.domain).toBe('AGRIKONNECT_CORE_AUDIT_RECORD_HMAC_SHA256_V1');
    expect(envelope.canonicalization).toBe('AGRIKONNECT-AUDIT-JCS-1');
    expect(envelope.chain).toEqual({
      partition: 'CORE-MDM-01',
      sequence: 7,
      previousHmac: null,
      keyReference: 'agrikonnect-test/audit/hmac',
      keyVersion: 3,
      algorithm: 'HMAC-SHA256'
    });
    expect(envelope.record.id).toBe(source.id);
    expect(envelope.record.occurredAt).toBe(source.occurred_at);
    expect(envelope.record.recordedAt).toBe(source.recorded_at);
    expect(() => envelopeForRow(row({ chain_sequence: null }))).toThrow(/chaînage/);
    expect(() => envelopeForRow(row({ integrity_key_version: null }))).toThrow(/chaînage/);
    expect(() => envelopeForRow(row({ chain_partition: null }))).toThrow(/chaînage/);
  });

  it('ne divulgue jamais eventData dans la réponse publique par défaut', () => {
    const source = row();
    const response = toAuditRecordResponse(source);
    expect(response).not.toHaveProperty('eventData');
    expect(JSON.stringify(response)).not.toContain('must-not-be-returned');
    expect(response.integrityHash).toBe('abc');
    expect(response.id).toBe(source.id);
    expect(toAuditRecordResponse(source, true).eventData).toEqual(source.event_data);
  });
});

describe('CORE-OBS-01 — contrat OpenAPI local', () => {
  it('couvre les six chemins exposés sous /api/v1 et le format d’erreur D08', () => {
    const text = readFileSync(resolve(__dirname, '../../core-obs-01.openapi.yaml'), 'utf8');
    for (const path of [
      '/api/v1/audit-records',
      '/api/v1/audit-records/{id}',
      '/api/v1/audit-records/{id}/contexts',
      '/api/v1/audit-contexts/{id}',
      '/api/v1/audit-integrity-checks',
      '/api/v1/audit-integrity-checks/{id}'
    ]) {
      expect(text).toContain(path);
    }
    expect(text).toMatch(/D08/);
    expect(text).toMatch(/correlationId/);
    expect(text).toMatch(/idempotency/i);
  });
});

describe('CORE-OBS-01 — périmètre des services émetteurs', () => {
  it('accepte les six composants CORE-MESH, dont COMP-05 CORE-COM-01', () => {
    for (const code of ['CORE-OBS-01', 'CORE-MDM-02', 'CORE-EVT-02', 'CORE-PAY-01', 'CORE-COM-01', 'CORE-INT-01']) {
      expect(SOURCE_CORE_MESH.test(code)).toBe(true);
    }
  });
  it('refuse tout code hors périmètre', () => {
    for (const code of ['CORE-XYZ-01', 'core-com-01', 'CORE-COM-1', 'CORE-COM-01x', 'V1-BACKEND']) {
      expect(SOURCE_CORE_MESH.test(code)).toBe(false);
    }
  });
});
