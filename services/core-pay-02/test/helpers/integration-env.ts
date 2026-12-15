/**
 * Helpers d'intégration RÉELLE — CORE-PAY-02.
 *
 * Aucun mock d'infrastructure : PostgreSQL `AGRIKONNECT_DB_01` (schéma
 * `core_payment_webhook`), `AGRIKONNECT_DB_OBS`, Vault KV v2 (secrets
 * fournisseur), Vault Transit (audit), Keycloak (jetons M2M) et CORE-OBS-01
 * (HTTP) sont exercés tels quels.
 *
 * CHEMINS : aucune racine absolue de développeur n'est codée en dur. Le banc est
 * localisé par `TEST_ROOT` (défaut documenté), et le psql est localisé par
 * variable d'environnement avec repli sur le binaire standard du PATH — c'est
 * l'adéquation au dépôt client que le Lot 6 a apprise à vérifier.
 */
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const TEST_ROOT = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
export const RUNTIME_FILE = join(TEST_ROOT, 'runtime-core-pay-02.json');
export const PROVIDERS_FILE = join(TEST_ROOT, 'config/pay-02-providers.json');
export const SECRETS_DIR = join(TEST_ROOT, 'secrets');

export const DB_MAIN = 'AGRIKONNECT_DB_01';
export const DB_OBS = 'AGRIKONNECT_DB_OBS';
export const SCHEMA = 'core_payment_webhook';
export const PG_PORT = process.env.PGPORT ?? '55433';
export const PG_HOST = process.env.PGHOST ?? '127.0.0.1';

/** psql : variable d'environnement d'abord, puis PATH (portabilité client). */
function psqlBinary(): string {
  if (process.env.PSQL_BIN) return process.env.PSQL_BIN;
  for (const candidate of ['/usr/lib/postgresql/17/bin/psql', 'psql']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      /* essayer le suivant */
    }
  }
  return 'psql';
}

export const PSQL = psqlBinary();

export const OBS_URL = process.env.CORE_OBS_URL ?? 'http://127.0.0.1:13001';
export const KEYCLOAK_URL = process.env.KEYCLOAK_URL ?? 'http://127.0.0.1:18080';
export const REALM = 'agrikonnect-test';
export const SERVICE_PORT = 13020;

/** Exécute une requête SQL et renvoie les lignes (séparateur \u0001). */
export function sql(database: string, query: string): string[] {
  const output = execFileSync(
    PSQL,
    ['-h', PG_HOST, '-p', PG_PORT, '-U', 'postgres', '-d', database, '-At', '-F', '\u0001', '-c', query],
    { encoding: 'utf8' }
  );
  return output.split('\n').filter((line) => line.length > 0);
}

export function sqlValue(database: string, query: string): string | null {
  const lines = sql(database, query);
  return lines.length > 0 ? lines[0]! : null;
}

export function sqlRows(database: string, query: string, columns: string[]): Record<string, string>[] {
  return sql(database, query).map((line) => {
    const parts = line.split('\u0001');
    const row: Record<string, string> = {};
    columns.forEach((column, index) => {
      row[column] = parts[index] ?? '';
    });
    return row;
  });
}

export function readRuntime(): Record<string, unknown> {
  return JSON.parse(readFileSync(RUNTIME_FILE, 'utf8')) as Record<string, unknown>;
}

export interface ProviderFixture {
  providerCode: string;
  environment: string;
  secret: string;
}

/**
 * Charge les secrets de signature fournisseur depuis le banc (hors dépôt).
 * Le secret ne quitte jamais la mémoire du test : il sert à SIGNER, jamais à
 * être écrit dans une assertion ou un journal.
 */
export function providerFixtures(): ProviderFixture[] {
  const catalog = JSON.parse(readFileSync(PROVIDERS_FILE, 'utf8')) as {
    providers: Array<{ providerCode: string; environment: string; secretRef: string }>;
  };
  const secretsPath = join(SECRETS_DIR, 'pay-02-provider-secrets.json');
  const known = JSON.parse(readFileSync(secretsPath, 'utf8')) as Record<string, string>;
  return catalog.providers.map((provider) => {
    const key = `${provider.providerCode}/${provider.environment}`;
    const secret = known[key];
    if (!secret) throw new Error(`Secret fournisseur absent du banc : ${key}`);
    return { providerCode: provider.providerCode, environment: provider.environment, secret };
  });
}

