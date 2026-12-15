/**
 * B5 — arithmétique décimale exacte NUMERIC(19,4).
 *
 * Aucun flottant binaire : les assertions vérifient l'absence de dérive
 * (0.1 + 0.2 === 0.3 exactement, contrairement à IEEE-754).
 */
import {
  AMOUNT_PRECISION,
  AMOUNT_SCALE,
  AmountError,
  addAmounts,
  assertAmountCurrencyCoupling,
  assertNonNegative,
  assertValidCurrency,
  compareAmounts,
  formatMinorUnits,
  isValidCurrency,
  parseAmount
} from '../../src/domain/money';

describe('B5 — précision du DDL', () => {
  it('expose numeric(19,4)', () => {
    expect(AMOUNT_PRECISION).toBe(19);
    expect(AMOUNT_SCALE).toBe(4);
  });
});

describe('B5 — parseAmount', () => {
  it('normalise à 4 décimales', () => {
    expect(parseAmount('150.75').canonical).toBe('150.7500');
    expect(parseAmount('150.7500').canonical).toBe('150.7500');
    expect(parseAmount('150').canonical).toBe('150.0000');
    expect(parseAmount('0').canonical).toBe('0.0000');
  });

  it('produit les unités mineures exactes (échelle 4)', () => {
    expect(parseAmount('150.7500').minorUnits).toBe(1507500n);
    expect(parseAmount('0.0001').minorUnits).toBe(1n);
    expect(parseAmount('999999999999999.9999').minorUnits).toBe(9999999999999999999n);
  });

  it('refuse plus de 4 décimales', () => {
    expect(() => parseAmount('150.75001')).toThrow(AmountError);
    expect(() => parseAmount('0.00001')).toThrow(AmountError);
  });

  it('refuse plus de 19 chiffres significatifs', () => {
    expect(() => parseAmount('12345678901234567890')).toThrow(AmountError);
    expect(() => parseAmount('99999999999999999999.9999')).toThrow(AmountError);
  });

  it('accepte la borne exacte à 19 chiffres', () => {
    expect(() => parseAmount('1234567890123456789')).not.toThrow();
  });

  it('refuse les formats non décimaux', () => {
    for (const invalid of ['', '  ', '1e5', '1,5', 'abc', '1.2.3', '+150.00', 'NaN', 'Infinity', '1 000.00']) {
      expect(() => parseAmount(invalid)).toThrow(AmountError);
    }
  });

  it('refuse un type non chaîne (jamais de number flottant)', () => {
    expect(() => parseAmount(150.75 as unknown as string)).toThrow(AmountError);
  });

  it('gère le signe négatif et normalise -0', () => {
    expect(parseAmount('-150.7500').minorUnits).toBe(-1507500n);
    expect(parseAmount('-0.0000').minorUnits).toBe(0n);
    expect(parseAmount('-0.0000').canonical).toBe('0.0000');
  });
});

describe('B5 — addAmounts (exactitude sans flottant)', () => {
  it('0.1 + 0.2 = 0.3 exactement', () => {
    expect(addAmounts('0.1', '0.2')).toBe('0.3000');
    expect(0.1 + 0.2).not.toBe(0.3); // rappel : IEEE-754 dérive
  });

  it('cumul de 10 000 centimes sans dérive', () => {
    let total = '0.0000';
    for (let i = 0; i < 10000; i += 1) total = addAmounts(total, '0.0100');
    expect(total).toBe('100.0000');
  });

  it('somme de montants hétérogènes', () => {
    expect(addAmounts('150.7500', '0.0001')).toBe('150.7501');
    expect(addAmounts('999999999999999.9998', '0.0001')).toBe('999999999999999.9999');
  });

  it('somme négative et nulle', () => {
    expect(addAmounts('-10.5000', '10.5000')).toBe('0.0000');
    expect(addAmounts('-1.0000', '-2.5000')).toBe('-3.5000');
  });

  it('rejette une entrée hors précision (19 chiffres max)', () => {
    expect(() => addAmounts('9999999999999999999.9999', '0.0001')).toThrow(AmountError);
  });
});

describe('B5 — compareAmounts', () => {
  it('compare exactement', () => {
    expect(compareAmounts('150.7500', '150.7500')).toBe(0);
    expect(compareAmounts('150.7501', '150.7500')).toBe(1);
    expect(compareAmounts('150.7499', '150.7500')).toBe(-1);
    expect(compareAmounts('0.0001', '0')).toBe(1);
    expect(compareAmounts('-0.0001', '0')).toBe(-1);
  });

  it('compare sans sensibilité au format', () => {
    expect(compareAmounts('150.75', '150.7500')).toBe(0);
  });
});

describe('B5 — devise ISO 4217', () => {
  it('accepte trois lettres majuscules', () => {
    for (const code of ['TND', 'EUR', 'USD', 'XOF']) {
      expect(isValidCurrency(code)).toBe(true);
      expect(assertValidCurrency(code)).toBe(code);
    }
  });

  it('refuse les codes non conformes au DDL ^[A-Z]{3}$', () => {
    for (const invalid of ['tn', 'TNDD', 'TN', 'T1D', '', ' TND', 'TND ', null, 42, undefined]) {
      expect(isValidCurrency(invalid)).toBe(false);
      expect(() => assertValidCurrency(invalid)).toThrow(AmountError);
    }
  });
});

describe('B5 — contraintes DDL de couplage', () => {
  it('montant non négatif', () => {
    expect(() => assertNonNegative(parseAmount('0'))).not.toThrow();
    expect(() => assertNonNegative(parseAmount('150.7500'))).not.toThrow();
    expect(() => assertNonNegative(parseAmount('-0.0001'))).toThrow(AmountError);
  });

  it('amount et currency fournis ensemble ou omis ensemble', () => {
    expect(() => assertAmountCurrencyCoupling(parseAmount('1'), 'TND')).not.toThrow();
    expect(() => assertAmountCurrencyCoupling(null, null)).not.toThrow();
    expect(() => assertAmountCurrencyCoupling(parseAmount('1'), null)).toThrow(AmountError);
    expect(() => assertAmountCurrencyCoupling(null, 'TND')).toThrow(AmountError);
  });

  it('formatMinorUnits reconstruit le canonique', () => {
    expect(formatMinorUnits(1507500n)).toBe('150.7500');
    expect(formatMinorUnits(1n)).toBe('0.0001');
    expect(formatMinorUnits(0n)).toBe('0.0000');
    expect(formatMinorUnits(-1507500n)).toBe('-150.7500');
  });
});
