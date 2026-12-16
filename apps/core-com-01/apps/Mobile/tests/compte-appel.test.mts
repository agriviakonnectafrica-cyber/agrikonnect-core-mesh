import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { peutConfigurerCompteAppel } from '../src/features/calls/compteAppel.ts';

/**
 * Défaut a) de COMP-05-ANDROID-DEVBUILD-VERIFICATION-001 : la demande de
 * compte d'appel CallKeep ne part qu'au premier appel, jamais à l'ouverture.
 */
describe('Compte d’appel système (CallKeep) : demande au premier appel seulement', () => {
  it('jamais à l’ouverture de l’application, activé ou non', () => {
    assert.equal(peutConfigurerCompteAppel('ouverture', false), false);
    assert.equal(peutConfigurerCompteAppel('ouverture', true), false);
  });

  it('premier appel passé ou accepté : la demande est autorisée', () => {
    assert.equal(peutConfigurerCompteAppel('appel_utilisateur', false), true);
  });

  it('appel entrant application fermée : seulement si le compte est déjà activé', () => {
    assert.equal(peutConfigurerCompteAppel('appel_entrant_arriere_plan', false), false);
    assert.equal(peutConfigurerCompteAppel('appel_entrant_arriere_plan', true), true);
  });

  it('le chargement du bundle (background.ts) ne configure plus CallKeep', () => {
    const code = readFileSync(new URL('../src/features/calls/background.ts', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    // Seul l'appel entrant reçu (dans le gestionnaire) peut afficher l'écran natif.
    assert.doesNotMatch(code, /configurerAppelSysteme/);
  });

  it('passer ou accepter un appel déclenche la configuration (moment appel_utilisateur)', () => {
    const code = readFileSync(new URL('../src/features/calls/useCalls.ts', import.meta.url), 'utf8');
    assert.ok((code.match(/configurerAppelSysteme\('appel_utilisateur'\)/g) ?? []).length >= 2);
  });
});
