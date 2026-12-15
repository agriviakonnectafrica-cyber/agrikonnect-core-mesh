/**
 * Arithmétique monétaire décimale EXACTE.
 *
 * Aucun flottant binaire n'intervient : les montants sont manipulés comme des
 * chaînes décimales et des entiers (unités mineures), jamais comme `number`.
 *
 * Contraintes issues du DDL figé (Étape D) :
 *   amount   numeric(19,4)  → 19 chiffres significatifs, 4 décimales
 *   currency text ~ '^[A-Z]{3}$' (ISO 4217)
 *
 * RES-17 (précision métier) reste OUVERTE : ce module applique la précision du
 * DDL (`numeric(19,4)`) sans la certifier comme définitive.
 */

/** Précision du DDL figé : `numeric(19,4)`. */
export const AMOUNT_PRECISION = 19;
export const AMOUNT_SCALE = 4;

/** Devises ISO 4217 — sous-ensemble des codes à 3 lettres acceptés par le DDL. */
const CURRENCY_PATTERN = /^[A-Z]{3}$/;

/** Un montant décimal canonique : signe optionnel, parties entière et fractionnaire. */
const DECIMAL_PATTERN = /^(-?)(\d{1,19})(?:\.(\d{1,4}))?$/;

export class AmountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AmountError';
  }
}

export interface ParsedAmount {
  /** Valeur canonique normalisée, ex. « 1234.5000 ». */
  readonly canonical: string;
  /** Entier des unités mineures (échelle 4), ex. 12345000n. */
  readonly minorUnits: bigint;
  /** Nombre de décimales significatives fournies après normalisation. */
  readonly scale: number;
}

/**
 * Analyse un montant décimal.
 * @throws AmountError si le format, la précision ou l'échelle sont hors DDL.
 */
export function parseAmount(raw: string): ParsedAmount {
  if (typeof raw !== 'string') throw new AmountError('Le montant doit être une chaîne décimale.');
  const trimmed = raw.trim();
  if (trimmed.length === 0) throw new AmountError('Le montant est vide.');
  const match = DECIMAL_PATTERN.exec(trimmed);
  if (!match) {
    throw new AmountError(
      `Montant invalide « ${truncateForMessage(trimmed)} » : format décimal attendu (max ${AMOUNT_SCALE} décimales, ${AMOUNT_PRECISION} chiffres).`
    );
  }
  const [, sign, integerPart, fractionPart = ''] = match;
  const digits = `${integerPart}${fractionPart}`.replace(/^0+(?=\d)/, '');
  if (digits.length > AMOUNT_PRECISION) {
    throw new AmountError(`Montant hors précision : ${digits.length} chiffres significatifs pour un maximum de ${AMOUNT_PRECISION}.`);
  }
  const paddedFraction = fractionPart.padEnd(AMOUNT_SCALE, '0');
  const minorUnits = BigInt(`${sign === '-' ? '-' : ''}${integerPart}${paddedFraction}`);
  const canonical = `${sign === '-' && minorUnits !== 0n ? '-' : ''}${integerPart}.${paddedFraction}`;
  return Object.freeze({ canonical, minorUnits, scale: AMOUNT_SCALE });
}

/** Vrai si la chaîne est un code devise ISO 4217 exploitable par le DDL. */
export function isValidCurrency(code: unknown): code is string {
  return typeof code === 'string' && CURRENCY_PATTERN.test(code);
}

export function assertValidCurrency(code: unknown): string {
  if (!isValidCurrency(code)) {
    throw new AmountError(`Devise invalide : code ISO 4217 à trois lettres majuscules attendu (reçu : ${describe(code)}).`);
  }
  return code;
}

/**
 * Le DDL impose `amount >= 0`
 * (`ck_payment_provider_operation_amount_pair`).
 */
export function assertNonNegative(amount: ParsedAmount): void {
  if (amount.minorUnits < 0n) throw new AmountError('Un montant d’opération ne peut pas être négatif (contrainte DDL).');
}

/**
 * Couplage `amount`/`currency` exigé par le DDL :
 * `(amount IS NULL AND currency IS NULL) OR (amount IS NOT NULL AND currency IS NOT NULL)`.
 *
 * PAY-01-D05 (catalogue des types d'opération) reste OUVERT : ce module applique
 * le couplage du DDL sans décider quels types exigent réellement un montant.
 */
export function assertAmountCurrencyCoupling(amount: ParsedAmount | null, currency: string | null): void {
  if ((amount === null) !== (currency === null)) {
    throw new AmountError('Montant et devise doivent être fournis ensemble ou omis ensemble (contrainte DDL).');
  }
}

/** Formate un montant en unités mineures vers sa représentation canonique. */
export function formatMinorUnits(minorUnits: bigint): string {
  const negative = minorUnits < 0n;
  const abs = negative ? -minorUnits : minorUnits;
  const divisor = 10n ** BigInt(AMOUNT_SCALE);
  const integer = abs / divisor;
  const fraction = (abs % divisor).toString().padStart(AMOUNT_SCALE, '0');
  return `${negative ? '-' : ''}${integer}.${fraction}`;
}

/** Somme exacte de montants canoniques (jamais via `number`). */
export function addAmounts(a: string, b: string): string {
  const left = parseAmount(a);
  const right = parseAmount(b);
  return formatMinorUnits(left.minorUnits + right.minorUnits);
}

/** Comparaison exacte : -1, 0 ou 1. */
export function compareAmounts(a: string, b: string): -1 | 0 | 1 {
  const left = parseAmount(a).minorUnits;
  const right = parseAmount(b).minorUnits;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function truncateForMessage(value: string): string {
  return value.length > 40 ? `${value.slice(0, 40)}…` : value;
}

function describe(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return `« ${truncateForMessage(value)} »`;
  return typeof value;
}
