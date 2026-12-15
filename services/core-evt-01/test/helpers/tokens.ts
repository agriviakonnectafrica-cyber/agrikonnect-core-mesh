import { join } from 'node:path';
import { INFRA } from '../chemins';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const testRoot = process.env['TEST_ROOT'] ?? '/tmp/agrikonnect-core-mesh-test';

export type Evt1Client =
  | 'core-evt-01-reader' | 'core-evt-01-editor' | 'core-evt-01-validator'
  | 'core-evt-01-publisher' | 'core-evt-01-admin' | 'core-evt-01-editor-publisher';

interface CachedToken {
  value: string;
  expiresAtMs: number;
}

/**
 * Les suites sont longues (infrastructure de test sous pression mémoire) :
 * un jeton par requête finirait par expirer en cours de test. On cache donc
 * les jetons avec une marge de 60 s sur leur durée de vie réelle.
 */
const cache = new Map<string, CachedToken>();

/**
 * L'environnement de test plafonne à 2 Go : Keycloak (JVM) peut être tué par
 * l'OOM entre deux suites. On le relance alors via le script d'infrastructure
 * plutôt que d'échouer — le test doit prouver le comportement du service,
 * pas la robustesse de l'hôte.
 */
async function ensureKeycloak(): Promise<void> {
  try {
    const probe = await fetch('http://127.0.0.1:18080/realms/master', { signal: AbortSignal.timeout(4000) });
    if (probe.status < 500) return;
  } catch {
    /* non disponible : on relance */
  }
  execFileSync(join(INFRA, 'scripts/ensure-keycloak.sh'), [], { stdio: 'inherit' });
}

export async function m2mToken(clientId: Evt1Client): Promise<string> {
  const cached = cache.get(clientId);
  if (cached && cached.expiresAtMs - 60_000 > Date.now()) return cached.value;

  await ensureKeycloak();
  const secrets = JSON.parse(readFileSync(`${testRoot}/secrets/evt-01-m2m-clients.json`, 'utf8')) as Record<string, string>;
  const secret = secrets[clientId];
  if (!secret) throw new Error(`Secret de test absent pour ${clientId}`);

  const response = await fetch('http://127.0.0.1:18080/realms/agrikonnect-test/protocol/openid-connect/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret })
  });
  if (!response.ok) throw new Error(`Émission de jeton refusée pour ${clientId} : ${response.status}`);
  const body = await response.json() as { access_token?: string; expires_in?: number };
  if (!body.access_token) throw new Error(`Jeton absent pour ${clientId}`);

  cache.set(clientId, {
    value: body.access_token,
    expiresAtMs: Date.now() + (body.expires_in ?? 300) * 1000
  });
  return body.access_token;
}

export async function allTokens(): Promise<Record<'reader' | 'editor' | 'validator' | 'publisher' | 'admin' | 'editorPublisher', string>> {
  const [reader, editor, validator, publisher, admin, editorPublisher] = await Promise.all([
    m2mToken('core-evt-01-reader'),
    m2mToken('core-evt-01-editor'),
    m2mToken('core-evt-01-validator'),
    m2mToken('core-evt-01-publisher'),
    m2mToken('core-evt-01-admin'),
    m2mToken('core-evt-01-editor-publisher')
  ]);
  return { reader, editor, validator, publisher, admin, editorPublisher };
}
