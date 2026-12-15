import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  DatabaseService, RUNTIME_SETTINGS, RedisStreams, RuntimeSettings, VaultClient, validationExceptionFactory
} from '@agrikonnect/core-common';
import { AppModule } from '../../src/app.module';
import { MappingPolicy } from '../../src/domain/mapping-policy';
import { allTokens } from './tokens';

export interface TestContext {
  app: INestApplication;
  http: ReturnType<typeof request>;
  database: DatabaseService;
  redis: RedisStreams;
  vault: VaultClient;
  policy: MappingPolicy;
  tokens: Record<'editor' | 'validator' | 'resolver' | 'reader' | 'editorValidator' | 'editorResolver', string>;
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
    policy: app.get(MappingPolicy),
    settings: app.get<RuntimeSettings>(RUNTIME_SETTINGS),
    tokens,
    close: async () => { await app.close(); }
  };
}

export function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

export function uniqueCode(prefix = 'NS'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`.toUpperCase();
}

export function idempotencyKey(prefix = 'idem'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}
