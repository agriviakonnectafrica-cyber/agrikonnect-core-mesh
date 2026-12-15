/**
 * Environnement de test CORE-PAY-02 — pas de secret, pas de réseau au chargement.
 *
 * Le catalogue fournisseur et le fichier runtime sont résolus depuis le banc
 * provisionné (`TEST_ROOT`), jamais depuis un chemin absolu codé en dur.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { INFRA } from './chemins';

process.env.TZ = 'UTC';
process.env.NODE_ENV = 'test';

const testRoot = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
process.env.TEST_ROOT = testRoot;
process.env.CORE_KEY_USAGES_FILE = process.env.CORE_KEY_USAGES_FILE ?? join(INFRA, 'config/33-key-usages.json');

// Catalogue fournisseur : donnée d'environnement (fail-closed si absente).
process.env.CORE_PAY_02_PROVIDERS_FILE = process.env.CORE_PAY_02_PROVIDERS_FILE
  ?? join(testRoot, 'config/pay-02-providers.json');

// Sans banc provisionné, le setup NE DOIT PAS faire échouer les tests
// unitaires : on laisse CORE_RUNTIME_FILE non défini (cf. helper d'intégration).
const runtimePath = join(testRoot, 'runtime-core-pay-02.json');
if (!process.env.CORE_RUNTIME_FILE && existsSync(runtimePath)) {
  process.env.CORE_RUNTIME_FILE = runtimePath;
}
