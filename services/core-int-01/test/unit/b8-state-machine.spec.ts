/**
 * B8 — machine à états d'exécution (OpenAPI v1.0 + ERD §5.7 + Physical Design 07).
 *
 * Vérifie que la machine est FERMÉE : aucun état hors catalogue, aucune
 * transition hors du graphe approuvé, et que TERMINAL est bien terminal.
 */
import {
  EXECUTION_STATUSES,
  TERMINAL_EXECUTION_STATUSES,
  EXECUTION_TRANSITIONS,
  DEFINITION_STATUSES,
  DEFINITION_TRANSITIONS,
  canTransitionExecution,
  canTransitionDefinition,
  isExecutionStatus,
  isDefinitionStatus,
  isTerminalExecutionStatus,
  exhaustedAttempts
} from '../../src/domain/status-catalog';

describe('B8 — catalogue des états', () => {
  it('expose exactement les 6 états du contrat', () => {
    expect([...EXECUTION_STATUSES].sort()).toEqual(
      ['CANCELLED', 'FAILED', 'PARTIALLY_SUCCEEDED', 'QUEUED', 'RETRY_SCHEDULED', 'RUNNING', 'SUCCEEDED'].sort()
    );
  });

  it('fige les 5 états terminaux', () => {
    expect([...TERMINAL_EXECUTION_STATUSES].sort()).toEqual(
      ['CANCELLED', 'FAILED', 'PARTIALLY_SUCCEEDED', 'SUCCEEDED'].sort()
    );
    // RUNNING et RETRY_SCHEDULED ne sont pas terminaux
    expect(TERMINAL_EXECUTION_STATUSES).not.toContain('RUNNING');
    expect(TERMINAL_EXECUTION_STATUSES).not.toContain('RETRY_SCHEDULED');
  });

  it('rejette tout état inconnu (vocabulaire fermé)', () => {
    for (const bogus of ['PENDING', 'IN_PROGRESS', 'DONE', 'queued', '', 'RUNNING ']) {
      expect(isExecutionStatus(bogus)).toBe(false);
    }
    expect(isExecutionStatus('QUEUED')).toBe(true);
  });

  it('isTerminalExecutionStatus est cohérent avec TERMINAL', () => {
    for (const s of EXECUTION_STATUSES) {
      expect(isTerminalExecutionStatus(s)).toBe(TERMINAL_EXECUTION_STATUSES.includes(s));
    }
  });
});

describe('B8 — graphe de transitions', () => {
  it('QUEUED ne va que vers RUNNING ou CANCELLED (jamais directement terminal)', () => {
    expect([...EXECUTION_TRANSITIONS.QUEUED].sort()).toEqual(['CANCELLED', 'RUNNING'].sort());
    // Une exécution jamais démarrée ne peut pas « réussir » ni « échouer ».
    expect(canTransitionExecution('QUEUED', 'SUCCEEDED')).toBe(false);
    expect(canTransitionExecution('QUEUED', 'FAILED')).toBe(false);
    expect(canTransitionExecution('QUEUED', 'PARTIALLY_SUCCEEDED')).toBe(false);
    expect(canTransitionExecution('QUEUED', 'RETRY_SCHEDULED')).toBe(false);
  });

  it('RUNNING mène aux quatre issues plus RETRY_SCHEDULED (jamais CANCELLED)', () => {
    expect([...EXECUTION_TRANSITIONS.RUNNING].sort()).toEqual(
      ['FAILED', 'PARTIALLY_SUCCEEDED', 'RETRY_SCHEDULED', 'SUCCEEDED'].sort()
    );
    // Un travail déjà engagé ne s'annule pas : il va jusqu'à son issue.
    expect(canTransitionExecution('RUNNING', 'CANCELLED')).toBe(false);
  });

  it('RETRY_SCHEDULED ne « réussit » pas sans nouvelle tentative', () => {
    expect(canTransitionExecution('RETRY_SCHEDULED', 'RUNNING')).toBe(true);
    expect(canTransitionExecution('RETRY_SCHEDULED', 'CANCELLED')).toBe(true);
    expect(canTransitionExecution('RETRY_SCHEDULED', 'FAILED')).toBe(true); // épuisement
    expect(canTransitionExecution('RETRY_SCHEDULED', 'SUCCEEDED')).toBe(false);
    expect(canTransitionExecution('RETRY_SCHEDULED', 'PARTIALLY_SUCCEEDED')).toBe(false);
  });

  it('les états terminaux sont des puits (aucune sortie)', () => {
    for (const s of TERMINAL_EXECUTION_STATUSES) {
      expect(EXECUTION_TRANSITIONS[s]).toEqual([]);
      for (const autre of EXECUTION_STATUSES) {
        expect(canTransitionExecution(s, autre)).toBe(false);
      }
    }
  });

  it('aucune auto-transition (idempotence portée par la clé, pas par l’état)', () => {
    for (const s of EXECUTION_STATUSES) {
      expect(canTransitionExecution(s, s)).toBe(false);
    }
  });

  it('toutes les cibles du graphe appartiennent au catalogue', () => {
    for (const s of EXECUTION_STATUSES) {
      for (const cible of EXECUTION_TRANSITIONS[s]) {
        expect(EXECUTION_STATUSES).toContain(cible);
      }
    }
  });
});

describe('B8 — définitions DRAFT/ACTIVE/INACTIVE/ARCHIVED (arbitrage ①)', () => {
  it('vocabulaire approuvé, sans état hérité de mdm-01/evt-01', () => {
    expect([...DEFINITION_STATUSES]).toEqual(['DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED']);
    for (const herite of ['PUBLISHED', 'APPROVED', 'ENABLED', 'SUSPENDED']) {
      expect(isDefinitionStatus(herite)).toBe(false);
    }
  });

  it('ARCHIVED est terminal', () => {
    expect(DEFINITION_TRANSITIONS.ARCHIVED).toEqual([]);
    for (const s of DEFINITION_STATUSES) {
      expect(canTransitionDefinition('ARCHIVED', s)).toBe(false);
    }
  });

  it('ACTIVE et INACTIVE sont réversibles', () => {
    expect(canTransitionDefinition('ACTIVE', 'INACTIVE')).toBe(true);
    expect(canTransitionDefinition('INACTIVE', 'ACTIVE')).toBe(true);
  });
});

describe('B8 — épuisement des tentatives', () => {
  it('exhaustedAttempts est vrai dès que le plafond est atteint', () => {
    expect(exhaustedAttempts(0, 3)).toBe(false);
    expect(exhaustedAttempts(2, 3)).toBe(false);
    expect(exhaustedAttempts(3, 3)).toBe(true);
    expect(exhaustedAttempts(4, 3)).toBe(true);
  });

  it('un plafond nul ou négatif est immédiatement épuisé (garde-fou)', () => {
    expect(exhaustedAttempts(0, 0)).toBe(true);
    expect(exhaustedAttempts(0, -1)).toBe(true);
  });
});
