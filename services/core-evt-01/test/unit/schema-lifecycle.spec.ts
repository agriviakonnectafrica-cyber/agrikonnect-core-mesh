import { d08Error } from '@agrikonnect/core-common';
import { EVENT_STATUSES, EVENT_TRANSITIONS, IMMUTABLE_STATUSES } from '../../src/domain/event.types';
import {
  assertContentMutable, assertSegregationOfDuties, assertTransition, LifecycleError, lifecycleToD08,
  violatesSegregationOfDuties
} from '../../src/lifecycle/schema-state';
import { metaValidateSchema, JSON_SCHEMA_DIALECT } from '../../src/domain/schema-meta';

/**
 * Machine d'états et séparation des tâches (D05..D08).
 *
 * Le cycle est strictement linéaire : DRAFT → VALIDATED → PUBLISHED →
 * DEPRECATED → RETIRED. Aucun raccourci, aucune remontée, aucun retour arrière.
 */
describe('Machine d’états des versions de schéma (D05)', () => {
  it('couvre exactement les 5 statuts du modèle approuvé', () => {
    expect([...EVENT_STATUSES]).toEqual(['DRAFT', 'VALIDATED', 'PUBLISHED', 'DEPRECATED', 'RETIRED']);
    expect(Object.keys(EVENT_TRANSITIONS).sort()).toEqual([...EVENT_STATUSES].sort());
  });

  it('chaque statut n’a qu’une seule transition sortante (chaîne linéaire)', () => {
    expect(EVENT_TRANSITIONS.DRAFT).toEqual(['VALIDATED']);
    expect(EVENT_TRANSITIONS.VALIDATED).toEqual(['PUBLISHED']);
    expect(EVENT_TRANSITIONS.PUBLISHED).toEqual(['DEPRECATED']);
    expect(EVENT_TRANSITIONS.DEPRECATED).toEqual(['RETIRED']);
  });

  it('RETIRED est terminal', () => {
    expect(EVENT_TRANSITIONS.RETIRED).toEqual([]);
    expect(() => assertTransition('RETIRED', 'DRAFT')).toThrow(/terminale?|TERMINAL/i);
  });

  it('accepte les 4 transitions légales', () => {
    expect(() => assertTransition('DRAFT', 'VALIDATED')).not.toThrow();
    expect(() => assertTransition('VALIDATED', 'PUBLISHED')).not.toThrow();
    expect(() => assertTransition('PUBLISHED', 'DEPRECATED')).not.toThrow();
    expect(() => assertTransition('DEPRECATED', 'RETIRED')).not.toThrow();
  });

  it('refuse tout raccourci et toute remontée', () => {
    const illegal: Array<[typeof EVENT_STATUSES[number], typeof EVENT_STATUSES[number]]> = [
      ['DRAFT', 'PUBLISHED'], ['DRAFT', 'RETIRED'], ['VALIDATED', 'DEPRECATED'],
      ['PUBLISHED', 'RETIRED'], ['DEPRECATED', 'PUBLISHED'], ['RETIRED', 'DRAFT']
    ];
    for (const [from, to] of illegal) {
      expect(() => assertTransition(from, to)).toThrow(LifecycleError);
    }
  });

  it('refuse une transition vers le même état', () => {
    expect(() => assertTransition('PUBLISHED', 'PUBLISHED')).toThrow(/déjà PUBLISHED/);
  });
});

describe('Immuabilité du contenu publié (D07)', () => {
  it('DRAFT et VALIDATED restent modifiables', () => {
    expect(() => assertContentMutable('DRAFT')).not.toThrow();
    expect(() => assertContentMutable('VALIDATED')).not.toThrow();
  });

  it('PUBLISHED, DEPRECATED et RETIRED sont figés', () => {
    expect([...IMMUTABLE_STATUSES]).toEqual(['PUBLISHED', 'DEPRECATED', 'RETIRED']);
    for (const status of IMMUTABLE_STATUSES) {
      expect(() => assertContentMutable(status)).toThrow(/immuable/);
    }
  });
});

