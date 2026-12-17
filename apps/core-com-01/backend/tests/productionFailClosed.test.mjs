/**
 * Phase 4 — démarrage refusé en production sur une adresse non sûre (fail-closed).
 *  PFC-1  origines CORS https publiques acceptées
 *  PFC-2  http, hôte local / privé, chemin, identifiants, liste vide → refus
 *  PFC-3  SUPABASE_URL http ou locale → refus ; https publique acceptée
 *  PFC-4  hors production : aucun blocage (développement local intact)
 *  PFC-5  aucun message ne recopie la valeur fautive
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifierSecuriteProduction, estHttpsPublique } from '../src/config/securiteProduction.js';

const prod = (extra) => verifierSecuriteProduction({ NODE_ENV: 'production', ...extra }).erreurs;

test('PFC-1 — origines https publiques acceptées', () => {
  assert.deepEqual(prod({ CORS_ORIGIN: 'https://agrikonnect.example, https://app.agrikonnect.example:8443' }), []);
  assert.deepEqual(prod({ CORS_ORIGIN: 'https://agrikonnect.example/' }), [], 'barre finale tolérée');
});

test('PFC-2 — origines CORS non sûres refusées', () => {
  const mauvaises = [
    'http://agrikonnect.example',
    'https://localhost:5173',
    'http://localhost:5173',
    'https://127.0.0.1',
    'https://192.168.1.10',
    'https://10.0.0.2',
    'https://agrikonnect.example/app',
    'https://u:p@agrikonnect.example',
    'agrikonnect.example',
  ];
  for (const origine of mauvaises) {
    const erreurs = prod({ CORS_ORIGIN: `https://ok.example, ${origine}` });
    assert.equal(erreurs.length, 1, origine);
    assert.match(erreurs[0], /entrée n° 2/);
  }
  assert.match(prod({ CORS_ORIGIN: '  ,  ' }).join(), /CORS_ORIGIN est vide/);
  assert.match(prod({}).join(), /CORS_ORIGIN est vide/);
});

test('PFC-3 — SUPABASE_URL en https publique exigée', () => {
  const base = { CORS_ORIGIN: 'https://ok.example' };
  assert.deepEqual(prod({ ...base, SUPABASE_URL: 'https://abc.supabase.co' }), []);
  for (const mauvaise of ['http://abc.supabase.co', 'https://127.0.0.1:54321', 'http://localhost:54321', 'pas-une-url']) {
    assert.match(prod({ ...base, SUPABASE_URL: mauvaise }).join(), /SUPABASE_URL/, mauvaise);
  }
  assert.equal(estHttpsPublique('https://abc.supabase.co'), true);
});

test('PFC-4 — hors production, aucun blocage', () => {
  for (const NODE_ENV of ['development', 'test']) {
    assert.deepEqual(
      verifierSecuriteProduction({ NODE_ENV, CORS_ORIGIN: 'http://localhost:5173', SUPABASE_URL: 'http://127.0.0.1:54321' }).erreurs,
      [],
    );
  }
});

test('PFC-5 — la valeur fautive n\'est jamais recopiée', () => {
  const erreurs = prod({ CORS_ORIGIN: 'http://interne-secret.example', SUPABASE_URL: 'http://projet-secret.supabase.co' });
  assert.equal(erreurs.length, 2);
  assert.ok(erreurs.every((e) => !e.includes('secret')));
});
