const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

export interface ParsedInstant {
  epochMicros: bigint;
  canonicalUtc: string;
}

function divmod(value: bigint, divisor: bigint): [bigint, bigint] {
  let quotient = value / divisor;
  let remainder = value % divisor;
  if (remainder < 0n) { remainder += divisor; quotient -= 1n; }
  return [quotient, remainder];
}

export function parseRfc3339Utc(value: string): ParsedInstant {
  const match = RFC3339.exec(value);
  if (!match) throw new Error('Instant RFC 3339 invalide.');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  // RFC 3339 autorise jusqu'à 9 chiffres de fraction. La précision de stockage
  // du Core Mesh est la microseconde : on tronque les chiffres excédentaires
  // (jamais d'arrondi, pour rester monotone et ne jamais dépasser l'instant
  // réellement fourni par l'appelant).
  const fraction = (match[7] ?? '').padEnd(6, '0').slice(0, 6);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) throw new Error('Instant RFC 3339 hors bornes.');
  const baseMs = Date.UTC(year, month - 1, day, hour, minute, Math.min(second, 59));
  const check = new Date(baseMs);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute) {
    throw new Error('Date RFC 3339 invalide.');
  }
  let offsetMinutes = 0;
  if (match[8] !== 'Z') {
    const sign = match[8]![0] === '+' ? 1 : -1;
    const oh = Number(match[8]!.slice(1, 3));
    const om = Number(match[8]!.slice(4, 6));
    if (oh > 23 || om > 59) throw new Error('Fuseau RFC 3339 invalide.');
    offsetMinutes = sign * (oh * 60 + om);
  }
  const epochMicros = BigInt(baseMs) * 1000n + BigInt(fraction || 0) - BigInt(offsetMinutes) * 60_000_000n + (second === 60 ? 1_000_000n : 0n);
  return { epochMicros, canonicalUtc: formatUtcMicros(epochMicros) };
}

export function formatUtcMicros(epochMicros: bigint): string {
  const [seconds, micros] = divmod(epochMicros, 1_000_000n);
  const date = new Date(Number(seconds * 1000n));
  if (Number.isNaN(date.getTime())) throw new Error('Instant hors plage représentable.');
  const base = date.toISOString().slice(0, 19);
  return `${base}.${micros.toString().padStart(6, '0')}Z`;
}

// Origine de l'horloge monotone, calibrée une fois sur l'horloge murale.
//
// `performance.timeOrigin` n'est pas une origine Unix fiable sur toutes les
// plateformes : selon la version de Node et l'ordonnanceur, elle peut déjà
// inclure le temps depuis le démarrage de la machine. L'ajouter à
// `process.hrtime.bigint()` a produit sur l'hôte de test un décalage égal à
// l'uptime (~7 960 s), ce qui rendait toute fenêtre de lots temporelle fausse.
//
// On ancre donc la base sur `Date.now()` au chargement du module, puis on
// n'avance plus qu'avec l'horloge monotone : la précision reste la
// microseconde et la monotonie est garantie entre deux lectures.
const MONOTONIC_ORIGIN_MICROS = BigInt(Date.now()) * 1000n - process.hrtime.bigint() / 1000n;

export function nowUtcMicros(): bigint {
  return MONOTONIC_ORIGIN_MICROS + process.hrtime.bigint() / 1000n;
}

export function iso6(value: string | Date): string {
  if (value instanceof Date) return formatUtcMicros(BigInt(value.getTime()) * 1000n);
  return parseRfc3339Utc(value).canonicalUtc;
}