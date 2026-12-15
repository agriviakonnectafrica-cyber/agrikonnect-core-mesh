import { join } from 'node:path';
import { INFRA } from './chemins';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * Setup des tests CORE-OBS-01.
 *
 * Deux modes doivent coexister :
 *  - tests UNITAIRES : aucun accès à l'infrastructure. Le setup ne doit rien
 *    exiger du disque et ne jamais échouer si le banc de test est absent.
 *  - tests d'INTÉGRATION : un banc PostgreSQL/Redis/Vault/Keycloak doit être
 *    provisionné (infra/scripts/provision_obs_01_test_services.py) et produit
 *    `<TEST_ROOT>/runtime-settings.json`.
 *
 * Le runtime dérivé n'est donc construit que si le fichier de base existe.
 * En son absence, on laisse simplement CORE_RUNTIME_FILE non défini : les
 * suites unitaires s'exécutent, les suites d'intégration échoueront avec un
 * message explicite plutôt qu'un ENOENT opaque à l'import du module.
 */
const testRoot = process.env.TEST_ROOT ?? join(process.cwd(), '.test-runtime', 'obs-01');

process.env.CORE_KEY_USAGES_FILE =
  process.env.CORE_KEY_USAGES_FILE ?? join(INFRA, 'config/33-key-usages.json');

const baseRuntime = join(testRoot, 'runtime-settings.json');

if (!process.env.CORE_RUNTIME_FILE && existsSync(baseRuntime)) {
  const base = JSON.parse(readFileSync(baseRuntime, 'utf8')) as Record<string, unknown>;
  const unique = `${process.pid}-${Date.now()}`;
  const runtime = {
    ...base,
    httpPort: 0,
    redis: {
      ...(base.redis as Record<string, unknown>),
      stream: `test.audit.recorded.${unique}`
    },
    audit: {
      ...(base.audit as Record<string, unknown>),
      proofDirectory: join(testRoot, 'proofs', `jest-${unique}`, 'main'),
      anchorCopyDirectories: [
        join(testRoot, 'proofs', `jest-${unique}`, 'offline-A'),
        join(testRoot, 'proofs', `jest-${unique}`, 'offline-B')
      ]
    }
  };
  mkdirSync(join(testRoot, 'runtime'), { recursive: true });
  const path = join(testRoot, 'runtime', `jest-runtime-${unique}.json`);
  writeFileSync(path, `${JSON.stringify(runtime, null, 2)}\n`, { mode: 0o600 });
  process.env.CORE_RUNTIME_FILE = path;
}

process.env.TEST_ROOT = testRoot;

/**
 * Hors d'un banc provisionné, les suites d'INTÉGRATION doivent s'annoncer
 * comme telles. `describeIntegration` n'est exécuté qu'à la condition que
 * CORE_RUNTIME_FILE soit défini ; sinon les cas sont marqués « skipped ».
 */
export function fixtureAvailable(): boolean {
  return Boolean(process.env.CORE_RUNTIME_FILE);
}
