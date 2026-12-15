/**
 * `npm run check` — contrôle syntaxique (`node --check`) de tout le code
 * serveur (`src/`), des scripts et des tests. Aucun accès réseau ni base.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const racine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fichiers = (dossier) =>
  readdirSync(dossier).flatMap((nom) => {
    const chemin = path.join(dossier, nom);
    if (statSync(chemin).isDirectory()) return nom === 'node_modules' ? [] : fichiers(chemin);
    return /\.(m?js)$/.test(nom) ? [chemin] : [];
  });

const cibles = ['src', 'scripts', 'tests'].flatMap((d) => fichiers(path.join(racine, d)));
let echecs = 0;
for (const fichier of cibles) {
  try {
    execFileSync(process.execPath, ['--check', fichier], { stdio: 'pipe' });
  } catch (erreur) {
    echecs += 1;
    console.error(`✖ ${path.relative(racine, fichier)}\n${erreur.stderr?.toString() ?? erreur.message}`);
  }
}
console.log(`${cibles.length - echecs}/${cibles.length} fichiers valides (node --check)`);
process.exit(echecs ? 1 : 0);
