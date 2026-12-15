import { join } from 'node:path';
import { INFRA } from '../chemins';
import { MappingPolicy } from '../../src/domain/mapping-policy';

/**
 * Politiques CORE-MDM-02 — dérivées du catalogue des 81 paramètres externes.
 * Le `ExternalConfigService` est remplacé par une **table de valeurs issue du
 * catalogue réel** (`infra/config/81-parameters.json`), pas par un mock
 * d'infrastructure : les bornes testées sont celles approuvées.
 */
const CATALOG = JSON.parse(require('node:fs').readFileSync(
  join(INFRA, 'config/81-parameters.json'), 'utf8'
)) as { parameters: Array<{ key: string; value: string }> };

const VALUES = new Map(CATALOG.parameters.map((entry) => [entry.key, entry.value]));

function stubConfig() {
  return {
    get: (key: string) => {
      const value = VALUES.get(key);
      if (value === undefined) throw new Error(`paramètre absent : ${key}`);
      return value;
    },
    getInt(key: string): number {
      const value = this.get(key);
      if (!/^-?\d+$/.test(value)) throw new Error(`entier invalide : ${key}`);
      return Number(value);
    },
    getDurationMs: (_key: string) => 15 * 60 * 1000
  };
}

const policy = new MappingPolicy(stubConfig() as never);

describe('MappingPolicy — paramètres externes', () => {
  it('lit core.mdm2.conflict_target (5 jours ouvrés) sans valeur codée en dur', () => {
    expect(policy.conflictTargetBusinessDays).toBe(5);
  });

  it('lit les bornes d\'import D14 (lignes et octets)', () => {
    expect(policy.importMaxRows).toBe(50_000);
    expect(policy.importMaxBytes).toBe(26_214_400);
    expect(policy.maxIdentifierLength).toBe(26_214_400);
  });

  it('lit la pagination RES-10 (défaut et borne)', () => {
    expect(policy.paginationDefaults).toEqual({ defaultLimit: 50, maxLimit: 200 });
  });

  it('expose les budgets SLO de lecture/écriture', () => {
    expect(policy.slo.readP95Ms).toBeGreaterThan(0);
    expect(policy.slo.writeP95Ms).toBeGreaterThan(0);
  });

  it('propage le TTL de cache externe (core.mdm.cache_ttl)', () => {
    expect(policy.cacheTtlMs).toBe(900_000);
  });
});

describe('MappingPolicy — catalogues fermés', () => {
  it('accepte les 7 types d\'identifiant du modèle', () => {
    for (const type of ['UUID', 'LOCAL_TEMP_ID', 'EXTERNAL_CODE', 'PHONE', 'EMAIL', 'NATIONAL_ID', 'CUSTOM']) {
      expect(policy.assertIdentifierType(type)).toBe(type);
    }
  });

  it('refuse un type inconnu (422)', () => {
    expect(() => policy.assertIdentifierType('PASSPORT')).toThrow(expect.objectContaining({ statusCode: 422 }));
  });

  it('accepte les 4 méthodes approuvées et refuse le reste', () => {
    for (const method of ['MANUAL', 'IMPORT', 'EXTERNAL_SYSTEM', 'MIGRATION']) {
      expect(policy.assertMappingMethod(method)).toBe(method);
    }
    expect(() => policy.assertMappingMethod('GUESS')).toThrow();
  });

  it('accepte les 5 types de validation et refuse le reste', () => {
    for (const type of ['IDENTITY_CHECK', 'SOURCE_VERIFICATION', 'TARGET_VERIFICATION', 'MANUAL_REVIEW', 'PERIODIC_REVIEW']) {
      expect(policy.assertValidationType(type)).toBe(type);
    }
    expect(() => policy.assertValidationType('AUTO')).toThrow();
  });

  it('valide le motif contractuel de confidenceScore', () => {
    for (const value of ['0', '1', '0.5', '1.0000', '0.0001']) expect(policy.assertConfidence(value)).toBe(value);
    for (const value of ['1.5', '-0.1', '0.00001', 'abc']) {
      expect(() => policy.assertConfidence(value)).toThrow(expect.objectContaining({ statusCode: 422 }));
    }
    expect(policy.assertConfidence(null)).toBeNull();
    expect(policy.assertConfidence(undefined)).toBeNull();
  });
});

describe('MappingPolicy — normalisation D02/D11', () => {
  it('UUID : trim + minuscules, forme canonique vérifiée', () => {
    expect(policy.normalizeIdentifier('  018F0F2E-7C1A-7005-8023-000000001005 ', 'UUID'))
      .toBe('018f0f2e-7c1a-7005-8023-000000001005');
  });

  it('UUID non canonique refusé (422)', () => {
    expect(() => policy.normalizeIdentifier('not-a-uuid', 'UUID')).toThrow(expect.objectContaining({ statusCode: 422 }));
  });

  it('LOCAL_TEMP_ID : trim + minuscules (insensible à la casse, D11)', () => {
    expect(policy.normalizeIdentifier('  Temp-42 ', 'LOCAL_TEMP_ID')).toBe('temp-42');
  });

  it('CUSTOM : conserve la casse, applique NFC et le trim', () => {
    expect(policy.normalizeIdentifier('  Café-01 ', 'CUSTOM')).toBe('Café-01'.normalize('NFC'));
  });

  it('PHONE/EMAIL/EXTERNAL_CODE : insensibles à la casse', () => {
    expect(policy.normalizeIdentifier('AB-77', 'EXTERNAL_CODE')).toBe('ab-77');
    expect(policy.normalizeIdentifier('A@B.TN', 'EMAIL')).toBe('a@b.tn');
    expect(policy.normalizeIdentifier(' +216 20 ', 'PHONE')).toBe('+216 20');
  });

  it('valeur vide après normalisation refusée', () => {
    expect(() => policy.normalizeIdentifier('   ', 'CUSTOM')).toThrow(expect.objectContaining({ statusCode: 422 }));
  });

  it('normalisation par namespace : le type est celui du namespace (D06)', () => {
    expect(() => policy.normalizeForNamespace('ABC', 'UUID')).toThrow();
    expect(policy.normalizeForNamespace('ABC', 'EXTERNAL_CODE')).toBe('abc');
  });
});

describe('MappingPolicy — politique de partage de cible (D04)', () => {
  it('sans politique : partage refusé (défaut sûr)', () => {
    expect(policy.allowsSharedTarget(null)).toBe(false);
    expect(policy.allowsSharedTarget(undefined)).toBe(false);
    expect(policy.allowsSharedTarget('')).toBe(false);
  });

  it('SHARED_TARGET=true autorise explicitement le partage', () => {
    expect(policy.allowsSharedTarget('SHARED_TARGET=true')).toBe(true);
    expect(policy.allowsSharedTarget('X=1;SHARED_TARGET=true;Y=2')).toBe(true);
  });

  it('toute autre valeur reste un refus', () => {
    expect(policy.allowsSharedTarget('SHARED_TARGET=false')).toBe(false);
    expect(policy.allowsSharedTarget('SHARED_TARGET=oui')).toBe(false);
  });
});

describe('MappingPolicy — garde-fou de validationResult', () => {
  it('accepte null et un petit objet', () => {
    expect(() => policy.assertValidationResult(null)).not.toThrow();
    expect(() => policy.assertValidationResult({ source: 'CALL', result: 'MATCH' })).not.toThrow();
  });

  it('refuse un objet au-delà de 16 Kio', () => {
    const big = { blob: 'x'.repeat(17_000) };
    expect(() => policy.assertValidationResult(big)).toThrow(expect.objectContaining({ statusCode: 422 }));
  });
});
