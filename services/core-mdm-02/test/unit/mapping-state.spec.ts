import {
  MAPPING_TRANSITIONS, TERMINAL_STATUSES, assertTransition, canBeValidated,
  canTransition, decideInitialStatus, isTerminal, statusForResolution, violatesSegregationOfDuties
} from '../../src/lifecycle/mapping-state';
import { MAPPING_STATUSES, MappingStatus } from '../../src/domain/mapping.types';

/**
 * Machine d'états CORE-MDM-02 — MDM-02-D03…D10/D15.
 * Tests PURS : aucune I/O, aucun mock d'infrastructure.
 */
describe('Machine d\'états des correspondances (D03–D10/D15)', () => {
  it('couvre exactement les 7 statuts du modèle approuvé', () => {
    expect([...MAPPING_STATUSES].sort()).toEqual(
      ['ACTIVE', 'CONFLICT', 'MERGED', 'PENDING_VALIDATION', 'REJECTED', 'REVOKED', 'SUSPENDED'].sort()
    );
  });

  it('chaque statut possède une entrée de transition', () => {
    for (const status of MAPPING_STATUSES) {
      expect(Array.isArray(MAPPING_TRANSITIONS[status])).toBe(true);
    }
  });

  it('les états terminaux n\'ont aucune transition sortante', () => {
    for (const terminal of TERMINAL_STATUSES) {
      expect(MAPPING_TRANSITIONS[terminal]).toEqual([]);
      for (const target of MAPPING_STATUSES) expect(canTransition(terminal, target)).toBe(false);
    }
  });

  it('PENDING_VALIDATION mène à ACTIVE, REJECTED ou CONFLICT (jamais MERGED)', () => {
    expect([...MAPPING_TRANSITIONS.PENDING_VALIDATION].sort()).toEqual(['ACTIVE', 'CONFLICT', 'REJECTED']);
  });

  it('CONFLICT ne se résout que vers ACTIVE, SUSPENDED ou REJECTED', () => {
    expect([...MAPPING_TRANSITIONS.CONFLICT].sort()).toEqual(['ACTIVE', 'REJECTED', 'SUSPENDED']);
  });

  it('ACTIVE peut être suspendu, révoqué, fusionné ou mis en conflit', () => {
    expect([...MAPPING_TRANSITIONS.ACTIVE].sort()).toEqual(['CONFLICT', 'MERGED', 'REVOKED', 'SUSPENDED']);
  });

  it('isTerminal identifie REJECTED/REVOKED/MERGED', () => {
    expect(isTerminal('REVOKED' as MappingStatus)).toBe(true);
    expect(isTerminal('MERGED' as MappingStatus)).toBe(true);
    expect(isTerminal('REJECTED' as MappingStatus)).toBe(true);
    expect(isTerminal('ACTIVE' as MappingStatus)).toBe(false);
    expect(isTerminal('CONFLICT' as MappingStatus)).toBe(false);
  });

  it('rejette une transition illégale (PENDING_VALIDATION → REVOKED)', () => {
    expect(() => assertTransition({ from: 'PENDING_VALIDATION', to: 'REVOKED' }))
      .toThrow(expect.objectContaining({ reason: 'ILLEGAL' }));
  });

  it('rejette toute sortie d\'un état terminal', () => {
    expect(() => assertTransition({ from: 'REVOKED', to: 'ACTIVE' }))
      .toThrow(expect.objectContaining({ reason: 'ILLEGAL' }));
  });

  it('refuse une résolution de conflit sans justification (D10)', () => {
    expect(() => assertTransition({ from: 'CONFLICT', to: 'ACTIVE', justification: '   ' }))
      .toThrow(expect.objectContaining({ reason: 'JUSTIFICATION_REQUIRED' }));
  });

  it('accepte une résolution de conflit justifiée (D10)', () => {
    expect(assertTransition({ from: 'CONFLICT', to: 'ACTIVE', justification: 'Source vérifiée par téléphone.' }))
      .toBe('ACTIVE');
  });

  it('refuse la réactivation sans nouvelle validation (D08)', () => {
    expect(() => assertTransition({ from: 'SUSPENDED', to: 'ACTIVE', hasRevalidationSinceSuspension: false }))
      .toThrow(expect.objectContaining({ reason: 'REVALIDATION_REQUIRED' }));
  });

  it('accepte la réactivation après nouvelle validation (D08)', () => {
    expect(assertTransition({ from: 'SUSPENDED', to: 'ACTIVE', hasRevalidationSinceSuspension: true }))
      .toBe('ACTIVE');
  });

  it('interdit toute modification de contenu par transition (D15 : pas de fusion implicite)', () => {
    expect(() => assertTransition({ from: 'ACTIVE', to: 'MERGED', changesContent: true }))
      .toThrow(expect.objectContaining({ reason: 'CONTENT_IMMUTABLE' }));
  });

  it('canBeValidated n\'autorise que PENDING_VALIDATION et SUSPENDED', () => {
    expect(canBeValidated('PENDING_VALIDATION')).toBe(true);
    expect(canBeValidated('SUSPENDED')).toBe(true);
    expect(canBeValidated('ACTIVE')).toBe(false);
    expect(canBeValidated('CONFLICT')).toBe(false);
    expect(canBeValidated('REVOKED')).toBe(false);
  });

  it('SoD paternité : identité du créateur et de l\'acteur comparées strictement (D07)', () => {
    expect(violatesSegregationOfDuties('actor-a', 'actor-a')).toBe(true);
    expect(violatesSegregationOfDuties('actor-a', 'actor-b')).toBe(false);
  });

  it('statusForResolution : REJECTED → REJECTED, sinon ACTIVE', () => {
    expect(statusForResolution('REJECTED', 'CONFLICT')).toBe('REJECTED');
    expect(statusForResolution('CONFIRMED', 'CONFLICT')).toBe('ACTIVE');
    expect(statusForResolution('CONFLICT_RESOLVED', 'CONFLICT')).toBe('ACTIVE');
  });
});

