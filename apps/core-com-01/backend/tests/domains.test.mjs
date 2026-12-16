/**
 * Découpage par domaines (`src/domains/catalogue.js`) — le manifeste de
 * portage vers CORE-MESH reste VRAI :
 *  - chaque module existe et exporte les opérations déclarées ;
 *  - chaque table du schéma a UN propriétaire (domaine ou socle) ;
 *  - chaque événement du catalogue a UN domaine producteur ;
 *  - chaque préfixe de route est réellement décrit dans le contrat OpenAPI ;
 *  - tout import entre domaines est déclaré, et le graphe est SANS cycle
 *    (portage NestJS sans `forwardRef`).
 */
import './helpers/pinTestEnv.mjs';

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { DOMAINES, SOCLE, TABLES_GELEES, proprietaireDe } from '../src/domains/catalogue.js';
import { CATALOGUE_EVENEMENTS } from '../src/ports/eventPublisherPort.js';

const RACINE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(RACINE, 'src');
const IDS = DOMAINES.map((d) => d.id);

test('Domaines : les 5 domaines attendus (sans statuts ni SMS), identifiants uniques', () => {
  // Décision du 2026-12-16 : `status-24h` et `sms-delivery` ont quitté COMP-05.
  assert.deepEqual([...IDS].sort(), ['calls-audio', 'comm-profile', 'messaging', 'offline-sync', 'push']);
  for (const d of DOMAINES) {
    assert.ok(d.cibleCoreMesh && d.lot, `${d.id} : cible CORE-MESH et lot renseignés`);
    for (const dep of d.dependances) assert.ok(IDS.includes(dep) && dep !== d.id, `${d.id} → ${dep}`);
  }
});

test('Domaines : chaque module existe et exporte ses opérations', async () => {
  for (const { chemin, operations } of [...DOMAINES.flatMap((d) => d.modules), ...SOCLE.modules]) {
    const fichier = path.join(SRC, chemin);
    assert.ok(existsSync(fichier), `${chemin} existe`);
    // eslint-disable-next-line no-await-in-loop
    const module = await import(pathToFileURL(fichier).href);
    for (const op of operations) assert.notEqual(module[op], undefined, `${chemin} exporte ${op}`);
  }
});

test('Domaines : chaque table du schéma a exactement UN propriétaire ou est GELÉE', () => {
  const schema = readFileSync(path.join(RACINE, 'prisma', 'schema.prisma'), 'utf8');
  const modeles = [...schema.matchAll(/^model (\w+) \{/gm)].map(([, n]) => n[0].toLowerCase() + n.slice(1));
  const attribues = [...DOMAINES.flatMap((d) => d.modeles), ...SOCLE.modeles];
  assert.equal(new Set(attribues).size, attribues.length, 'aucune table attribuée deux fois');
  for (const gelee of TABLES_GELEES) assert.ok(!attribues.includes(gelee), `${gelee} gelée : aucun propriétaire`);
  assert.deepEqual([...attribues, ...TABLES_GELEES].sort(), [...modeles].sort(), 'tables attribuées + gelées = tables du schéma');
  assert.equal(proprietaireDe('commStatus'), undefined, 'table gelée');
  assert.equal(proprietaireDe('commOutboxEvent'), null, 'socle');
  assert.equal(proprietaireDe('profile'), undefined, 'aucune table V1');
});

/** Lecture récursive des fichiers `.js` de `src/` (contrôle des tables gelées). */
const sourcesJs = (dossier) => readdirSync(dossier, { withFileTypes: true }).flatMap((e) => {
  const chemin = path.join(dossier, e.name);
  if (e.isDirectory()) return sourcesJs(chemin);
  return e.name.endsWith('.js') ? [chemin] : [];
});

test('Domaines : aucune table GELÉE (statuts, SMS) n\'est lue ni écrite par le code', () => {
  for (const fichier of sourcesJs(SRC)) {
    const contenu = readFileSync(fichier, 'utf8');
    for (const gelee of TABLES_GELEES) {
      assert.ok(!new RegExp(`\\.${gelee}\\.`).test(contenu), `${path.relative(SRC, fichier)} utilise ${gelee}`);
    }
  }
});

test('Domaines : chaque événement du catalogue a UN producteur', () => {
  const declares = DOMAINES.flatMap((d) => d.evenements);
  assert.equal(new Set(declares).size, declares.length);
  assert.deepEqual([...declares].sort(), Object.keys(CATALOGUE_EVENEMENTS).sort());
});

test('Domaines : préfixes de routes décrits dans le contrat OpenAPI', () => {
  const chemins = Object.keys(JSON.parse(readFileSync(path.join(SRC, 'docs', 'openapi.json'), 'utf8')).paths);
  for (const d of DOMAINES) {
    for (const prefixe of d.routes) {
      assert.ok(chemins.some((c) => c === `/api/v1${prefixe}` || c.startsWith(`/api/v1${prefixe}/`)), `${d.id} : ${prefixe}`);
    }
  }
});

test('Domaines : imports entre domaines déclarés, graphe sans cycle', () => {
  const domaineDuDossier = new Map(DOMAINES.flatMap((d) => d.dossiers.map((x) => [x, d.id])));
  const dossiers = readdirSync(path.join(SRC, 'modules'));
  for (const dossier of dossiers.filter((x) => x !== 'integration' && x !== 'session')) {
    assert.ok(domaineDuDossier.has(dossier), `src/modules/${dossier} : rattaché à un domaine`);
  }
  const constates = new Set();
  for (const dossier of dossiers) {
    const source = domaineDuDossier.get(dossier);
    if (!source) continue;
    for (const fichier of readdirSync(path.join(SRC, 'modules', dossier)).filter((f) => f.endsWith('.js'))) {
      const code = readFileSync(path.join(SRC, 'modules', dossier, fichier), 'utf8');
      for (const [, cible] of code.matchAll(/from '\.\.\/([A-Za-z]+)\//g)) {
        const dest = domaineDuDossier.get(cible);
        if (dest && dest !== source) constates.add(`${source}→${dest}`);
      }
    }
  }
  const declares = new Set(DOMAINES.flatMap((d) => d.dependances.map((dep) => `${d.id}→${dep}`)));
  for (const arc of constates) assert.ok(declares.has(arc), `import non déclaré : ${arc}`);

  // Tri topologique : échoue s'il existe un cycle.
  const restants = new Map(DOMAINES.map((d) => [d.id, new Set(d.dependances)]));
  while (restants.size) {
    const libres = [...restants].filter(([, deps]) => [...deps].every((x) => !restants.has(x))).map(([id]) => id);
    assert.ok(libres.length, `cycle entre domaines : ${[...restants.keys()].join(', ')}`);
    for (const id of libres) restants.delete(id);
  }
});
