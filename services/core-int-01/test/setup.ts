/**
 * Environnement de test CORE-INT-01 — pas de secret, pas de réseau au chargement.
 *
 * Les fichiers d'environnement sont résolus depuis le banc provisionné
 * (`TEST_ROOT`), jamais depuis un chemin absolu codé en dur : c'est la leçon
 * des Lots 6 et 7 (adéquation au dépôt client).
 *
 * Sans banc provisionné, le setup NE DOIT PAS faire échouer les tests
 * unitaires : CORE_RUNTIME_FILE reste indéfini et les unitaires n'utilisent
 * aucune dépendance d'infrastructure.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { INFRA } from './chemins';

process.env.TZ = 'UTC';
process.env.NODE_ENV = 'test';

const testRoot = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';
process.env.TEST_ROOT = testRoot;
process.env.CORE_KEY_USAGES_FILE = process.env.CORE_KEY_USAGES_FILE ?? join(INFRA, 'config/33-key-usages.json');

const runtimePath = join(testRoot, 'runtime-core-int-01.json');
if (!process.env.CORE_RUNTIME_FILE && existsSync(runtimePath)) {
  process.env.CORE_RUNTIME_FILE = runtimePath;
}
