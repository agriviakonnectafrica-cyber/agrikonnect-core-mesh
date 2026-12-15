import {
  assertCodeVersionCoherence, classifyVersionChange, compareSemVer, EVENT_CODE_PATTERN,
  parseEventCode, parseSemVer, SEMVER_PATTERN
} from '../../src/domain/event-naming';

/** Les erreurs D08 portent un `code` stable : c'est LUI qu'on vérifie, pas le message. */
function errorCodeOf(operation: () => unknown): string | undefined {
  try {
    operation();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

/**
 * Nommage canonique `domain.entity.action.vN` et versionnement SemVer (D01..D04 / RES-15).
 * Ces règles sont la PREMIÈRE barrière du registre : un type mal nommé n'entre jamais en base.
 */
describe('Nommage canonique domain.entity.action.vN (D01/D02)', () => {
  it('accepte les 10 types du catalogue Phase 4', () => {
    const catalogue = [
      'event.definition.created.v1',
      'event.schema_version.created.v1',
      'event.schema_version.validated.v1',
      'event.schema_version.published.v1',
      'event.schema_version.deprecated.v1',
      'event.schema_version.retired.v1',
      'event.producer_registration.registered.v1',
      'event.producer_registration.revoked.v1',
      'event.consumer_registration.registered.v1',
      'event.consumer_registration.revoked.v1'
    ];
    for (const code of catalogue) {
      expect(EVENT_CODE_PATTERN.test(code)).toBe(true);
      expect(parseEventCode(code).major).toBe(1);
    }
  });

  it('segmenterestitue domain / entity / action', () => {
    expect(parseEventCode('payment.operation.requested.v2').segments)
      .toEqual(['payment', 'operation', 'requested']);
  });

  it('refuse un suffixe de version absent ou mal formé (400/422)', () => {
    for (const invalid of [
      'event.definition.created',        // pas de suffixe vN
      'event.definition.created.v0',     // v0 interdit
      'event.definition.created.V1',     // majuscule
      'event.definition.created.1',      // pas de préfixe v
      'event.definition',                // trop court
      'event.definition.created.v1.2',   // segments en trop
      'Event.Definition.Created.v1'      // casse
    ]) {
      expect(EVENT_CODE_PATTERN.test(invalid)).toBe(false);
      expect(errorCodeOf(() => parseEventCode(invalid))).toBe('EVENT_CODE_INVALID');
    }
  });

  it('refuse un code non textuel ou démesuré', () => {
    expect(errorCodeOf(() => parseEventCode(42 as unknown as string))).toBe('EVENT_CODE_INVALID');
    expect(errorCodeOf(() => parseEventCode(`a.b.c.v1${'x'.repeat(300)}`))).toBe('EVENT_CODE_INVALID');
  });
});

describe('SemVer strict MAJOR.MINOR.PATCH (D03)', () => {
  it('accepte les versions publiables', () => {
    for (const version of ['0.1.0', '1.0.0', '1.1.0', '2.0.0', '10.20.30']) {
      expect(SEMVER_PATTERN.test(version)).toBe(true);
    }
    expect(parseSemVer('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 });
  });

  it('refuse préfixe v, pré-release, build et zéros de tête', () => {
    for (const invalid of ['v1.0.0', '1.0', '1.0.0.0', '1.0.0-rc.1', '1.0.0+build', '01.0.0', '1.0.0 ']) {
      expect(SEMVER_PATTERN.test(invalid)).toBe(false);
      expect(errorCodeOf(() => parseSemVer(invalid))).toBe('SCHEMA_VERSION_INVALID');
    }
  });

  it('compare correctement deux versions', () => {
    expect(compareSemVer('1.0.0', '1.0.1')).toBeLessThan(0);
    expect(compareSemVer('1.2.0', '1.10.0')).toBeLessThan(0); // comparaison NUMÉRIQUE, pas lexicale
    expect(compareSemVer('2.0.0', '1.99.99')).toBeGreaterThan(0);
    expect(compareSemVer('1.0.0', '1.0.0')).toBe(0);
  });

  it('classe la nature du changement (patch / mineure / majeure)', () => {
    expect(classifyVersionChange('1.0.0', '1.0.1')).toBe('PATCH');
    expect(classifyVersionChange('1.0.0', '1.1.0')).toBe('MINOR');
    expect(classifyVersionChange('1.0.0', '2.0.0')).toBe('MAJOR');
  });
});

describe('Cohérence code ↔ version (D02)', () => {
  it('accepte une version dont le MAJOR égale le suffixe du code', () => {
    expect(assertCodeVersionCoherence('event.definition.created.v1', '1.0.0')).toEqual({ major: 1, minor: 0, patch: 0 });
    expect(assertCodeVersionCoherence('event.definition.created.v2', '2.3.4')).toEqual({ major: 2, minor: 3, patch: 4 });
  });

  it('refuse une version MAJOR incompatible avec le type', () => {
    expect(errorCodeOf(() => assertCodeVersionCoherence('event.definition.created.v1', '2.0.0')))
      .toBe('SCHEMA_VERSION_MAJOR_MISMATCH');
    expect(() => assertCodeVersionCoherence('event.definition.created.v1', '1.0.0'))
      .not.toThrow();
  });
});
