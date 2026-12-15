import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { json, urlencoded } from 'express';
import {
  RUNTIME_SETTINGS,
  RuntimeSettings,
  validationExceptionFactory,
  resolveRuntimeSettingsPath,
  readJsonFile,
  assertRuntimeSettings
} from '@agrikonnect/core-common';
import { AppModule } from './app.module';

/**
 * Bootstrap CORE-INT-01.
 *
 * Aucune valeur de configuration n'est codée ici : tout provient du fichier
 * runtime (lui-même alimenté par Vault KV v2 pour les secrets).
 *
 * Le parseur JSON est borné à 6 Mo ; les corps plus volumineux sont refusés
 * par Express avant d'atteindre le service, sans écriture en base.
 */
async function bootstrap(): Promise<void> {
  assertRuntimeSettings(readJsonFile(resolveRuntimeSettingsPath()));
  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
    bodyParser: false,
    abortOnError: false
  });

  const limit = 6 * 1024 * 1024;
  app.use(json({ limit, type: ['application/json', 'application/*+json'] }));
  app.use(urlencoded({ extended: false, limit: '256kb' }));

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
}

void bootstrap().catch((error: unknown) => {
  process.stderr.write(
    `BOOTSTRAP_FAILURE ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`
  );
  process.exit(1);
});
