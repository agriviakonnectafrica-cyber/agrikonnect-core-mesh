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
