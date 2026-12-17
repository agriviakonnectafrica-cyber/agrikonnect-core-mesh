/**
 * `check:imports-dynamiques` (Phase 4, P4-4) — un nom importé dynamiquement
 * doit exister dans le module cible.
 *
 * Défaut visé : `const { revokeSessions } = await import('./x.js')` alors que
 * `x.js` n'exporte plus `revokeSessions`. `node --check` et ESLint ne le voient
 * pas : la variable vaut `undefined` et l'appel plante seulement à l'exécution,
 * sur le chemin concerné (cas `auth.service.js:849` de V1 pendant l'intégration).
 *
 * Méthode 100 % statique (aucun module n'est exécuté, donc aucun effet de bord
 * ni lecture d'environnement) :
 *  1. repérer dans `src/` les formes
 *       const { a, b: c } = await import('<relatif>')
 *       (await import('<relatif>')).a
 *       const m = await import('<relatif>')   puis   m.a   dans le même fichier
 *  2. lire les exports du module cible (`export function|const|let|class|async function`,
 *     `export { a, b as c }`, `export default`), en suivant `export * from` et
 *     `export { … } from` ;
 *  3. échec si un nom demandé n'est pas exporté, ou si la cible est introuvable.
 * Les paquets (`qrcode`…) et les chemins calculés ne sont pas analysables : ils
 * sont comptés à part, jamais signalés en faute.
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Racine analysée : celle du backend, ou un dossier passé en argument (tests).
const racine = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dossierSource = path.join(racine, 'src');

/** Liste récursive des fichiers JavaScript d'un dossier. */
const fichiers = (dossier) =>
  readdirSync(dossier).flatMap((nom) => {
    const chemin = path.join(dossier, nom);
    if (statSync(chemin).isDirectory()) return nom === 'node_modules' ? [] : fichiers(chemin);
    return /\.(m?js)$/.test(nom) ? [chemin] : [];
  });

/** Retire les commentaires pour ne pas analyser du code commenté. */
const sansCommentaires = (texte) =>
  texte.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

/** Numéro de ligne (base 1) d'une position dans le texte. */
const ligneDe = (texte, index) => texte.slice(0, index).split('\n').length;

const cacheExports = new Map();

/** Ensemble des noms exportés par un module (exports ré-émis compris). */
function exportsDe(fichier, pile = new Set()) {
  if (cacheExports.has(fichier)) return cacheExports.get(fichier);
  if (pile.has(fichier)) return new Set(); // cycle de ré-export : déjà en cours
  pile.add(fichier);
  const code = sansCommentaires(readFileSync(fichier, 'utf8'));
  const noms = new Set();
  for (const m of code.matchAll(/export\s+(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g)) {
    noms.add(m[1]);
  }
  // export const { a, b } = … (déstructuration exportée)
  for (const m of code.matchAll(/export\s+(?:const|let|var)\s+\{([^}]*)\}\s*=/g)) {
    for (const partie of m[1].split(',')) {
      const nom = partie.split(':').pop().split('=')[0].trim();
      if (nom) noms.add(nom);
    }
  }
  if (/export\s+default\b/.test(code)) noms.add('default');
  // export { a, b as c } [from '…']
  for (const m of code.matchAll(/export\s*\{([^}]*)\}\s*(?:from\s*['"]([^'"]+)['"])?/g)) {
    for (const partie of m[1].split(',')) {
      const morceaux = partie.trim().split(/\s+as\s+/);
      const nom = (morceaux[1] ?? morceaux[0]).trim();
      if (nom) noms.add(nom);
    }
  }
  // export * from '…' : on suit les modules relatifs
  for (const m of code.matchAll(/export\s*\*\s*from\s*['"](\.[^'"]+)['"]/g)) {
    const cible = path.resolve(path.dirname(fichier), m[1]);
    if (existsSync(cible)) for (const n of exportsDe(cible, pile)) if (n !== 'default') noms.add(n);
  }
  cacheExports.set(fichier, noms);
  return noms;
}

/** Noms extraits d'un motif de déstructuration `{ a, b: c, d = 1 }`. */
const nomsDestructures = (motif) =>
  motif
    .split(',')
    .map((p) => p.split(':')[0].split('=')[0].trim())
    .filter((n) => n && !n.startsWith('...'));

const fautes = [];
let analyses = 0;
let nonAnalysables = 0;

for (const fichier of fichiers(dossierSource)) {
  const code = sansCommentaires(readFileSync(fichier, 'utf8'));
  const relatif = path.relative(racine, fichier).replaceAll('\\', '/');
  const demandes = []; // { specifiant, noms[], index }

  for (const m of code.matchAll(/const\s*\{([^}]*)\}\s*=\s*(?:[^;=]*\?\?\s*)?\(?\s*await\s+import\(\s*(['"])([^'"]+)\2\s*\)/g)) {
    demandes.push({ specifiant: m[3], noms: nomsDestructures(m[1]), index: m.index });
  }
  for (const m of code.matchAll(/\(\s*await\s+import\(\s*(['"])([^'"]+)\1\s*\)\s*\)\s*\.\s*([A-Za-z_$][\w$]*)/g)) {
    demandes.push({ specifiant: m[2], noms: [m[3]], index: m.index });
  }
  for (const m of code.matchAll(/(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*await\s+import\(\s*(['"])([^'"]+)\2\s*\)/g)) {
    // Espace de noms : on relève les accès `m.nom` dans le même fichier.
    const espace = m[1];
    // Chaînes vidées : `'../realtime/bus.js'` n'est pas un accès `bus.js`.
    const codeSansChaines = code.replace(/(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g, "''");
    const acces = [...codeSansChaines.matchAll(new RegExp(`\\b${espace.replace(/\$/g, '\\$')}\\s*\\??\\.\\s*([A-Za-z_$][\\w$]*)`, 'g'))]
      .map((a) => a[1]);
    demandes.push({ specifiant: m[3], noms: [...new Set(acces)], index: m.index });
  }
  // Imports dynamiques non couverts par les formes ci-dessus (chemin calculé…).
  const total = [...code.matchAll(/await\s+import\(/g)].length;

  for (const { specifiant, noms, index } of demandes) {
    if (!specifiant.startsWith('.')) {
      nonAnalysables += 1; // paquet npm : ses exports ne sont pas lus ici
      continue;
    }
    analyses += 1;
    const cible = path.resolve(path.dirname(fichier), specifiant);
    const ligne = ligneDe(code, index);
    if (!existsSync(cible)) {
      fautes.push(`${relatif}:${ligne} — module introuvable : ${specifiant}`);
      continue;
    }
    const exportes = exportsDe(cible);
    for (const nom of noms) {
      if (!exportes.has(nom)) fautes.push(`${relatif}:${ligne} — « ${nom} » n'est pas exporté par ${specifiant}`);
    }
  }
  nonAnalysables += Math.max(0, total - demandes.length);
}

for (const faute of fautes) console.error(`✖ ${faute}`);
console.log(
  `imports dynamiques : ${analyses} analysé(s), ${nonAnalysables} non analysable(s) (paquet ou chemin calculé), ${fautes.length} faute(s)`,
);
process.exit(fautes.length ? 1 : 0);
