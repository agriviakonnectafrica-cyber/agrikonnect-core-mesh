import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  DatabaseService, RUNTIME_SETTINGS, RedisStreams, RuntimeSettings, VaultClient, validationExceptionFactory
} from '@agrikonnect/core-common';
import { AppModule } from '../../src/app.module';
import { RegistryPolicy } from '../../src/domain/registry-policy';
import { allTokens } from './tokens';

export interface TestContext {
  app: INestApplication;
  http: ReturnType<typeof request>;
  database: DatabaseService;
  redis: RedisStreams;
  vault: VaultClient;
  policy: RegistryPolicy;
  tokens: Record<'reader' | 'editor' | 'validator' | 'publisher' | 'admin' | 'editorPublisher', string>;
  settings: RuntimeSettings;
  close: () => Promise<void>;
}

export async function createTestContext(): Promise<TestContext> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication({ logger: false, bodyParser: true });
  app.useGlobalPipes(new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    transformOptions: { enableImplicitConversion: false },
    exceptionFactory: validationExceptionFactory
  }));
  await app.init();
  const tokens = await allTokens();
  return {
    app,
    http: request(app.getHttpServer()),
    database: app.get(DatabaseService),
    redis: app.get(RedisStreams),
    vault: app.get(VaultClient),
    policy: app.get(RegistryPolicy),
    settings: app.get<RuntimeSettings>(RUNTIME_SETTINGS),
    tokens,
    close: async () => { await app.close(); }
  };
}

export function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

/** Les clés d'idempotence sont uniques par exécution : PG n'est pas réinitialisé entre runs. */
export function idempotencyKey(prefix = 'idem'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

/** Type d'événement unique par exécution (le code est UNIQUE en base). */
export function uniqueEventCode(entity = 'record', action = 'created'): string {
  const suffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`
    .toLowerCase().replace(/[^a-z0-9]/g, '');
  return `demo.${entity}${suffix}.${action}.v1`;
}

/** Schéma 2020-12 minimal d'une définition de démonstration. */
export function demoSchema(extraProperties: Record<string, unknown> = {}, required: string[] = ['entityId']): Record<string, unknown> {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    additionalProperties: false,
    required,
    properties: {
      entityId: { type: 'string', format: 'uuid' },
      label: { type: 'string' },
      ...extraProperties
    }
  };
}
