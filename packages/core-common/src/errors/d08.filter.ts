import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import { Request, Response } from 'express';
import { VaultUnavailableError } from '../config/vault.client';
import { currentCorrelation } from '../observability/correlation';
import { writeStructuredLog } from '../observability/logger';
import { formatUtcMicros, nowUtcMicros } from '../time/instant';
import { uuidV7 } from '../time/uuid';

export interface ErrorDetail {
  field: string | null;
  code: string;
  message: string;
}

export interface D08ErrorBody {
  code: string;
  message: string;
  correlationId: string;
  timestamp: string;
  retryable: boolean;
  traceId?: string | null;
  spanId?: string | null;
  details?: ErrorDetail[];
}

/**
 * Corps d'erreur RFC 9457 (« Problem Details for HTTP APIs »).
 *
 * Servi UNIQUEMENT au client qui le demande (`Accept: application/problem+json`),
 * pour rester compatible avec le schéma D08 FERMÉ des contrats figés
 * (CORE-API-CONTRACTS-001, `additionalProperties: false`). Les membres D08 sont
 * conservés comme extensions, ce que la RFC autorise explicitement (§3.2).
 */
export interface ProblemDetailsBody extends D08ErrorBody {
  /** URI identifiant le type de problème (URN stable, jamais une URL inventée). */
  type: string;
  /** Résumé court du type de problème. */
  title: string;
  /** Statut HTTP, redondant avec la réponse (RFC 9457 §3.1.2). */
  status: number;
  /** Explication propre à cette occurrence (= message D08, sans secret). */
  detail: string;
  /** Occurrence : chemin de la requête, sans chaîne de requête (aucune fuite). */
  instance: string;
}

/** Type de média RFC 9457. */
export const PROBLEM_JSON = 'application/problem+json';

/** Vrai si le client demande explicitement le format RFC 9457. */
export function acceptsProblemJson(accept: string | undefined): boolean {
  return typeof accept === 'string' && accept.toLowerCase().split(',').some((part) => part.trim().startsWith(PROBLEM_JSON));
}

/** Construit le corps RFC 9457 à partir d'un corps D08 (fonction pure, testable). */
export function toProblemDetails(body: D08ErrorBody, status: number, path: string): ProblemDetailsBody {
  return {
    type: `urn:agrikonnect:core-mesh:error:${body.code}`,
    title: body.code,
    status,
    detail: body.message,
    instance: path.split('?')[0] ?? '/',
    ...body
  };
}

export class DomainError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly details?: ErrorDetail[]
  ) { super(message); this.name = 'DomainError'; }
}

export function d08Error(statusCode: number, code: string, message: string, retryable = false, details?: ErrorDetail[]): DomainError {
  return new DomainError(statusCode, code, message, retryable, details);
}

function statusToCode(status: number): string {
  if (status === 400) return 'VALIDATION_FAILED';
  if (status === 401) return 'UNAUTHENTICATED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 412) return 'PRECONDITION_FAILED';
  if (status === 422) return 'UNPROCESSABLE_ENTITY';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 503) return 'DEPENDENCY_UNAVAILABLE';
  return 'INTERNAL_ERROR';
}

function databaseStatus(error: unknown): { status: number; code: string; message: string; retryable: boolean } | null {
  const candidate = error as { code?: string; message?: string };
  if (!candidate?.code || typeof candidate.code !== 'string') return null;
  if (candidate.code === '23505') return { status: 409, code: 'CONFLICT', message: 'Conflit d’unicité.', retryable: false };
  if (candidate.code === '55000') return { status: 409, code: 'APPEND_ONLY_VIOLATION', message: 'Mutation interdite sur une ressource append-only.', retryable: false };
  if (candidate.code === '23514' || candidate.code === '23503') return { status: 422, code: 'UNPROCESSABLE_ENTITY', message: 'Contrainte de persistance non satisfaite.', retryable: false };
  if (candidate.code === '57014') return { status: 503, code: 'DEPENDENCY_UNAVAILABLE', message: 'Délai de persistance dépassé.', retryable: true };
  if (/^(08|53|57P0)/.test(candidate.code)) return { status: 503, code: 'DEPENDENCY_UNAVAILABLE', message: 'Persistance temporairement indisponible.', retryable: true };
  return null;
}

@Catch()
export class D08ExceptionFilter implements ExceptionFilter {
  constructor(
    private readonly serviceName: string,
    private readonly environment: string,
    private readonly instance: string
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<Request>();
    const correlation = currentCorrelation();
    const correlationId = correlation?.correlationId ?? uuidV7();
    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = 'Erreur interne sans détail sensible.';
    let retryable = false;
    let details: ErrorDetail[] | undefined;

    if (exception instanceof DomainError) {
      status = exception.statusCode;
      code = exception.code;
      message = exception.message;
      retryable = exception.retryable;
      details = exception.details;
    } else if (exception instanceof VaultUnavailableError) {
      status = 503; code = 'DEPENDENCY_UNAVAILABLE'; message = 'Dépendance cryptographique indisponible.'; retryable = true;
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const body = exception.getResponse() as unknown;
      if (body && typeof body === 'object') {
        const candidate = body as { code?: string; message?: string; details?: ErrorDetail[]; retryable?: boolean };
        code = candidate.code ?? statusToCode(status);
        message = typeof candidate.message === 'string' ? candidate.message : statusToCode(status);
        retryable = candidate.retryable ?? false;
        details = candidate.details;
      } else {
        code = statusToCode(status);
        message = statusToCode(status);
      }
    } else {
      const db = databaseStatus(exception);
      if (db) { status = db.status; code = db.code; message = db.message; retryable = db.retryable; }
    }

    if (status >= 500) {
      code = code === 'INTERNAL_ERROR' ? 'INTERNAL_ERROR' : code;
      message = status === 500 ? 'Erreur interne sans détail sensible.' : message;
    }
    const body: D08ErrorBody = {
      code,
      message: message.slice(0, 500),
      correlationId,
      timestamp: formatUtcMicros(nowUtcMicros()),
      retryable,
      traceId: correlation?.traceId ?? null,
      spanId: correlation?.spanId ?? null,
      ...(details && details.length > 0 ? { details: details.map((detail) => ({ field: detail.field, code: detail.code, message: detail.message.slice(0, 300) })) } : {})
    };
    if (!response.headersSent) {
      response.setHeader('X-Correlation-Id', correlationId);
      if (acceptsProblemJson(request.headers?.accept)) {
        // RFC 9457 sur demande explicite ; sinon D08 inchangé (contrat figé).
        response.status(status).type(PROBLEM_JSON).send(JSON.stringify(toProblemDetails(body, status, request.originalUrl ?? request.path)));
      } else {
        response.status(status).json(body);
      }
    }
    writeStructuredLog({
      level: status >= 500 ? 'ERROR' : 'WARN',
      service: this.serviceName,
      environment: this.environment,
      instance: this.instance,
      operation: 'http_request',
      outcome: status === 401 || status === 403 ? 'DENIED' : 'FAILURE',
      errorCode: code,
      message: `${request.method} ${request.path} — ${code}`,
      dataClassification: 'INTERNE'
    });
  }
}