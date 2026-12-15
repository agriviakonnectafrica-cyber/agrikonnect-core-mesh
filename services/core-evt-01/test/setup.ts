import { join } from 'node:path';
import { INFRA } from './chemins';
import 'reflect-metadata';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * Environnement de test CORE-EVT-01.
 *
 * Même standard que les autres services CORE-MESH : la suite est AUTONOME.
 * Si l'appelant ne fournit pas de runtime, un runtime de test est dérivé du
 * fichier provisionné `runtime-core-evt-01.json` (jamais de valeur implicite
 * en code), avec un port éphémère et un nom de consommateur unique par
 * exécution pour éviter toute collision entre suites.
 *
 * Les DEUX variables exigées par la configuration (aucune n'est implicite) :
 *   - CORE_RUNTIME_FILE      : réglages runtime (Vault, base, OIDC, Redis)
 *   - CORE_KEY_USAGES_FILE   : catalogue des 33 usages de clés
 */
const testRoot = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
process.env.TEST_ROOT = testRoot;

process.env.CORE_KEY_USAGES_FILE =
  process.env.CORE_KEY_USAGES_FILE ?? join(INFRA, 'config/33-key-usages.json');

const fichierRuntimeBase = join(testRoot, 'runtime-core-evt-01.json');
// Sans banc provisionné, le setup ne doit PAS faire échouer les tests
// unitaires : on laisse CORE_RUNTIME_FILE non défini (cf. fixtureAvailable).
if (!process.env.CORE_RUNTIME_FILE && existsSync(fichierRuntimeBase)) {
  const base = JSON.parse(readFileSync(fichierRuntimeBase, 'utf8')) as Record<string, unknown>;
  const unique = `${process.pid}-${Date.now()}`;
  const runtime = {
    ...base,
    httpPort: 0,
    redis: { ...(base.redis as Record<string, unknown>), consumerName: `core-evt-01-test-${unique}` },
    audit: {
      ...(base.audit as Record<string, unknown>),
      proofDirectory: join(testRoot, 'proofs-evt-01', `jest-${unique}`, 'main'),
      anchorCopyDirectories: [
        join(testRoot, 'proofs-evt-01', `jest-${unique}`, 'offline-A'),
        join(testRoot, 'proofs-evt-01', `jest-${unique}`, 'offline-B')
      ]
    }
  };
  mkdirSync(join(testRoot, 'runtime'), { recursive: true });
  const path = join(testRoot, 'runtime', `jest-evt-01-${unique}.json`);
  writeFileSync(path, `${JSON.stringify(runtime, null, 2)}\n`, { mode: 0o600 });
  process.env.CORE_RUNTIME_FILE = path;
}

/** Vrai lorsque le banc de test est provisionné (suites d'intégration exécutables). */
export function fixtureAvailable(): boolean {
  return Boolean(process.env.CORE_RUNTIME_FILE);
}
