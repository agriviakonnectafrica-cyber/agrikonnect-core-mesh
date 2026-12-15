import { DomainError, d08Error } from '@agrikonnect/core-common';
import {
  CONTENT_FROZEN_STATUSES, IRREVERSIBLE_TARGETS, SOD_ROLES, VERSION_TRANSITIONS,
  assertContentMutable, assertSeparationOfDuties, assertTransition, assertValidatable, canTransition, sodAppliesTo
} from '../../src/version/version-state';
import { VersionStatus } from '../../src/domain/reference.types';

describe('Machine d\'états de version — MDM-01-D04', () => {
  it('déclare exactement les transitions contrôlées du cycle de vie', () => {
    expect(VERSION_TRANSITIONS).toEqual({
      DRAFT: ['VALIDATED'],
      VALIDATED: ['PUBLISHED', 'DRAFT'],
      PUBLISHED: ['DEPRECATED'],
      DEPRECATED: ['RETIRED'],
      RETIRED: []
    });
    expect(IRREVERSIBLE_TARGETS).toEqual(['PUBLISHED', 'DEPRECATED', 'RETIRED']);
    expect(CONTENT_FROZEN_STATUSES).toEqual(['PUBLISHED', 'DEPRECATED', 'RETIRED']);
  });

  it.each<[VersionStatus, VersionStatus]>([
    ['DRAFT', 'VALIDATED'],
    ['VALIDATED', 'PUBLISHED'],
    ['VALIDATED', 'DRAFT'],
    ['PUBLISHED', 'DEPRECATED'],
    ['DEPRECATED', 'RETIRED']
  ])('accepte %s → %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
    expect(() => assertTransition(from, to)).not.toThrow();
  });

  it.each<[VersionStatus, VersionStatus]>([
    ['DRAFT', 'PUBLISHED'], ['DRAFT', 'DEPRECATED'], ['DRAFT', 'RETIRED'],
    ['VALIDATED', 'DEPRECATED'], ['VALIDATED', 'RETIRED'],
    ['PUBLISHED', 'RETIRED'], ['PUBLISHED', 'DRAFT'], ['PUBLISHED', 'VALIDATED'],
    ['DEPRECATED', 'PUBLISHED'], ['DEPRECATED', 'DRAFT'],
    ['RETIRED', 'PUBLISHED'], ['RETIRED', 'DEPRECATED'], ['RETIRED', 'DRAFT']
  ])('refuse %s → %s avec INVALID_VERSION_TRANSITION', (from, to) => {
    expect(canTransition(from, to)).toBe(false);
    try {
      assertTransition(from, to);
      throw new Error('transition acceptée à tort');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).code).toBe('INVALID_VERSION_TRANSITION');
      expect((error as DomainError).statusCode).toBe(409);
    }
  });

  it('refuse une transition sans effet et un état attendu divergent', () => {
    expect(() => assertTransition('DRAFT', 'DRAFT')).toThrow(expect.objectContaining({ code: 'VERSION_STATE_CONFLICT' }));
    expect(() => assertTransition('DRAFT', 'VALIDATED', 'VALIDATED')).toThrow(expect.objectContaining({ code: 'VERSION_STATE_CONFLICT' }));
    expect(() => assertTransition('DRAFT', 'VALIDATED', 'DRAFT')).not.toThrow();
  });

  it('expose un message explicite pour les états terminaux', () => {
    try {
      assertTransition('RETIRED', 'PUBLISHED');
    } catch (error) {
      expect((error as DomainError).message).toContain('état terminal');
    }
  });

  it('interdit la mutation de contenu dès la publication', () => {
    expect(() => assertContentMutable('DRAFT', 'édition')).not.toThrow();
    expect(() => assertContentMutable('VALIDATED', 'édition')).not.toThrow();
    for (const status of ['PUBLISHED', 'DEPRECATED', 'RETIRED'] as VersionStatus[]) {
      expect(() => assertContentMutable(status, 'édition')).toThrow(expect.objectContaining({ code: 'VERSION_IMMUTABLE' }));
    }
  });

  it('refuse la validation d\'une version vide ou non DRAFT', () => {
    expect(() => assertValidatable('DRAFT', 0)).toThrow(expect.objectContaining({ code: 'VERSION_EMPTY' }));
    expect(() => assertValidatable('DRAFT', 1)).not.toThrow();
    expect(() => assertValidatable('PUBLISHED', 3)).toThrow(expect.objectContaining({ code: 'VERSION_STATE_CONFLICT' }));
  });
});

describe('Séparation des tâches — MDM-01-D13 / RES-14 / D19', () => {
  it('attribue un rôle distinct à chaque étape', () => {
    expect(SOD_ROLES).toEqual({ DRAFT: 'Editor', VALIDATED: 'Validator', PUBLISHED: 'Publisher', DEPRECATED: 'Publisher', RETIRED: 'None' });
  });

  it('interdit à l\'auteur d\'une modification de valider sa propre version', () => {
    expect(() => assertSeparationOfDuties('VALIDATED', 'actor-editor', [{ status: 'DRAFT', actor: 'actor-editor' }]))
      .toThrow(expect.objectContaining({ code: 'SOD_VIOLATION', statusCode: 409 }));
  });

  it('interdit au validateur de publier ce qu\'il a validé (MDM-01-D05)', () => {
    expect(() => assertSeparationOfDuties('PUBLISHED', 'actor-validator', [{ status: 'VALIDATED', actor: 'actor-validator' }]))
      .toThrow(expect.objectContaining({ code: 'SOD_VIOLATION' }));
  });

  it('interdit au publicateur de publier du contenu qu\'il a lui-même rédigé', () => {
    expect(() => assertSeparationOfDuties('PUBLISHED', 'actor-publisher', [{ status: 'DRAFT', actor: 'actor-publisher' }]))
      .toThrow(expect.objectContaining({ code: 'SOD_VIOLATION' }));
  });

  it('n\'impose PAS de contrainte d\'auteur sur dépréciation et retrait (gestion de cycle de vie)', () => {
    expect(sodAppliesTo('DEPRECATED')).toBe(false);
    expect(sodAppliesTo('RETIRED')).toBe(false);
    expect(() => assertSeparationOfDuties('DEPRECATED', 'actor-publisher', [{ status: 'PUBLISHED', actor: 'actor-publisher' }])).not.toThrow();
    expect(() => assertSeparationOfDuties('RETIRED', 'actor-publisher', [{ status: 'DEPRECATED', actor: 'actor-publisher' }])).not.toThrow();
  });

  it('accepte des acteurs distincts à chaque étape', () => {
    expect(() => assertSeparationOfDuties('VALIDATED', 'validator-1', [{ status: 'DRAFT', actor: 'editor-1' }])).not.toThrow();
    expect(() => assertSeparationOfDuties('PUBLISHED', 'publisher-1', [
      { status: 'DRAFT', actor: 'editor-1' }, { status: 'VALIDATED', actor: 'validator-1' }
    ])).not.toThrow();
  });

  it('accepte une première transition sans antécédent', () => {
    expect(() => assertSeparationOfDuties('VALIDATED', 'any', [])).not.toThrow();
    expect(() => assertSeparationOfDuties('PUBLISHED', 'any', [])).not.toThrow();
  });

  it('D08 : l\'erreur métier porte un statut, un code stable et un message borné', () => {
    const error = d08Error(409, 'SOD_VIOLATION', 'Séparation des tâches violée.');
    expect(error).toBeInstanceOf(DomainError);
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe('SOD_VIOLATION');
    expect(error.retryable).toBe(false);
    expect(error.message.length).toBeLessThanOrEqual(500);
  });
});
