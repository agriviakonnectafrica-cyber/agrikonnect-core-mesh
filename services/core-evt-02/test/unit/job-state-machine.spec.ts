import {
  canTransition, assertTransition, IllegalTransitionError, isTerminal,
  isReplayable, isCancellable, TERMINAL_DELIVERY_STATUSES
} from '../../src/domain/job-state-machine';
import { DELIVERY_STATUSES, DeliveryStatus } from '../../src/domain/relay.types';

/**
 * Machine d'états — preuve que le service ne peut PAS produire d'état hors DSL.
 *
 * Le DDL figé (Étape D, V001) n'autorise que six statuts. Les statuts `FAILED`
 * et `QUARANTINED` cités par la mission n'existent pas dans le schéma : ils
 * sont ici formellement rejetés, tout comme le retour vers `PENDING` d'un job
 * terminal.
 */
describe('Machine d’états du job de relais', () => {
  const transitionsAttendues: Record<DeliveryStatus, DeliveryStatus[]> = {
    PENDING: ['PROCESSING', 'CANCELLED'],
    PROCESSING: ['DELIVERED', 'RETRY_SCHEDULED', 'DEAD_LETTER', 'CANCELLED'],
    RETRY_SCHEDULED: ['PROCESSING', 'CANCELLED'],
    DELIVERED: [],
    DEAD_LETTER: [],
    CANCELLED: []
  };

  it('couvre exactement les six statuts du CHECK PostgreSQL', () => {
    expect([...DELIVERY_STATUSES].sort()).toEqual(
      ['PENDING', 'PROCESSING', 'RETRY_SCHEDULED', 'DELIVERED', 'DEAD_LETTER', 'CANCELLED'].sort()
    );
  });

  it.each(DELIVERY_STATUSES)('respecte la table de transitions pour %s', (from) => {
    for (const to of DELIVERY_STATUSES) {
      expect(canTransition(from, to)).toBe(transitionsAttendues[from].includes(to));
    }
  });

  it.each(['FAILED', 'QUARANTINED', 'SUCCEEDED', 'IN_PROGRESS'])(
    'refuse le statut hors DDL %s comme cible',
    (statut) => {
      for (const from of DELIVERY_STATUSES) {
        expect(canTransition(from, statut as DeliveryStatus)).toBe(false);
      }
    }
  );

  it('refuse tout retour vers PENDING depuis un état terminal', () => {
    for (const terminal of TERMINAL_DELIVERY_STATUSES) {
      expect(canTransition(terminal, 'PENDING')).toBe(false);
      expect(() => assertTransition(terminal, 'PENDING', 'job-1')).toThrow(IllegalTransitionError);
    }
  });

  it('refuse DELIVERED après DEAD_LETTER (pas de résurrection implicite)', () => {
    expect(canTransition('DEAD_LETTER', 'DELIVERED')).toBe(false);
    expect(() => assertTransition('DEAD_LETTER', 'DELIVERED', 'job-2')).toThrow(/DEAD_LETTER → DELIVERED/);
  });

  it('marque exactement trois états comme terminaux', () => {
    expect([...TERMINAL_DELIVERY_STATUSES].sort()).toEqual(['CANCELLED', 'DEAD_LETTER', 'DELIVERED']);
    for (const statut of DELIVERY_STATUSES) expect(isTerminal(statut)).toBe(TERMINAL_DELIVERY_STATUSES.includes(statut));
  });

  it('n’autorise le rejeu manuel que depuis DEAD_LETTER', () => {
    for (const statut of DELIVERY_STATUSES) expect(isReplayable(statut)).toBe(statut === 'DEAD_LETTER');
  });

  it('n’autorise l’annulation que hors états terminaux', () => {
    expect(isCancellable('PENDING')).toBe(true);
    expect(isCancellable('PROCESSING')).toBe(true);
    expect(isCancellable('RETRY_SCHEDULED')).toBe(true);
    expect(isCancellable('DELIVERED')).toBe(false);
    expect(isCancellable('DEAD_LETTER')).toBe(false);
    expect(isCancellable('CANCELLED')).toBe(false);
  });

  it('porte le détail de la transition refusée dans l’erreur', () => {
    try {
      assertTransition('PENDING', 'DELIVERED', 'job-42');
      fail('la transition aurait dû être refusée');
    } catch (error) {
      expect(error).toBeInstanceOf(IllegalTransitionError);
      const typed = error as IllegalTransitionError;
      expect(typed.from).toBe('PENDING');
      expect(typed.to).toBe('DELIVERED');
      expect(typed.jobId).toBe('job-42');
    }
  });
});
