import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import {
  RUNTIME_SETTINGS, RuntimeSettings, validationExceptionFactory, resolveRuntimeSettingsPath, readJsonFile, assertRuntimeSettings
} from '@agrikonnect/core-common';
import { AppModule } from './app.module';
import { startTelemetry, stopTelemetry } from './telemetry/telemetry';

async function bootstrap(): Promise<void> {
  const settings = assertRuntimeSettings(readJsonFile(resolveRuntimeSettingsPath()));
  startTelemetry(settings);
  const app = await NestFactory.create(AppModule, { logger: ['error', 'warn'], bodyParser: true, abortOnError: false });
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: false },
    exceptionFactory: validationExceptionFactory
  }));
  const instance = app.getHttpAdapter().getInstance() as { disable?: (name: string) => void };
  instance.disable?.('x-powered-by');
  app.enableShutdownHooks();
  const configured = app.get<RuntimeSettings>(RUNTIME_SETTINGS);
  await app.listen(configured.httpPort, '0.0.0.0');
  process.once('beforeExit', () => { void stopTelemetry(); });
}

void bootstrap().catch((error: unknown) => { process.stderr.write(`BOOTSTRAP_FAILURE ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`); process.exit(1); });