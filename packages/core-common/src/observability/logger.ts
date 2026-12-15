import { AsyncLocalStorage } from 'node:async_hooks';

export interface LoggingRequestContext {
  correlationId?: string;
  traceId?: string;
  spanId?: string;
}

export const runtimeLoggingContext = new AsyncLocalStorage<LoggingRequestContext>();

const SENSITIVE_KEY = /(authorization|cookie|token|secret|password|credential|private.?key|hmac|signature|event.?data|context.?data|payload|actor.?reference|resource.?reference|request.?body|response.?body|api.?key)/i;
const SAFE_KEY = /^(keyReference|keyVersion|integrityKeyVersion|previousBatchId|batchId|anchorId|correlationId|causationId|traceId|spanId|id|auditRecordId)$/i;
const MAX_DEPTH = 8;

export function maskSensitive(value: unknown, depth = 0, key = ''): unknown {
  if (depth > MAX_DEPTH) return '[TRUNCATED]';
  if (SENSITIVE_KEY.test(key) && !SAFE_KEY.test(key)) return '[MASKED]';
  if (typeof value === 'string') {
    if (/Bearer\s+[A-Za-z0-9._-]+/i.test(value)) return value.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [MASKED]');
    if (/^(vault:v\d+:|eyJ[A-Za-z0-9_-]+\.)/.test(value)) return '[MASKED]';
    return value.length > 2000 ? `${value.slice(0, 2000)}[TRUNCATED]` : value;
  }
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => maskSensitive(item, depth + 1));
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
      result[childKey] = maskSensitive(childValue, depth + 1, childKey);
    }
    return result;
  }
  return value;
}

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'FATAL';

export interface StructuredLogEvent {
  level: LogLevel;
  service: string;
  environment: string;
  instance: string;
  operation: string;
  outcome: 'SUCCESS' | 'FAILURE' | 'DENIED' | 'STARTED';
  message: string;
  errorCode?: string;
  dataClassification?: string;
  durationMs?: number;
  attributes?: Record<string, unknown>;
}

export function writeStructuredLog(event: StructuredLogEvent, minLevel: LogLevel = 'INFO'): void {
  const order: LogLevel[] = ['DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL'];
  if (order.indexOf(event.level) < order.indexOf(minLevel)) return;
  const context = runtimeLoggingContext.getStore();
  const entry = maskSensitive({
    timestamp: new Date().toISOString(),
    level: event.level,
    service: event.service,
    environment: event.environment,
    instance: event.instance,
    correlation_id: context?.correlationId ?? null,
    trace_id: context?.traceId ?? null,
    span_id: context?.spanId ?? null,
    operation: event.operation,
    outcome: event.outcome,
    error_code: event.errorCode ?? null,
    data_classification: event.dataClassification ?? 'INTERNE',
    duration_ms: event.durationMs ?? null,
    message: event.message,
    attributes: event.attributes ?? {}
  });
  process.stdout.write(`${JSON.stringify(entry)}\n`);
}

export function sanitizeForError(value: unknown): unknown {
  return maskSensitive(value);
}