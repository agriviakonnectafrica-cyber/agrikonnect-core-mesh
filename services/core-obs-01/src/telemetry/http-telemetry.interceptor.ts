import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Request, Response } from 'express';
import { Observable } from 'rxjs';
import { tap } from 'rxjs/operators';
import { trace } from '@opentelemetry/api';
import { currentCorrelation } from '@agrikonnect/core-common';
import { metrics, PrometheusRegistry } from '@agrikonnect/core-common';
import { RUNTIME_SETTINGS, RuntimeSettings } from '@agrikonnect/core-common';
import { writeStructuredLog } from '@agrikonnect/core-common';
import { Inject } from '@nestjs/common';

@Injectable()
export class HttpTelemetryInterceptor implements NestInterceptor {
  constructor(@Inject(RUNTIME_SETTINGS) private readonly settings: RuntimeSettings) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();
    const started = process.hrtime.bigint();
    const route = `${request.baseUrl ?? ''}${request.route?.path ?? request.path}`.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ':id');
    const span = trace.getTracer('core-obs-01').startSpan(`HTTP ${request.method} ${route}`, {
      attributes: {
        'http.request.method': request.method,
        'http.route': route,
        'agrikonnect.correlation_id': currentCorrelation()?.correlationId ?? '',
        'agrikonnect.service': this.settings.serviceName
      }
    });
    return next.handle().pipe(
      tap({
        next: () => this.record(request, response, route, started, span),
        error: () => this.record(request, response, route, started, span)
      })
    );
  }

  private record(request: Request, response: Response, route: string, started: bigint, span: ReturnType<ReturnType<typeof trace.getTracer>['startSpan']>): void {
    const durationMs = Number(process.hrtime.bigint() - started) / 1_000_000;
    const labels = { method: request.method, route, status: String(response.statusCode) };
    metrics.counter('core_http_requests_total', 'Requêtes HTTP CORE', labels);
    metrics.observe('core_http_request_duration_seconds', 'Durée des requêtes HTTP CORE', labels, durationMs / 1000, [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]);
    span.setAttribute('http.response.status_code', response.statusCode);
    span.end();
    writeStructuredLog({
      level: response.statusCode >= 500 ? 'ERROR' : response.statusCode >= 400 ? 'WARN' : 'INFO',
      service: this.settings.serviceName,
      environment: this.settings.environment,
      instance: `${this.settings.serviceName}-${process.pid}`,
      operation: 'http_request',
      outcome: response.statusCode >= 400 ? 'FAILURE' : 'SUCCESS',
      message: `${request.method} ${route} — ${response.statusCode}`,
      durationMs,
      dataClassification: 'INTERNE',
      attributes: { method: request.method, route, status: response.statusCode }
    });
  }
}

export { PrometheusRegistry, metrics };