// Lien « ← Espace » (COMP-05) : seules les adresses sûres sont affichées.
import { describe, expect, it } from 'vitest';

import { urlRetourEspace } from '../src/lib/retourEspace';
import { uiEn } from '../src/i18n/ui.en';
import { uiFr } from '../src/i18n/ui.fr';

describe('urlRetourEspace', () => {
  it('accepte une adresse https et la normalise', () => {
    expect(urlRetourEspace(' https://espace.agrikonnect.africa/tableau ')).toBe('https://espace.agrikonnect.africa/tableau');
  });
  it('tolère http seulement en local (poste, 127.0.0.1, émulateur Android)', () => {
    expect(urlRetourEspace('http://localhost:5173/')).toBe('http://localhost:5173/');
    expect(urlRetourEspace('http://10.0.2.2:8081/')).toBe('http://10.0.2.2:8081/');
    expect(urlRetourEspace('http://espace.example.com/')).toBeNull();
  });
  it('refuse les schémas dangereux, les identifiants et les valeurs vides', () => {
    expect(urlRetourEspace('javascript:alert(1)')).toBeNull();
    expect(urlRetourEspace('data:text/html,x')).toBeNull();
    expect(urlRetourEspace('https://user:pw@espace.example.com/')).toBeNull();
    expect(urlRetourEspace('pas une url')).toBeNull();
    expect(urlRetourEspace('')).toBeNull();
    expect(urlRetourEspace(undefined)).toBeNull();
  });
  it('libellé présent en français et en anglais', () => {
    expect(uiFr.retourEspace).toBe('← Espace');
    expect(uiEn.retourEspace).toBe('← Workspace');
  });
});
