/**
 * Publie les JSON Schemas des événements du catalogue (EventPublisherPort)
 * dans `contracts/events/<type>.schema.json`, pour le registre CORE-EVT-01.
 *   node scripts/generate-event-schemas.mjs          → écrit les fichiers
 *   node scripts/generate-event-schemas.mjs --check  → échoue si un fichier diverge
 * N'importe que le catalogue : aucune connexion, aucune variable secrète lue.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.SUPABASE_URL ??= 'http://127.0.0.1:9';
const { CATALOGUE_EVENEMENTS, schemaJson } = await import('../src/ports/eventPublisherPort.js');

const dossier = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'contracts', 'events');
const verifier = process.argv.includes('--check');
fs.mkdirSync(dossier, { recursive: true });
let ecarts = 0;
for (const type of Object.keys(CATALOGUE_EVENEMENTS)) {
  const fichier = path.join(dossier, `${type}.schema.json`);
  const attendu = `${JSON.stringify(schemaJson(type), null, 2)}\n`;
  if (verifier) {
    const actuel = fs.existsSync(fichier) ? fs.readFileSync(fichier, 'utf8') : null;
    if (actuel !== attendu) { ecarts += 1; console.error(`✖ ${type} : schéma absent ou divergent`); }
  } else {
    fs.writeFileSync(fichier, attendu);
    console.log(`✓ ${path.relative(process.cwd(), fichier)}`);
  }
}
const orphelins = fs.readdirSync(dossier).filter((f) => !CATALOGUE_EVENEMENTS[f.replace(/\.schema\.json$/, '')]);
for (const f of orphelins) { ecarts += 1; console.error(`✖ ${f} : hors catalogue`); }
if (verifier) console.log(ecarts ? `${ecarts} écart(s)` : 'Schémas d’événements à jour.');
process.exit(ecarts ? 1 : 0);
