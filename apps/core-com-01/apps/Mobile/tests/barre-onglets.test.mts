import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  ONGLETS_BARRE,
  barreEspaceMasquee,
  iconePleine,
  margeBasseContenu,
  ongletActif,
  texteBadge,
} from '../src/components/navigation/barreBasse.ts';

describe('Barre basse — exactement 3 onglets de communication (statuts retirés)', () => {
  it('Discussions, Appels, Profil — dans cet ordre, rien d’autre (aucun onglet Statuts)', () => {
    assert.deepEqual(ONGLETS_BARRE.map((o) => o.route), ['/messages', '/calls', '/comm-profile']);
    assert.deepEqual(ONGLETS_BARRE.map((o) => o.libelle.fr), ['Discussions', 'Appels', 'Profil']);
  });

  it('Profil = profil de COMMUNICATION, jamais un profil métier V1', () => {
    const profil = ONGLETS_BARRE.find((o) => o.cle === 'profil');
    assert.equal(profil?.route, '/comm-profile');
    for (const o of ONGLETS_BARRE) assert.doesNotMatch(o.route, /farmer|auth|admin|cooperative|^\/profile/);
  });

  it('onglet actif selon le chemin (sous-écrans compris)', () => {
    assert.equal(ongletActif('/messages'), 'discussions');
    assert.equal(ongletActif('/messages/abc'), 'discussions');
    assert.equal(ongletActif('/status'), null, 'statuts retirés de COMP-05');
    assert.equal(ongletActif('/calls'), 'appels');
    assert.equal(ongletActif('/comm-profile'), 'profil');
    assert.equal(ongletActif('/notifications'), null);
    assert.equal(ongletActif('/callsx'), null, 'préfixe strict');
  });

  it('masquée sur les écrans plein écran, visible sur les listes', () => {
    for (const c of ['/messages/conv_1', '/messages/new']) assert.equal(barreEspaceMasquee(c), true, c);
    for (const c of ['/messages', '/calls', '/comm-profile', '/notifications', '/notifications/preferences']) assert.equal(barreEspaceMasquee(c), false, c);
  });

  it('pastilles et icônes', () => {
    assert.equal(texteBadge(0), null);
    assert.equal(texteBadge(undefined), null);
    assert.equal(texteBadge(7), '7');
    assert.equal(texteBadge(150), '99+');
    assert.equal(iconePleine('call-outline'), 'call');
    assert.equal(margeBasseContenu(34), 98);
  });
});