export function m2mSecret(clientId: string): string {
  const path = join(SECRETS_DIR, 'pay-02-m2m-clients.json');
  if (!existsSync(path)) throw new Error(`Secrets M2M absents : ${path}`);
  const secrets = JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>;
  const secret = secrets[clientId];
  if (!secret) throw new Error(`Client M2M inconnu : ${clientId}`);
  return secret;
}

export async function fetchToken(clientId: string): Promise<string> {
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: m2mSecret(clientId)
  });
  const response = await fetch(`${KEYCLOAK_URL}/realms/${REALM}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body
  });
  if (!response.ok) throw new Error(`Keycloak a refusé ${clientId} (HTTP ${response.status})`);
  return ((await response.json()) as { access_token: string }).access_token;
}

/** Signature de webhook telle que le fournisseur la produirait. */
export function signWebhook(secret: string, timestampSeconds: number, rawBody: string): string {
  return createHmac('sha256', secret)
    .update(Buffer.concat([Buffer.from(`${timestampSeconds}.`, 'utf8'), Buffer.from(rawBody, 'utf8')]))
    .digest('hex');
}

export interface ApiResponse {
  status: number;
  body: any;
  headers: Headers;
}

export interface SendOptions {
  token?: string;
  rawBody?: string;
  headers?: Record<string, string>;
  body?: unknown;
  idempotencyKey?: string;
}

/** Appel HTTP au service PAY-02 (processus réellement démarré). */
export async function api(method: string, path: string, options: SendOptions = {}): Promise<ApiResponse> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  else if (!options.rawBody && !options.body) headers.authorization = `Bearer ${await fetchToken('core-pay-02-reader')}`;
  if (options.rawBody !== undefined) {
    headers['content-type'] = headers['content-type'] ?? 'application/json';
  } else if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
  const response = await fetch(`http://127.0.0.1:${SERVICE_PORT}${path}`, {
    method,
    headers,
    body: options.rawBody !== undefined ? options.rawBody : options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  const text = await response.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* réponse non JSON tolérée */
  }
  return { status: response.status, body, headers: response.headers };
}

/** Corps de webhook minimal d'un fournisseur. */
export function webhookBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    notificationType: 'payment.captured',
    transactionId: `TX-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`,
    amount: '150.7500',
    currency: 'TND',
    ...overrides
  });
}

/** Envoie un webhook valide signé ; retourne la réponse HTTP. */
export async function postSignedWebhook(
  fixture: ProviderFixture,
  rawBody: string,
  options: { notificationId?: string; timestampSeconds?: number; signature?: string } = {}
): Promise<ApiResponse> {
  const timestamp = options.timestampSeconds ?? Math.floor(Date.now() / 1000);
  const signature = options.signature ?? signWebhook(fixture.secret, timestamp, rawBody);
  const headers: Record<string, string> = {
    'x-provider-signature': `sha256=${signature}`,
    'x-provider-timestamp': String(timestamp),
    'content-type': 'application/json'
  };
  if (options.notificationId) headers['x-provider-notification-id'] = options.notificationId;
  return api('POST', `/api/v1/payment-webhooks/${fixture.providerCode}/${fixture.environment}`, {
    rawBody,
    headers
  });
}

/** Attend qu'une condition SQL devienne vraie. */
export async function waitFor(condition: () => boolean, timeoutMs = 10_000, intervalMs = 100): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error('Condition non satisfaite avant expiration du délai.');
}

/** UUID v7 déterministe sur le temps courant. */
export function uuidV7(): string {
  const ms = Date.now().toString(16).padStart(12, '0');
  const rand = Math.random().toString(16).slice(2).padEnd(12, '0');
  return `${ms.slice(0, 8)}-${ms.slice(8, 12)}-7${rand.slice(0, 3)}-8${rand.slice(4, 7)}-${rand.slice(7, 19)}`;
}
