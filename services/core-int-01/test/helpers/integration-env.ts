/**
 * Helpers d'intégration RÉELLE — CORE-INT-01.
 *
 * Aucun mock d'infrastructure : PostgreSQL `AGRIKONNECT_DB_02` (schéma
 * `core_external_integration`, V001→V005), Vault KV v2 (credentials et
 * paramètres), Vault Transit (HMAC d'audit), Keycloak (jetons M2M) et
 * CORE-OBS-01 (HTTP, base `AGRIKONNECT_DB_01`) sont exercés tels quels.
 *
 * CHEMINS : aucune racine absolue de développeur n'est codée en dur. Le banc
 * est localisé par `TEST_ROOT` (défaut documenté) et `psql` par variable
 * d'environnement avec repli sur le PATH — leçon des Lots 6 et 7.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const TEST_ROOT = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
export const RUNTIME_FILE = join(TEST_ROOT, 'runtime-core-int-01.json');
export const SECRETS_DIR = join(TEST_ROOT, 'secrets');

/*
 * Porte Q20-C : le banc est en scram-sha-256. psql s'authentifie par le fichier
 * libpq dérivé de la source unique (`infra/scripts/secrets-banc-pg.sh`), jamais
 * par un mot de passe écrit dans le test.
 */
if (!process.env.PGPASSFILE && existsSync(join(SECRETS_DIR, 'pgpass'))) {
  process.env.PGPASSFILE = join(SECRETS_DIR, 'pgpass');
}

/** Mot de passe d'un rôle du banc, lu à la source unique (`<fichier>.json` : runtime / migrator). */
export function motDePasseRole(fichier: string, cle: 'runtime' | 'migrator'): string {
  const valeur = JSON.parse(readFileSync(join(SECRETS_DIR, fichier), 'utf8'))[cle];
  if (typeof valeur !== 'string' || valeur.length < 16) throw new Error(`mot de passe de banc absent : ${fichier}/${cle}`);
  return valeur;
}

export const DB_MAIN = 'AGRIKONNECT_DB_02';
// Unification CORE-MESH (2026-12-15) : une SEULE instance CORE-OBS-01 sur le banc,
// dont le schéma core_audit_event vit dans AGRIKONNECT_DB_OBS, comme pour les sept
// autres services (cf. CORE-LOT6-R1-EVIDENCE-001 §5, défaut 1). Surchargeable.
export const DB_OBS = process.env.CORE_OBS_DATABASE ?? 'AGRIKONNECT_DB_OBS';
export const SCHEMA = 'core_external_integration';
export const SCHEMA_OBS = 'core_audit_event';
export const PG_PORT = process.env.PGPORT ?? '55433';
export const PG_HOST = process.env.PGHOST ?? '127.0.0.1';

export const KEYCLOAK_URL = process.env.KEYCLOAK_URL ?? 'http://127.0.0.1:18080';
export const REALM = 'agrikonnect-test';
export const SERVICE_PORT = Number(process.env.CORE_INT_01_PORT ?? 13030);
export const VAULT_ADDR = process.env.VAULT_ADDR ?? 'http://127.0.0.1:18200';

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

/** Secret lu depuis le banc, jamais depuis le dépôt. */
export function benchSecret(name: string): string {
  const path = join(SECRETS_DIR, name);
  if (!existsSync(path)) throw new Error(`Secret de banc absent : ${path}`);
  return readFileSync(path, 'utf8').trim();
}

export interface ApiResponse {
  status: number;
  body: any;
  headers: Headers;
}

export interface SendOptions {
  token?: string;
  headers?: Record<string, string>;
  body?: unknown;
  idempotencyKey?: string;
  rawBody?: string;
}

let cachedToken: string | undefined;

export async function fetchToken(clientId = 'core-int-01-service', secretName = 'int01-m2m-client.json'): Promise<string> {
  const creds = JSON.parse(benchSecret(secretName)) as Record<string, string>;
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: creds[clientId] ?? ''
  });
  const response = await fetch(`${KEYCLOAK_URL}/realms/${REALM}/protocol/openid-connect/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body
  });
  if (!response.ok) throw new Error(`Keycloak a refusé ${clientId} (HTTP ${response.status})`);
  return ((await response.json()) as { access_token: string }).access_token;
}

async function token(): Promise<string> {
  if (!cachedToken) cachedToken = await fetchToken();
  return cachedToken;
}

/** Appel HTTP au service réellement démarré. */
export async function api(method: string, path: string, options: SendOptions = {}): Promise<ApiResponse> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  headers.authorization = `Bearer ${options.token ?? (await token())}`;
  if (options.rawBody !== undefined) {
    headers['content-type'] = headers['content-type'] ?? 'application/json';
  } else if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  if (options.idempotencyKey) headers['idempotency-key'] = options.idempotencyKey;
  const response = await fetch(`http://127.0.0.1:${SERVICE_PORT}${path}`, {
    method,
    headers,
    body:
      options.rawBody !== undefined
        ? options.rawBody
        : options.body === undefined
          ? undefined
          : JSON.stringify(options.body)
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

export async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 30_000, stepMs = 250): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate()) return;
    if (Date.now() > deadline) throw new Error('Condition non satisfaite dans le délai imparti.');
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
}

export function uuid(): string {
  return crypto.randomUUID();
}

/** Fixture de définition d'intégration (code unique par appel). */
export function definitionBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const suffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`.toUpperCase();
  return {
    integrationCode: `INT-${suffix}`,
    integrationName: 'Synchronisation de test',
    integrationType: 'IMPORT',
    externalSystem: 'ERP-TEST',
    direction: 'INBOUND',
    ...overrides
  };
}

export function connectorBody(definitionId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    integrationDefinitionId: definitionId,
    configurationCode: `CONN-${Date.now().toString(36).toUpperCase()}`,
    configurationVersion: 1,
    environment: 'TEST',
    endpointReference: 'https://erp.example.tn/api/v1',
    // Référence Vault, JAMAIS une valeur de secret.
    credentialsReference: 'core/int-01/connectors/erp-legacy/credentials',
    configurationParameters: { batchSize: 250 },
    ...overrides
  };
}

export function transformationBody(definitionId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    integrationDefinitionId: definitionId,
    transformationCode: `TRANS-${Date.now().toString(36).toUpperCase()}`,
    transformationVersion: '1.0.0',
    sourceFormat: 'JSON',
    targetFormat: 'JSON',
    transformationRules: {
      version: '1.0.0',
      rules: [
        { operation: 'SET_CONSTANT', target: 'origine', value: 'ERP' },
        { operation: 'UPPER_CASE', target: 'sku' }
      ]
    },
    ...overrides
  };
}

export function executionBody(
  definitionId: string,
  connectorId: string,
  transformationId: string | null,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    integrationDefinitionId: definitionId,
    connectorConfigurationId: connectorId,
    ...(transformationId ? { transformationDefinitionId: transformationId } : {}),
    executionReference: `EXEC-${Date.now()}-${Math.floor(Math.random() * 10_000)}`,
    requestingService: 'core-mdm-01',
    correlationId: uuid(),
    ...overrides
  };
}
