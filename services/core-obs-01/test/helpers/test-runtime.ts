import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { AppModule } from '../../src/app.module';
import { DatabaseService, RedisStreams, RUNTIME_SETTINGS, RuntimeSettings, VaultClient } from '@agrikonnect/core-common';
import { AuditRepository } from '../../src/audit/audit.repository';
import { AuditIntegrityService } from '../../src/integrity/integrity.service';
import { verifyRecordWithVault } from '../../src/audit/audit.service';
import { validationExceptionFactory } from '@agrikonnect/core-common';

const testRoot = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';

export interface TestContext {
  app: INestApplication;
  http: ReturnType<typeof request>;
  database: DatabaseService;
  redis: RedisStreams;
  vault: VaultClient;
  repository: AuditRepository;
  integrity: AuditIntegrityService;
  tokens: Record<'ingest' | 'reader' | 'integrity' | 'other', string>;
  close: () => Promise<void>;
}

async function token(clientId: string): Promise<string> {
  const secrets = JSON.parse(readFileSync(`${testRoot}/secrets/m2m-clients.json`, 'utf8')) as Record<string, string>;
  const secret = secrets[clientId];
  if (!secret) throw new Error(`Secret de test absent pour ${clientId}`);
  const response = await fetch('http://127.0.0.1:18080/realms/agrikonnect-test/protocol/openid-connect/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret })
  });
  if (!response.ok) throw new Error(`Émission du jeton de test refusée : ${response.status}`);
  const body = await response.json() as { access_token?: string };
  if (!body.access_token) throw new Error('Jeton de test absent.');
  return body.access_token;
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
  const [ingest, reader, integrity, other] = await Promise.all([
    token('core-obs-01-ingest'), token('core-obs-01-reader'), token('core-obs-01-integrity'), token('core-obs-01-other-audience')
  ]);
  return {
    app,
    http: request(app.getHttpServer()),
    database: app.get(DatabaseService),
    redis: app.get(RedisStreams),
    vault: app.get(VaultClient),
    repository: app.get(AuditRepository),
    integrity: app.get(AuditIntegrityService),
    tokens: { ingest, reader, integrity, other },
    close: async () => { await app.close(); }
  };
}

export function recordBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const correlationId = randomUUID();
  return {
    auditEventCode: 'core.audit.test.recorded',
    eventVersion: '1.0.0',
    sourceServiceCode: 'CORE-MDM-01',
    sourceSystemCode: 'AGRIKONNECT-CORE-MESH-JEST',
    actorType: 'TECHNICAL_TEST',
    actorReference: 'actor-jest-001',
    actionCode: 'RECORD_TEST',
    resourceType: 'SYNTHETIC_RESOURCE',
    resourceReference: `resource-${randomUUID()}`,
    result: 'SUCCESS',
    correlationId,
    eventData: { source: 'jest', secret: 'must-not-be-returned' },
    occurredAt: '2026-12-08T20:00:00.000000Z',
    ...overrides
  };
}

export async function verifyPersistedRecord(ctx: TestContext, id: string): Promise<boolean> {
  const row = await ctx.repository.getRecord(id);
  if (!row) throw new Error('Trace persistée absente.');
  const settings = ctx.app.get<RuntimeSettings>(RUNTIME_SETTINGS);
  const keyReference = settings.audit.keyReference.replace('<env>', settings.environment);
  return (await verifyRecordWithVault(ctx.vault, settings.audit.transitKeyName, row, keyReference)).valid;
}

export { verifyRecordWithVault };
