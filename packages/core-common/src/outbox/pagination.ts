import { base64UrlJson, parseBase64UrlJson } from '../time/uuid';
import { d08Error } from '../errors/d08.filter';

export interface PageInfo {
  nextCursor: string | null;
  hasMore: boolean;
}

export function encodeCursor(value: Record<string, unknown>): string {
  return base64UrlJson({ v: 1, ...value });
}

export function decodeCursor<T extends Record<string, unknown>>(cursor: string): T {
  try {
    const parsed = parseBase64UrlJson<Record<string, unknown>>(cursor);
    if (parsed.v !== 1) throw new Error('version');
    return parsed as T;
  } catch {
    throw d08Error(400, 'VALIDATION_FAILED', 'Curseur de pagination invalide.');
  }
}

export function normalizeLimit(raw: string | undefined, defaultLimit: number, maxLimit: number): number {
  if (raw === undefined) return defaultLimit;
  if (!/^\d+$/.test(raw)) throw d08Error(400, 'VALIDATION_FAILED', 'Paramètre limit invalide.');
  const value = Number(raw);
  if (value < 1) throw d08Error(400, 'VALIDATION_FAILED', 'Paramètre limit invalide.');
  return Math.min(value, maxLimit);
}