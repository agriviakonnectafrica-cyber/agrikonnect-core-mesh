import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';
import { createCorrelationContext, incomingCorrelationHeaders, runWithCorrelation } from './correlation';
import { runtimeLoggingContext } from './logger';

@Injectable()
export class CorrelationMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction): void {
    try {
      const context = createCorrelationContext(incomingCorrelationHeaders(req.headers as Record<string, unknown>));
      res.setHeader('X-Correlation-Id', context.correlationId);
      res.setHeader('traceparent', context.traceparent);
      runtimeLoggingContext.enterWith({ correlationId: context.correlationId, traceId: context.traceId, spanId: context.spanId });
      runWithCorrelation(context, () => next());
    } catch {
      res.status(400).json({
        code: 'VALIDATION_FAILED', message: 'En-têtes de corrélation invalides.',
        correlationId: runtimeLoggingContext.getStore()?.correlationId ?? null,
        timestamp: new Date().toISOString(), retryable: false
      });
    }
  }
}

export function extractBearerToken(authorization: string | undefined): string {
  if (!authorization) throw new Error('Authorization absent.');
  const match = /^Bearer ([A-Za-z0-9._~+/=-]+)$/.exec(authorization);
  if (!match || match[1]!.length > 16_384) throw new Error('Authorization invalide.');
  return match[1]!;
}