import { join } from 'node:path';
import { INFRA } from './chemins';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

/**
 * Environnement de test CORE-MDM-01.
 *
 * Le fichier runtime est produit par le provisioning RÉEL
 * (`infra/scripts/provision_mdm_01_test_services.py`) : Vault KV v2, Keycloak,
 * PostgreSQL `core_reference_data` et Redis sont les services effectivement
 * provisionnés — aucun double de test n'est substitué.
 *
 * Un port HTTP éphémère (0) est posé par test afin d'éviter tout conflit.
 */
const testRoot = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
process.env.TEST_ROOT = testRoot;
process.env.CORE_KEY_USAGES_FILE = process.env.CORE_KEY_USAGES_FILE
  ?? join(INFRA, 'config/33-key-usages.json');
process.env.OTEL_SDK_DISABLED = 'true';

const fichierRuntimeBase = join(testRoot, 'runtime-mdm-01.json');
// Sans banc provisionné, le setup ne doit PAS faire échouer les tests
// unitaires : on laisse CORE_RUNTIME_FILE non défini (cf. fixtureAvailable).
if (!process.env.CORE_RUNTIME_FILE && existsSync(fichierRuntimeBase)) {
  const base = JSON.parse(readFileSync(fichierRuntimeBase, 'utf8')) as Record<string, unknown>;
  const unique = `${process.pid}-${Date.now()}`;
  const runtime = {
    ...base,
    httpPort: 0,
    redis: { ...(base.redis as Record<string, unknown>), consumerName: `core-mdm-01-test-${unique}` }
  };
  mkdirSync(join(testRoot, 'runtime'), { recursive: true });
  const path = join(testRoot, 'runtime', `jest-mdm-01-${unique}.json`);
  writeFileSync(path, `${JSON.stringify(runtime, null, 2)}\n`, { mode: 0o600 });
  process.env.CORE_RUNTIME_FILE = path;
}

/** Vrai lorsque le banc de test est provisionné (suites d'intégration exécutables). */
export function fixtureAvailable(): boolean {
  return Boolean(process.env.CORE_RUNTIME_FILE);
}
