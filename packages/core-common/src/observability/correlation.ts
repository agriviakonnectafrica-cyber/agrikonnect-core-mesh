import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { isUuid, randomHex, uuidV7 } from '../time/uuid';

export interface CorrelationContext {
  correlationId: string;
  causationId: string | null;
  traceId: string;
  spanId: string;
  traceparent: string;
  sampled: boolean;
}

const storage = new AsyncLocalStorage<CorrelationContext>();

export function currentCorrelation(): CorrelationContext | undefined {
  return storage.getStore();
}

export function runWithCorrelation<T>(context: CorrelationContext, fn: () => T): T {
  return storage.run(context, fn);
}

export interface IncomingCorrelationHeaders {
  correlationId?: string | undefined;
  causationId?: string | undefined;
  traceparent?: string | undefined;
}

function parseTraceparent(value: string | undefined): { traceId: string; spanId: string; sampled: boolean } | null {
  if (!value) return null;
  const match = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(value);
  if (!match || match[1] === 'ff' || /^0+$/.test(match[2]!) || /^0+$/.test(match[3]!)) return null;
  return { traceId: match[2]!, spanId: match[3]!, sampled: (Number.parseInt(match[4]!, 16) & 1) === 1 };
}

export function createCorrelationContext(headers: IncomingCorrelationHeaders): CorrelationContext {
  if (headers.correlationId && !isUuid(headers.correlationId)) throw new Error('X-Correlation-Id invalide.');
  if (headers.causationId && !isUuid(headers.causationId)) throw new Error('X-Causation-Id invalide.');
  const incomingTrace = parseTraceparent(headers.traceparent);
  const traceId = incomingTrace?.traceId ?? randomHex(16);
  const spanId = randomHex(8);
  const sampled = incomingTrace?.sampled ?? true;
  return {
    correlationId: headers.correlationId?.toLowerCase() ?? uuidV7(),
    causationId: headers.causationId?.toLowerCase() ?? null,
    traceId,
    spanId,
    traceparent: `00-${traceId}-${spanId}-${sampled ? '01' : '00'}`,
    sampled
  };
}

export function childSpan(parent: CorrelationContext): CorrelationContext {
  const spanId = randomBytes(8).toString('hex');
  return { ...parent, spanId, traceparent: `00-${parent.traceId}-${spanId}-${parent.sampled ? '01' : '00'}` };
}

export function incomingCorrelationHeaders(headers: Record<string, unknown>): IncomingCorrelationHeaders {
  const read = (name: string): string | undefined => {
    const value = headers[name] ?? headers[name.toLowerCase()];
    return typeof value === 'string' ? value : undefined;
  };
  return {
    correlationId: read('x-correlation-id'),
    causationId: read('x-causation-id'),
    traceparent: read('traceparent')
  };
}