describe('Décision de statut initial (D03/D04/D05/D09)', () => {
  it('aucune collision → PENDING_VALIDATION (jamais ACTIVE d\'emblée, D07)', () => {
    expect(decideInitialStatus({ competingSameSource: 0, competingSameTarget: 0, allowsSharedTarget: false }))
      .toEqual({ status: 'PENDING_VALIDATION', conflictReason: null });
  });

  it('source déjà mappée → CONFLICT SOURCE_ALREADY_MAPPED (D04 : plusieurs cibles interdites)', () => {
    expect(decideInitialStatus({ competingSameSource: 1, competingSameTarget: 0, allowsSharedTarget: true }))
      .toEqual({ status: 'CONFLICT', conflictReason: 'SOURCE_ALREADY_MAPPED' });
  });

  it('cible partagée sans politique → CONFLICT TARGET_SHARED_WITHOUT_POLICY (D04)', () => {
    expect(decideInitialStatus({ competingSameSource: 0, competingSameTarget: 2, allowsSharedTarget: false }))
      .toEqual({ status: 'CONFLICT', conflictReason: 'TARGET_SHARED_WITHOUT_POLICY' });
  });

  it('cible partagée AVEC politique explicite → PENDING_VALIDATION (D04)', () => {
    expect(decideInitialStatus({ competingSameSource: 0, competingSameTarget: 2, allowsSharedTarget: true }))
      .toEqual({ status: 'PENDING_VALIDATION', conflictReason: null });
  });

  it('la priorité va à la collision de source', () => {
    expect(decideInitialStatus({ competingSameSource: 1, competingSameTarget: 1, allowsSharedTarget: false }).conflictReason)
      .toBe('SOURCE_ALREADY_MAPPED');
  });
});
