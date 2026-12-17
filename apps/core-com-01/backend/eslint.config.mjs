/**
 * Configuration ESLint (P4-1/P4-2) — volontairement minimale.
 *
 * But : attraper deux familles de défauts que `node --check` ne voit pas.
 *   - `no-undef`  : identifiant jamais déclaré (faute de frappe, import oublié)
 *                   → plante seulement à l'exécution, sur le chemin concerné.
 *   - `no-empty`  : bloc vide, surtout `catch {}` qui avale une erreur en silence.
 *                   Un `catch` vide reste permis s'il porte un commentaire qui
 *                   justifie l'ignorance (règle `allowEmptyCatch: false` + commentaire).
 *
 * Aucune règle de style : ce contrôle bloque `npm run check`, il ne doit signaler
 * que des défauts réels.
 */
import globals from 'globals';

export default [
  {
    // Dépendances et artefacts générés : jamais analysés.
    ignores: ['node_modules/**', 'coverage/**', 'prisma/**', 'contracts/**'],
  },
  {
    files: ['src/**/*.{js,mjs}', 'scripts/**/*.{js,mjs}', 'tests/**/*.{js,mjs}', 'dev/**/*.{js,mjs}'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      // Globales Node.js seulement (process, Buffer, URL, fetch, AbortController…).
      globals: { ...globals.node },
    },
    // Les directives `eslint-disable` existantes visent des règles volontairement
    // non activées ici (no-await-in-loop…) : ne pas les signaler comme inutiles.
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: {
      'no-undef': 'error',
      // Un bloc vide est accepté uniquement s'il contient un commentaire explicatif.
      'no-empty': ['error', { allowEmptyCatch: false }],
    },
  },
];
