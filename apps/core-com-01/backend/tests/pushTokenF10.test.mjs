/**
 * Audit F-10 (Lot C, Phase 2 V1) — reprise d'un jeton push : règle pure.
 *
 * Avant correctif, `enregistrer()` faisait un `upsert` sur (provider, token) :
 * connaître le jeton FCM d'un tiers suffisait pour détourner ses notifications.
 * La reprise d'un jeton ACTIF d'un autre compte n'est plus permise que depuis la
 * même installation, avec un identifiant choisi par l'application (jamais celui
 * dérivé du jeton, recalculable par quiconque connaît le jeton).
 */
import './helpers/pinTestEnv.mjs';

import test from 'node:test';
import assert from 'node:assert/strict';

import { installationDepuisJeton, repriseJetonAutorisee } from '../src/modules/push/push.service.js';

const TOKEN = `fcm${'a'.repeat(60)}`;
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const ligne = (surcharge = {}) => ({ userId: A, installationId: 'inst-a-0001', revokedAt: null, ...surcharge });

test('F-10 — aucune ligne existante : enregistrement libre', () => {
  assert.equal(repriseJetonAutorisee(null, { userId: B, installationId: 'inst-b-0001', token: TOKEN }), true);
});

test('F-10 — même compte : réenregistrement libre (y compris depuis une autre installation)', () => {
  assert.equal(repriseJetonAutorisee(ligne(), { userId: A, installationId: 'inst-a-0001', token: TOKEN }), true);
  assert.equal(repriseJetonAutorisee(ligne(), { userId: A, installationId: 'inst-a-0002', token: TOKEN }), true);
});

test('F-10 — jeton ACTIF d’un autre compte, autre installation : REFUS (détournement)', () => {
  assert.equal(repriseJetonAutorisee(ligne(), { userId: B, installationId: 'inst-b-0001', token: TOKEN }), false);
});

test('F-10 — même installation (changement de compte sur le même téléphone) : reprise permise', () => {
  assert.equal(repriseJetonAutorisee(ligne(), { userId: B, installationId: 'inst-a-0001', token: TOKEN }), true);
});

test('F-10 — identifiant d’installation DÉRIVÉ du jeton : jamais une preuve d’installation', () => {
  const derive = installationDepuisJeton(TOKEN);
  assert.equal(repriseJetonAutorisee(ligne({ installationId: derive }), { userId: B, installationId: derive, token: TOKEN }), false);
});

test('F-10 — jeton révoqué (déconnexion, rotation, retrait) : reprise permise', () => {
  assert.equal(repriseJetonAutorisee(ligne({ revokedAt: new Date() }), { userId: B, installationId: 'inst-b-0001', token: TOKEN }), true);
});

test('AG-18 — enregistrer() prend les verrous (jeton puis installation) AVANT toute lecture', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../src/modules/push/push.service.js', import.meta.url), 'utf8');
  const corps = src.slice(src.indexOf('export const enregistrer ='), src.indexOf('export const retirer ='));
  const iJeton = corps.indexOf('push:jeton:${provider}:${token}');
  const iInstallation = corps.indexOf('push:installation:${provider}:${installationId}');
  const iLecture = corps.indexOf('tx.pushDevice.findUnique');
  assert.ok(iJeton > 0 && iInstallation > iJeton, 'ordre fixe des verrous : jeton puis installation');
  assert.ok(iLecture > iInstallation, 'la lecture de contrôle F-10 suit les verrous');
  assert.match(corps, /pg_advisory_xact_lock\(hashtextextended/);
});
