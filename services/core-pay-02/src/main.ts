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
 * Bootstrap CORE-PAY-02.
 *
 * Le parseur JSON global est installé avec un `verify` qui conserve les octets
 * BRUTS (`request.rawBody`) tout en produisant l'objet habituel. Ce choix évite
 * d'avoir deux chaînes de parsing concurrentes :
 *  - sur la route de réception, la signature est vérifiée sur `rawBody`
 *    (octets exacts du fournisseur) ;
 *  - partout ailleurs, `request.body` est l'objet JSON attendu par les DTOs.
 *
 * Aucune valeur de configuration n'est codée ici : tout vient du fichier
 * runtime (lui-même résolu depuis Vault KV v2 pour les secrets).
 */
async function bootstrap(): Promise<void> {
  const settings = assertRuntimeSettings(readJsonFile(resolveRuntimeSettingsPath()));
  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
    bodyParser: false,
    abortOnError: false
  });

  const limit = 6 * 1024 * 1024;
  app.use(json({
    limit,
    type: ['application/json', 'application/*+json'],
    verify: (req: unknown, _res: unknown, buffer: Buffer) => {
      (req as { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
    }
  }));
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
