// Lien « ← Espace » (COMP-05) : mêmes règles que le Web (parité).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { urlRetourEspace } from '../src/lib/retourEspace.ts';

describe('urlRetourEspace (Mobile)', () => {
  it('https accepté, http local seulement, schémas dangereux refusés', () => {
    assert.equal(urlRetourEspace('https://espace.agrikonnect.africa/'), 'https://espace.agrikonnect.africa/');
    assert.equal(urlRetourEspace('http://10.0.2.2:8081/'), 'http://10.0.2.2:8081/');
    assert.equal(urlRetourEspace('http://espace.example.com/'), null);
    assert.equal(urlRetourEspace('javascript:alert(1)'), null);
    assert.equal(urlRetourEspace('https://u:p@espace.example.com/'), null);
    assert.equal(urlRetourEspace(undefined), null);
  });
  it('code identique au Web (une seule règle pour les deux plateformes)', () => {
    const mobile = readFileSync(new URL('../src/lib/retourEspace.ts', import.meta.url), 'utf8');
    const web = readFileSync(new URL('../../web/src/lib/retourEspace.ts', import.meta.url), 'utf8');
    assert.equal(mobile, web);
  });
});
