/**
 * Base de TEST isolée — schéma PostgreSQL `comm_offline_test` (jamais `public`).
 *
 *   node scripts/test-db/schema-isole.mjs push
 *     1. supprime puis recrée le SEUL schéma `comm_offline_test` (jetable) ;
 *     2. y applique, dans l'ordre, TOUTES les migrations de `prisma/migrations`
 *        (preuve que la chaîne s'applique sur une base vierge) ;
 *     3. vérifie l'absence de dérive entre la base obtenue et `schema.prisma`
 *        (`prisma migrate diff --exit-code`).
 *
 * Source : TEST_DATABASE_URL si défini, sinon DIRECT_URL du .env (connexion de
 * SESSION : le `search_path` reste valable pour tout le SQL brut, ce que le
 * mode transaction d'un pooler ne garantit pas). Le paramètre
 * `schema=comm_offline_test` est IMPOSÉ ; toute autre valeur est refusée.
 * L'URL n'est jamais affichée ni journalisée.
 *
 * Aucune table V1 n'est créée dans ce schéma : toute requête du code vers une
 * table V1 y échouerait (preuve d'absence de dépendance SQL à V1).
 */
import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * Deux cibles possibles, et seulement elles :
 *  - `comm_offline_test` (défaut) : schéma JETABLE, recréé par `push` ;
 *  - `core_communication` (COMM_TEST_TARGET=core_communication) : schéma réel
 *    de COMP-05 dans AGRIKONNECT_DB_02, provisionné par
 *    infra/scripts/provision-test-postgres-core-communication.sh et joint avec
 *    le rôle runtime. Il n'est JAMAIS supprimé : `push` y est refusé.
 */
const CIBLES = Object.freeze(['comm_offline_test', 'core_communication']);
const cible = process.env.COMM_TEST_TARGET || 'comm_offline_test';
if (!CIBLES.includes(cible)) throw new Error(`COMM_TEST_TARGET inconnue : ${cible}`);
export const SCHEMA_TEST = cible;
export const SCHEMA_PROVISIONNE = cible === 'core_communication';

export const urlDeTest = () => {
  const source = process.env.TEST_DATABASE_URL || process.env.DIRECT_URL;
  if (!source) throw new Error('TEST_DATABASE_URL ou DIRECT_URL requis');
  const url = new URL(source);
  url.searchParams.delete('pgbouncer');
  url.searchParams.set('schema', SCHEMA_TEST);
  url.searchParams.set('connection_limit', '3');
  if (url.searchParams.get('schema') !== SCHEMA_TEST) throw new Error('schéma de test non imposé');
  return url.toString();
};

const masquer = (t) => String(t ?? '').replace(/postgres(ql)?:\/\/[^\s"']+/g, 'postgresql://***').replace(/at "[^"]*"/g, 'at "***"').replace(/at `[^`]*`/g, 'at `***`');

const prisma = (args, { muet = false } = {}) => {
  const url = urlDeTest();
  const r = spawnSync('npx', ['prisma', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
    // COMM_MIGRATION_DATABASE_URL : directUrl du schéma, posé ICI sur la base de test seulement.
    env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url, COMM_MIGRATION_DATABASE_URL: url },
  });
  if (!muet) {
    process.stdout.write(masquer(r.stdout));
    process.stderr.write(masquer(r.stderr));
  }
  return { code: r.status ?? 1, sortie: masquer(r.stdout), erreur: masquer(r.stderr) };
};

/** Exécute un script SQL dans le schéma de test (search_path forcé en tête). */
const executer = (sql, etiquette) => {
  const fichier = path.join(os.tmpdir(), `comm-test-${process.pid}-${etiquette}.sql`);
  fs.writeFileSync(fichier, `SET search_path TO ${SCHEMA_TEST};\n${sql}`);
  try {
    return prisma(['db', 'execute', '--file', fichier, '--schema', 'prisma/schema.prisma']).code;
  } finally {
    fs.rmSync(fichier, { force: true });
  }
};

if (process.argv[2] === 'push' && SCHEMA_PROVISIONNE) {
  console.error('✗ core_communication est provisionné par l’infrastructure : jamais supprimé ni recréé ici.');
  process.exit(1);
}

if (process.argv[2] === 'push') {
  // 1. Schéma de test jetable : supprimé et recréé (jamais `public`).
  if (executer(`DROP SCHEMA IF EXISTS ${SCHEMA_TEST} CASCADE;\nCREATE SCHEMA ${SCHEMA_TEST};`, 'reset') !== 0) process.exit(1);

  // 2. Chaîne de migrations complète, dans l'ordre.
  const dossier = path.join('prisma', 'migrations');
  const migrations = fs.readdirSync(dossier).filter((d) => fs.existsSync(path.join(dossier, d, 'migration.sql'))).sort();
  for (const m of migrations) {
    const code = executer(fs.readFileSync(path.join(dossier, m, 'migration.sql'), 'utf8'), m);
    if (code !== 0) {
      console.error(`✗ migration ${m} en échec`);
      process.exit(code);
    }
    console.log(`  ✓ ${m}`);
  }

  // 3. Aucune dérive : la base issue des migrations = schema.prisma.
  //    L'URL n'est JAMAIS passée en argument : sous Windows (shell), `cmd.exe`
  //    couperait l'URL à chaque `&` de ses paramètres. `--from-schema-datasource`
  //    lit la datasource dans l'environnement, imposé ci-dessus au schéma de test.
  const diff = prisma(['migrate', 'diff', '--from-schema-datasource', 'prisma/schema.prisma', '--to-schema-datamodel', 'prisma/schema.prisma', '--exit-code'], { muet: true });
  if (diff.code === 0) {
    console.log(`  ✓ aucune dérive entre les ${migrations.length} migrations et schema.prisma`);
    process.exit(0);
  }
  console.error(diff.code === 2
    ? `✗ dérive détectée entre les migrations et schema.prisma :\n${diff.sortie}`
    : `✗ comparaison impossible (code ${diff.code}) :\n${diff.sortie}${diff.erreur}`);
  process.exit(1);
}
