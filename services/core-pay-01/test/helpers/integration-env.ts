/**
 * Helpers d'intégration RÉELLE — CORE-PAY-01.
 *
 * Aucun mock d'infrastructure : PostgreSQL `AGRIKONNECT_DB_01`,
 * `AGRIKONNECT_DB_OBS`, Vault KV v2 et le service CORE-OBS-01 (HTTP) sont
 * exercés tels quels. Seul le distant fournisseur de paiement — qui n'existe
 * pas en environnement de test — est remplacé par l'adaptateur contrôlé.
 */
import { createHash, randomUUID } from 'crypto';
import { execFileSync } from 'child_process';
import { readFileSync, existsSync } from 'fs';

export const RUNTIME_FILE = '/tmp/agrikonnect-core-mesh-test/runtime-core-pay-01.json';
export const DB_MAIN = 'AGRIKONNECT_DB_01';
export const DB_OBS = 'AGRIKONNECT_DB_OBS';
export const PG_PORT = '55433';
export const PG_HOST = '127.0.0.1';
export const PSQL = '/usr/lib/postgresql/17/bin/psql';

export const PROVIDER_ID = '01a26201-cacf-7536-8fb4-ab8bb882716a';
export const CONFIG_ID = '01a26201-cbd1-764f-8521-ddafbbd7fdb5';

/** UUID v7 déterministe sur le temps courant (ordre lexicographique préservé). */
export function uuidV7(): string {
  const ms = Date.now().toString(16).padStart(12, '0');
  const rand = randomUUID().replace(/-/g, '').slice(12);
  return `${ms.slice(0, 8)}-${ms.slice(8, 12)}-7${rand.slice(0, 3)}-8${rand.slice(4, 7)}-${rand.slice(7, 19)}`;
}

/** Hash de requête pour l'idempotence REST (identique au service). */
export function requestHash(body: unknown): string {
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

/** Exécute une requête SQL et renvoie les lignes (format non aligné, séparateur |). */
export function sql(database: string, query: string): string[] {
  const output = execFileSync(
    PSQL,
    ['-h', PG_HOST, '-p', PG_PORT, '-U', 'postgres', '-d', database, '-At', '-F', '\u0001', '-c', query],
    { encoding: 'utf8' }
  );
  return output.split('\n').filter((line) => line.length > 0);
}

export function sqlRows(database: string, query: string, columns: string[]): Record<string, string>[] {
  return sql(database, query).map((line) => {
    const parts = line.split('\u0001');
    const row: Record<string, string> = {};
    columns.forEach((column, index) => {
      row[column] = parts[index];
    });
    return row;
  });
}

/** Lit une valeur unique (première ligne, première colonne). */
export function sqlValue(database: string, query: string): string | null {
  const lines = sql(database, query);
  return lines.length > 0 ? lines[0] : null;
}

export function readRuntime(): Record<string, any> {
  return JSON.parse(readFileSync(RUNTIME_FILE, 'utf8'));
}

/**
 * Clé client M2M — lue depuis le fichier de secrets de la sandbox,
 * JAMAIS écrite dans le workspace ni dans le livrable.
 */
export function m2mSecret(clientId: string): string {
  const path = '/tmp/agrikonnect-core-mesh-test/secrets/pay-01-m2m-clients.json';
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
  const response = await fetch('http://127.0.0.1:18080/realms/agrikonnect-test/protocol/openid-connect/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body
  });
  if (!response.ok) throw new Error(`Keycloak a refusé ${clientId} (HTTP ${response.status})`);
  const json = (await response.json()) as { access_token: string };
  return json.access_token;
}

export interface ApiResponse {
  status: number;
  body: any;
  headers: Headers;
}

/** Client HTTP du service PAY-01 (processus réellement démarré). */
export async function api(
  method: string,
  path: string,
  options: { token?: string; body?: unknown; idempotencyKey?: string } = {}
): Promise<ApiResponse> {
  const token = options.token ?? (await fetchToken('core-pay-01-api'));
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
  const response = await fetch(`http://127.0.0.1:13010${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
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

/** Attend qu'une condition SQL devienne vraie (journal outbox, transitions). */
export async function waitFor(condition: () => boolean, timeoutMs = 10000, intervalMs = 100): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error('Condition non satisfaite avant expiration du délai.');
}

/** Charge utile d'initiation minimale conforme au contrat OpenAPI. */
export function operationPayload(operationReference: string, overrides: Record<string, unknown> = {}) {
  return {
    providerId: PROVIDER_ID,
    connectorConfigurationId: CONFIG_ID,
    operationReference,
    operationType: 'PAYMENT_COLLECTION',
    amount: '150.7500',
    currency: 'USD', // catalogue R4 (décision fondateur) : CDF ou USD
    requestingService: 'CORE-PAY-01',
    correlationId: uuidV7(),
    ...overrides
  };
}
