/**
 * Mission V1-COREMESH (2026-12-17) : les échecs de révocation temps réel de
 * COMP-05 sont journalisés SANS PII (ni identifiant de compte, ni jeton, ni
 * message d'erreur brut). Couvre `bus.js` revoquerSessionsUtilisateur,
 * revoquerSessionJeton et reajusterDroitsUtilisateur.
 */
import './helpers/pinTestEnv.mjs';

import test from 'node:test';
import assert from 'node:assert/strict';

import { logger } from '../src/shared/http/logger.js';
import {
  setIo, revoquerSessionsUtilisateur, revoquerSessionJeton, reajusterDroitsUtilisateur,
} from '../src/realtime/bus.js';

const USER = '0f8e2d4c-6b1a-4c3e-8d7f-9a0b1c2d3e4f';
const JETON = 'eyJhbGciOiJIUzI1NiJ9.charge-de-test.signature-de-test';

test('JR-1 — échec de révocation : journal structuré sans identifiant, jeton ni message brut', async () => {
  // Socket.IO factice dont la lecture des sockets échoue avec un message piégé.
  setIo({ in: () => ({ fetchSockets: async () => { throw Object.assign(new Error(`panne ${USER} ${JETON}`), { code: 'EPIEGE' }); } }) });
  const lignes = [];
  const original = logger.warn;
  logger.warn = (...a) => lignes.push(a);
  try {
    assert.equal(await revoquerSessionsUtilisateur(USER), 0);
    assert.equal(await revoquerSessionJeton(USER, JETON), 0);
    assert.deepEqual(await reajusterDroitsUtilisateur(USER), { coupes: 0, rooms: 0 });
  } finally {
    logger.warn = original;
    setIo(null);
  }
  assert.equal(lignes.length, 3);
  assert.deepEqual(lignes.map(([, meta]) => meta.operation), ['revoquerSessionsUtilisateur', 'revoquerSessionJeton', 'reajusterDroitsUtilisateur']);
  for (const [, meta] of lignes) {
    assert.deepEqual(Object.keys(meta).sort(), ['codeErreur', 'erreur', 'evenement', 'operation']);
    assert.equal(meta.codeErreur, 'EPIEGE');
  }
  const brut = JSON.stringify(lignes);
  assert.equal(brut.includes(USER), false, 'aucun identifiant de compte');
  assert.equal(brut.includes(JETON), false, 'aucun jeton');
  assert.equal(brut.includes('panne'), false, 'aucun message brut');
});

test('JR-2 — autres échecs temps réel (retrait de fil) : même format, sans identifiant ni message brut', async () => {
  const { retirerOrganisationDuFil, journaliserEchecRealtime } = await import('../src/realtime/bus.js');
  const FIL = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const ORG = '1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e';
  setIo({ in: () => ({ fetchSockets: async () => { throw Object.assign(new Error(`panne ${FIL} ${ORG}`), { code: 'EPIEGE' }); } }) });
  const lignes = [];
  const originaux = { warn: logger.warn, error: logger.error };
  logger.warn = (...a) => lignes.push(['warn', ...a]);
  logger.error = (...a) => lignes.push(['error', ...a]);
  try {
    assert.equal(await retirerOrganisationDuFil(FIL, ORG, []), 0);
    journaliserEchecRealtime('filetRevocation', new TypeError(`détail ${USER}`), 'error');
  } finally {
    Object.assign(logger, originaux);
    setIo(null);
  }
  assert.equal(lignes.length, 2);
  assert.deepEqual(lignes.map(([niveau, , meta]) => [niveau, meta.operation, meta.erreur]), [
    ['warn', 'retirerOrganisationDuFil', 'Error'],
    ['error', 'filetRevocation', 'TypeError'],
  ]);
  for (const [, , meta] of lignes) assert.deepEqual(Object.keys(meta).sort(), ['codeErreur', 'erreur', 'evenement', 'operation']);
  const brut = JSON.stringify(lignes);
  for (const interdit of [FIL, ORG, USER, 'panne', 'détail']) assert.equal(brut.includes(interdit), false, interdit);
});

test('JR-3 — realtime/index.js et bus.js : plus aucun message d’erreur brut ni valeur interpolée dans un journal', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const fichier of ['../src/realtime/index.js', '../src/realtime/bus.js']) {
    const source = await readFile(new URL(fichier, import.meta.url), 'utf8');
    const appels = source.match(/logger\.(warn|error|info)\([^;]*;/g) ?? [];
    for (const appel of appels) {
      assert.equal(/\.message\b/.test(appel), false, `${fichier} : message brut dans ${appel.slice(0, 80)}`);
      assert.equal(/\$\{(?!evenement\}|realtimeStats|message\})/.test(appel), false, `${fichier} : valeur interpolée dans ${appel.slice(0, 80)}`);
    }
  }
});

test('JR-4 — e-mail : domaine seul dans les journaux, jamais l’adresse complète', async () => {
  const { domaineEmail, sendEmail } = await import('../src/integrations/email.js');
  assert.equal(domaineEmail('awa.secret@exemple-ferme.cd'), '*@exemple-ferme.cd');
  assert.equal(domaineEmail('sans-arobase'), '∅');
  const lignes = [];
  const original = logger.info;
  logger.info = (...a) => lignes.push(a);
  try {
    await sendEmail({ to: 'awa.secret@exemple-ferme.cd', subject: 'Objet', text: 'corps' });
  } finally {
    logger.info = original;
  }
  const brut = JSON.stringify(lignes);
  assert.match(brut, /\*@exemple-ferme\.cd/);
  assert.equal(brut.includes('awa.secret'), false);
});
