import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { Resource } from '@opentelemetry/resources';
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from '@opentelemetry/semantic-conventions';
import { ParentBasedSampler, TraceIdRatioBasedSampler } from '@opentelemetry/sdk-trace-node';
import { RuntimeSettings } from '@agrikonnect/core-common';

let sdk: NodeSDK | undefined;

export function startTelemetry(settings: RuntimeSettings): void {
  if (!settings.otel.otlpEndpoint || sdk) return;
  sdk = new NodeSDK({
    resource: new Resource({
      [ATTR_SERVICE_NAME]: settings.serviceName,
      [ATTR_SERVICE_VERSION]: settings.serviceVersion,
      'deployment.environment': settings.environment
    }),
    traceExporter: new OTLPTraceExporter({ url: settings.otel.otlpEndpoint }),
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(settings.otel.samplingRatio) })
  });
  sdk.start();
}

export async function stopTelemetry(): Promise<void> {
  if (sdk) await sdk.shutdown();
  sdk = undefined;
}
