import { createHash, randomBytes } from 'node:crypto';

let lastTimestamp = -1n;
let lastRandom = 0n;

export function uuidV7(nowMs = Date.now()): string {
  const timestamp = BigInt(nowMs);
  let random: bigint;
  if (timestamp === lastTimestamp) {
    random = (lastRandom + 1n) & ((1n << 74n) - 1n);
    if (random === 0n) return uuidV7(nowMs + 1);
  } else {
    random = BigInt('0x' + randomBytes(10).toString('hex')) & ((1n << 74n) - 1n);
  }
  lastTimestamp = timestamp;
  lastRandom = random;
  const value = (timestamp << 80n) | (0x7n << 76n) | ((random >> 62n) << 64n) | (0x2n << 62n) | (random & ((1n << 60n) - 1n));
  const hex = value.toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function isUuidV7(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

export function randomHex(bytes: number): string {
  return randomBytes(bytes).toString('hex');
}

export function sha256Hex(data: string | Buffer): string {
  return require('node:crypto').createHash('sha256').update(data).digest('hex') as string;
}

export function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function parseBase64UrlJson<T>(value: string, maxBytes = 4096): T {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length > maxBytes * 2) throw new Error('Curseur invalide.');
  const raw = Buffer.from(value, 'base64url');
  if (raw.length > maxBytes) throw new Error('Curseur trop grand.');
  return JSON.parse(raw.toString('utf8')) as T;
}