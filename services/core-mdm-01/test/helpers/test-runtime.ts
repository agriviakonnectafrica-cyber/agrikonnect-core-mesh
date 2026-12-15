import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import {
  DatabaseService, RUNTIME_SETTINGS, RedisStreams, RuntimeSettings, VaultClient, validationExceptionFactory
} from '@agrikonnect/core-common';
import { AppModule } from '../../src/app.module';
import { ReferenceRepository } from '../../src/domain/reference.repository';
import { MdmPolicy } from '../../src/domain/mdm-policy';
import { allTokens } from './tokens';

export interface TestContext {
  app: INestApplication;
  http: ReturnType<typeof request>;
  database: DatabaseService;
  redis: RedisStreams;
  vault: VaultClient;
  repository: ReferenceRepository;
  policy: MdmPolicy;
  tokens: Record<'editor' | 'validator' | 'publisher' | 'reader' | 'editorValidator', string>;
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
    repository: app.get(ReferenceRepository),
    policy: app.get(MdmPolicy),
    settings: app.get<RuntimeSettings>(RUNTIME_SETTINGS),
    tokens,
    close: async () => { await app.close(); }
  };
}

export function auth(token: string): { authorization: string; 'content-type': string } {
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

export function uniqueCode(prefix = 'DOM'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`.toUpperCase();
}