describe('Séparation des tâches sur la paternité (D06/D07)', () => {
  const actors = { createdBy: 'user-author', validatedBy: 'user-validator', publishedBy: null };

  it('le créateur ne peut pas valider son propre schéma', () => {
    expect(violatesSegregationOfDuties('VALIDATE', 'user-author', actors)).toBe(true);
    expect(() => assertSegregationOfDuties('VALIDATE', 'user-author', actors)).toThrow(/Séparation des tâches/);
  });

  it('un tiers peut valider', () => {
    expect(violatesSegregationOfDuties('VALIDATE', 'user-validator', actors)).toBe(false);
    expect(() => assertSegregationOfDuties('VALIDATE', 'user-validator', actors)).not.toThrow();
  });

  it('le validateur ne peut pas publier', () => {
    expect(violatesSegregationOfDuties('PUBLISH', 'user-validator', actors)).toBe(true);
    expect(() => assertSegregationOfDuties('PUBLISH', 'user-validator', actors)).toThrow(/publicateur/);
  });

  it('le créateur ne peut pas publier, même validé par un tiers', () => {
    expect(violatesSegregationOfDuties('PUBLISH', 'user-author', actors)).toBe(true);
  });

  it('un acteur distinct du créateur ET du validateur peut publier', () => {
    expect(violatesSegregationOfDuties('PUBLISH', 'user-publisher', actors)).toBe(false);
    expect(() => assertSegregationOfDuties('PUBLISH', 'user-publisher', actors)).not.toThrow();
  });

  it('la comparaison est insensible à la casse mais stricte sur l’identité', () => {
    expect(violatesSegregationOfDuties('VALIDATE', 'USER-AUTHOR', actors)).toBe(true);
    expect(violatesSegregationOfDuties('VALIDATE', 'user-author2', actors)).toBe(false);
  });

  it('un acteur vide est refusé (on ne publie pas au nom de personne)', () => {
    expect(violatesSegregationOfDuties('PUBLISH', '', actors)).toBe(true);
  });

  it('un créateur inconnu (null) n’auto-autorise pas la validation', () => {
    expect(violatesSegregationOfDuties('VALIDATE', 'anyone', { createdBy: null, validatedBy: null, publishedBy: null })).toBe(false);
  });
});

describe('Traduction en erreurs D08', () => {
  it('transition illégale → 409, contenu figé → 409, SoD → 403', () => {
    const illegal = lifecycleToD08(new LifecycleError('ILLEGAL_TRANSITION', 'x')) as { statusCode: number; code: string };
    expect([illegal.statusCode, illegal.code]).toEqual([409, 'SCHEMA_ILLEGAL_TRANSITION']);
    const sod = lifecycleToD08(new LifecycleError('SOD_VIOLATION', 'x')) as { statusCode: number; code: string };
    expect([sod.statusCode, sod.code]).toEqual([403, 'SOD_VIOLATION']);
    const immutable = lifecycleToD08(new LifecycleError('IMMUTABLE_CONTENT', 'x')) as { statusCode: number; code: string };
    expect([immutable.statusCode, immutable.code]).toEqual([409, 'SCHEMA_IMMUTABLE']);
  });

  it('les erreurs non liées au cycle passent inchangées', () => {
    const original = d08Error(422, 'SCHEMA_META_INVALID', 'x');
    expect(lifecycleToD08(original)).toBe(original);
  });
});

describe('Méta-validation JSON Schema 2020-12 (D03/RES-15)', () => {
  it('accepte un schéma 2020-12 valide et compte ses mots-clés', () => {
    const result = metaValidateSchema({
      $schema: JSON_SCHEMA_DIALECT,
      type: 'object',
      required: ['eventDefinitionId'],
      properties: { eventDefinitionId: { type: 'string', format: 'uuid' } }
    });
    expect(result.valid).toBe(true);
    expect(result.dialect).toBe(JSON_SCHEMA_DIALECT);
    expect(result.keywordCount).toBeGreaterThan(8);
  });

  it('refuse un dialecte étranger (draft-07)', () => {
    try {
      metaValidateSchema({ $schema: 'http://json-schema.org/draft-07/schema#', type: 'object' });
      throw new Error('aurait dû lever');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('SCHEMA_DIALECT_UNSUPPORTED');
    }
  });

  it('refuse un schéma non-objet', () => {
    try {
      metaValidateSchema([]);
      throw new Error('aurait dû lever');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('SCHEMA_META_INVALID');
    }
  });

  it('refuse un mot-clé structurellement invalide (type inconnu)', () => {
    try {
      metaValidateSchema({ $schema: JSON_SCHEMA_DIALECT, type: 'not-a-json-type' });
      throw new Error('aurait dû lever');
    } catch (error) {
      expect((error as { code?: string }).code).toBe('SCHEMA_META_INVALID');
    }
  });

  it('refuse un $ref interne non résolvable (compilation réelle)', () => {
    try {
      metaValidateSchema({
        $schema: JSON_SCHEMA_DIALECT,
        type: 'object',
        properties: { a: { $ref: '#/$defs/Inconnu' } }
      });
      throw new Error('aurait dû lever');
    } catch (error) {
      expect(['SCHEMA_REF_UNRESOLVED', 'SCHEMA_META_INVALID']).toContain((error as { code?: string }).code);
    }
  });
});
