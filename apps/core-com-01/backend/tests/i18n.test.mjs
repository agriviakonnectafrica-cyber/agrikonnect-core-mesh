/**
 * Catalogue de traduction de l'API (`src/shared/i18n/messages.en.js`).
 *  - aucune entrée en double ;
 *  - parité des paramètres : chaque `{param}` déclaré figure dans le texte
 *    français ET dans la traduction ;
 *  - aucune entrée MORTE : chaque texte français est encore émis par `src/`
 *    (une traduction d'un module retiré n'a rien à faire dans ce service).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MESSAGES_EN } from '../src/shared/i18n/messages.en.js';
import { translateMessage as translate } from '../src/shared/i18n/index.js';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const fichiers = (d) => readdirSync(d).flatMap((n) => {
  const c = path.join(d, n);
  if (statSync(c).isDirectory()) return fichiers(c);
  return c.endsWith('.js') && !c.endsWith('messages.en.js') ? [c] : [];
});
const code = fichiers(SRC).map((f) => readFileSync(f, 'utf8')).join('\n');

test('i18n : aucune entrée en double, paramètres présents des deux côtés', () => {
  const vus = new Set();
  for (const [fr, en, params = []] of MESSAGES_EN) {
    assert.equal(vus.has(fr), false, `doublon : ${fr}`);
    vus.add(fr);
    for (const p of params) {
      assert.ok(fr.includes(`{${p}}`), `${fr} : {${p}} absent du français`);
      assert.ok(en.includes(`{${p}}`), `${fr} : {${p}} absent de la traduction`);
    }
  }
});

test('i18n : aucune entrée morte (chaque texte est encore émis par src/)', () => {
  const morts = MESSAGES_EN.map(([fr]) => fr).filter((fr) => {
    const morceaux = fr.split(/\{[a-zA-Z0-9_]+\}/).map((m) => m.trim()).filter((m) => m.length >= 6);
    return morceaux.length && !morceaux.every((m) => code.includes(m));
  });
  assert.deepEqual(morts, []);
});

test('i18n : traduction exacte et gabarit ; repli sur le français sinon', () => {
  const exact = MESSAGES_EN.find(([, , p]) => !p?.length);
  assert.equal(translate(exact[0], 'en'), exact[1]);
  const gabarit = MESSAGES_EN.find(([, , p]) => p?.length === 1);
  if (gabarit) {
    const [fr, en, [p]] = gabarit;
    assert.equal(translate(fr.replace(`{${p}}`, 'X42'), 'en'), en.replace(`{${p}}`, 'X42'));
  }
  assert.equal(translate('Message inconnu du catalogue', 'en'), 'Message inconnu du catalogue');
  assert.equal(translate(exact[0], 'fr'), exact[0]);
});
