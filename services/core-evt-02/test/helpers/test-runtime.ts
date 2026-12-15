import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Contexte d'intégration CORE-EVT-02 — services RÉELS uniquement.
 *
 * Aucun double d'infrastructure n'est substitué : PostgreSQL (cluster de test
 * sur 55433), Redis (56380), Vault (18200) et Keycloak (18080) sont les
 * services effectivement provisionnés par `infra/scripts/provision_evt_02_*`.
 */
export const TEST_ROOT = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
export const KEYCLOAK_URL = process.env.KEYCLOAK_URL ?? 'http://127.0.0.1:18080';
export const REALM = 'agrikonnect-test';
export const PG_PORT = 55433;
export const REDIS_PORT = 56380;

export function secretFile(name: string): string {
  return join(TEST_ROOT, 'secrets', name);
}

export function runtimeSettings(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(TEST_ROOT, 'runtime-core-evt-02.json'), 'utf8')) as Record<string, unknown>;
}

/** Fichier runtime dédié à une suite : port éphémère, consommateur Redis unique. */
export function writeSuiteRuntime(suffix: string): string {
  const base = runtimeSettings();
  const unique = `${suffix}-${process.pid}-${Date.now()}`;
  const runtime = {
    ...base,
    httpPort: 0,
    redis: { ...(base.redis as Record<string, unknown>), consumerName: `core-evt-02-${unique}` }
  };
  const dir = join(TEST_ROOT, 'runtime');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `jest-${unique}.json`);
  writeFileSync(path, `${JSON.stringify(runtime, null, 2)}\n`, { mode: 0o600 });
  return path;
}

/** Jeton M2M réel obtenu auprès de Keycloak. */
export async function m2mToken(clientId: string): Promise<string> {
  const secrets = JSON.parse(readFileSync(secretFile('evt-02-m2m-clients.json'), 'utf8')) as Record<string, string>;
  const secret = secrets[clientId];
  if (!secret) throw new Error(`Client M2M inconnu : ${clientId}`);
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret });
  const response = await fetch(`${KEYCLOAK_URL}/realms/${REALM}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body
  });
  if (!response.ok) throw new Error(`Obtention de jeton refusée : ${response.status}`);
  const payload = await response.json() as { access_token?: string };
  if (!payload.access_token) throw new Error('Jeton M2M absent.');
  return payload.access_token;
}

export function decoderJwt(token: string): Record<string, unknown> {
  const part = token.split('.')[1]!;
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as Record<string, unknown>;
}

export function connectorPassword(): string {
  return readFileSync(secretFile('evt-02-connector-password.txt'), 'utf8').trim();
}

export function dbPassword(role: 'runtime' | 'migrator'): string {
  const file = JSON.parse(readFileSync(secretFile('evt-02-db-passwords.json'), 'utf8')) as Record<string, string>;
  return file[role]!;
}
