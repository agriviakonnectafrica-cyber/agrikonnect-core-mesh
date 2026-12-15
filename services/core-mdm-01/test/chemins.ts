import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * Résolution portable de la racine du dépôt CORE-MESH.
 * Remonte depuis ce fichier jusqu'au dossier contenant `package.json` + `infra/`.
 * Aucun chemin absolu codé en dur : fonctionne sous Linux, macOS et Windows/Git Bash.
 */
export function racineDepot(): string {
  let courant = resolve(__dirname);
  for (;;) {
    if (existsSync(join(courant, 'package.json')) && existsSync(join(courant, 'infra'))) return courant;
    const parent = dirname(courant);
    if (parent === courant) throw new Error(`Racine CORE-MESH introuvable depuis ${__dirname}`);
    courant = parent;
  }
}

export const RACINE = racineDepot();
export const CONTRATS = join(RACINE, 'contracts');
export const INFRA = join(RACINE, 'infra');
