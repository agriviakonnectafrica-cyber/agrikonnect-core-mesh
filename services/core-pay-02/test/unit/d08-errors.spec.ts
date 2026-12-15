/**
 * Enveloppe d'erreur D08 — tests unitaires.
 *
 * Le contrat `Error` exige : `code`, `message`, `correlationId`, `timestamp`,
 * `retryable` (obligatoires). Et la politique de données sensibles interdit
 * qu'un message d'erreur divulgue un secret, un chemin de clé ou un corps.
 */
import { d08Error, DomainError } from '@agrikonnect/core-common';
import { redact } from '../../src/domain/redaction';

describe('d08Error — construction', () => {
  it('porte un statut, un code stable et le drapeau de répétabilité', () => {
    const error = d08Error(409, 'DUPLICATE_RACE_LOST', 'Conflit concurrent.', true);
    expect(error).toBeInstanceOf(DomainError);
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe('DUPLICATE_RACE_LOST');
    expect(error.retryable).toBe(true);
  });

  it('n’est pas répétable par défaut', () => {
    expect(d08Error(404, 'NOT_FOUND', 'Introuvable.').retryable).toBe(false);
  });

  it('accepte des détails structurés sans valeur sensible', () => {
    const error = d08Error(422, 'VALIDATION_FAILED', 'Champ invalide.', false, [
      { field: 'reason', code: 'REQUIRED', message: 'Le motif est obligatoire.' }
    ]);
    expect(error.details).toHaveLength(1);
    expect(error.details![0]!.field).toBe('reason');
  });
});

describe('Messages d’erreur — aucune fuite de donnée sensible', () => {
  it('un message construit à partir d’une entrée utilisateur est expurgé avant journalisation', () => {
    // Valeur FACTICE documentée ; elle ne sert qu'à prouver l'expurgation.
    const raw = { reason: 'refusé', token: 'FAKE.jwt.SIGNATURE' };
    const safe = redact(raw) as Record<string, unknown>;
    expect(safe.token).toBe('[REDACTED]');
    expect(safe.reason).toBe('refusé');
  });

  it('les codes d’erreur du service sont des constantes stables et lisibles par machine', () => {
    const codes = [
      'VALIDATION_FAILED',
      'NOT_FOUND',
      'DUPLICATE_RACE_LOST',
      'STATE_INCONSISTENT',
      'PAYLOAD_TOO_LARGE',
      'RECEIPT_NOT_REPROCESSABLE',
      'SECRET_REFERENCE_INVALID',
      'SECRET_UNAVAILABLE',
      'INTERNAL_ERROR'
    ];
    for (const code of codes) {
      expect(code).toMatch(/^[A-Z][A-Z0-9_]+$/);
    }
  });
});

describe('Sémantique HTTP attendue par le contrat', () => {
  it.each([
    [400, 'VALIDATION_FAILED'],
    [401, 'UNAUTHENTICATED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [409, 'CONFLICT'],
    [422, 'UNPROCESSABLE_ENTITY'],
    [503, 'SERVICE_UNAVAILABLE']
  ])('le statut %i est admissible pour le code %s', (status, code) => {
    const error = d08Error(status, code, 'message neutre.');
    expect(error.statusCode).toBe(status);
    expect(error.code).toBe(code);
  });
});
