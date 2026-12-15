/**
 * D08 — enveloppes d'erreur normalisées, sans fuite sensible.
 */
import { d08Error } from '@agrikonnect/core-common';

describe('D08 — fabrique d’erreur', () => {
  it('produit une enveloppe typée', () => {
    const error = d08Error(404, 'NOT_FOUND', 'Ressource introuvable.');
    expect(error).toBeDefined();
    expect((error as unknown as { code?: string }).code).toBe('NOT_FOUND');
  });

  it('accepte le drapeau retryable', () => {
    const error = d08Error(503, 'SERVICE_UNAVAILABLE', 'Indisponible.', true);
    expect(error).toBeDefined();
  });

  it('accepte un détail structuré', () => {
    const error = d08Error(400, 'VALIDATION_FAILED', 'Requête invalide.', false, [
      { field: 'amount', code: 'FIELD_PATTERN', message: 'Valeur de champ invalide.' }
    ]);
    expect(error).toBeDefined();
  });
});

/**
 * Contrat de codes D08 utilisés par CORE-PAY-01.
 * Ces valeurs proviennent du contrat CORE-API-CONTRACTS-001 (ErrorEnvelope).
 */
describe('D08 — codes d’erreur PAY-01', () => {
  const EXPECTED_CODES = [
    'VALIDATION_FAILED',
    'NOT_FOUND',
    'CONFLICT',
    'UNPROCESSABLE_ENTITY',
    'SERVICE_UNAVAILABLE',
    'SECRET_UNAVAILABLE',
    'INTERNAL_ERROR'
  ];

  it('chaque code produit une enveloppe distincte', () => {
    const produced = EXPECTED_CODES.map((code, index) => {
      const status = index === 0 ? 400 : 500;
      return (d08Error(status, code, 'message neutre.') as unknown as { code: string }).code;
    });
    expect(produced).toEqual(EXPECTED_CODES);
  });

  it('aucun message ne divulgue de secret (garde-fou)', () => {
    const envelope = d08Error(500, 'INTERNAL_ERROR', 'Erreur interne sans détail sensible.');
    const serialized = JSON.stringify(envelope, Object.getOwnPropertyNames(envelope));
    expect(serialized).not.toMatch(/password|secret|token|api[_-]?key/i);
  });
});
