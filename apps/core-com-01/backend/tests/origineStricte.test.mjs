/**
 * Q14-B (fondateur) — `COREMESH_ORIGINE_STRICTE` testé dans ses DEUX états.
 *   OS-1 `false` (compatibilité version mixte) : sans origine ni clé, la requête
 *        passe ; une origine incohérente reste refusée (400) ;
 *   OS-2 `true` : origine obligatoire (400 SOURCE_INCOHERENTE), Idempotency-Key
 *        obligatoire sur écriture (400), lecture sans clé admise, exemptions
 *        (santé, documentation, webhook LiveKit), topologie absente → 503 ;
 *   OS-3 même clé + corps différent : 409 dans les DEUX états (arbitrage du
 *        fondateur du 2026-12-18 : plus de rejeu historique en `false`) ;
 *        même clé + même corps : rejeu (`Idempotent-Replayed`) dans les deux états.
 *   OS-5 envoi de message en `false` : même requête rejouée ; texte différent
 *        ou autre conversation sous la même clé → 409.
 */
import './helpers/pinTestEnv.mjs';

import test from 'node:test';
import assert from 'node:assert/strict';

import { prisma } from '../src/config/prisma.js';
import { origineCoreMesh } from '../src/middleware/origineCoreMesh.js';
import { idempotency } from '../src/middleware/idempotency.js';
import { definirLiensCoreMesh } from '../src/ports/coreMeshLinksPort.js';
import { withFakePrisma } from './helpers/fakePrisma.mjs';

const DEFAUT = { sourceBloc: 'BLOC1', sourceVersion: 'V1', declaree: false };
/** Doublure du paquet de liens : BLOC1/V1 cohérent, V3 dans BLOC1 incohérent. */
const paquet = {
  origineDepuisEntetes: (h, defaut) => {
    const v = h['x-source-version'];
    if (!v) return defaut;
    if (h['x-source-bloc'] !== 'BLOC1' || !['V1', 'V2'].includes(v)) {
      throw Object.assign(new Error('incohérent'), { code: 'SOURCE_INCOHERENTE' });
    }
    return { sourceBloc: 'BLOC1', sourceVersion: v, declaree: true };
  },
};
const ORIGINE = { 'x-source-bloc': 'BLOC1', 'x-source-version': 'V1' };

const appeler = (req) => {
  // La requête est MUTÉE (comme Express) : le test lit ensuite `req.coreMeshOrigine`.
  req.path ??= '/api/v1/messaging/conversations';
  return new Promise((resolve) => origineCoreMesh(req, {}, (e) => resolve(e ?? null)));
};
const avecDrapeau = async (valeur, fn) => {
  const avant = process.env.COREMESH_ORIGINE_STRICTE;
  process.env.COREMESH_ORIGINE_STRICTE = valeur;
  try { return await fn(); } finally {
    if (avant === undefined) delete process.env.COREMESH_ORIGINE_STRICTE; else process.env.COREMESH_ORIGINE_STRICTE = avant;
  }
};

test('OS-1 — false : compatibilité (sans origine ni clé : admis ; incohérente : 400)', async () => {
  definirLiensCoreMesh({ paquet, liens: { origineParDefaut: DEFAUT }, reglages: {} });
  try {
    await avecDrapeau('false', async () => {
      assert.equal(await appeler({ method: 'POST', headers: {} }), null);
      const e = await appeler({ method: 'POST', headers: { 'x-source-bloc': 'BLOC1', 'x-source-version': 'V3' } });
      assert.equal(e.status, 400);
      assert.equal(e.code, 'SOURCE_INCOHERENTE');
    });
  } finally { definirLiensCoreMesh(null); }
  // Sans topologie : inerte en false.
  await avecDrapeau('false', async () => { assert.equal(await appeler({ method: 'POST', headers: {} }), null); });
});

test('OS-2 — true : origine et Idempotency-Key exigées ; exemptions ; topologie absente → 503', async () => {
  await avecDrapeau('true', async () => {
    const sansTopo = await appeler({ method: 'GET', headers: ORIGINE });
    assert.equal(sansTopo.status, 503);
    assert.equal(sansTopo.code, 'ORIGINE_INVERIFIABLE');
  });
  definirLiensCoreMesh({ paquet, liens: { origineParDefaut: DEFAUT }, reglages: {} });
  try {
    await avecDrapeau('true', async () => {
      for (const headers of [{}, { 'x-source-version': 'V1' }, { 'x-source-bloc': 'BLOC1' }]) {
        // eslint-disable-next-line no-await-in-loop
        const e = await appeler({ method: 'GET', headers });
        assert.equal(e?.code, 'SOURCE_INCOHERENTE', JSON.stringify(headers));
        assert.equal(e.status, 400);
      }
      assert.equal((await appeler({ method: 'POST', headers: { 'x-source-bloc': 'BLOC1', 'x-source-version': 'V3', 'idempotency-key': 'cle-client-0001' } })).code, 'SOURCE_INCOHERENTE');
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        // eslint-disable-next-line no-await-in-loop
        const e = await appeler({ method, headers: ORIGINE });
        assert.equal(e?.code, 'IDEMPOTENCY_KEY_REQUIRED', method);
      }
      assert.equal((await appeler({ method: 'POST', headers: { ...ORIGINE, 'idempotency-key': 'court' } })).code, 'IDEMPOTENCY_KEY_REQUIRED');
      const req = { method: 'POST', headers: { ...ORIGINE, 'idempotency-key': 'cle-client-0001' } };
      assert.equal(await appeler(req), null);
      assert.deepEqual(req.coreMeshOrigine, { sourceBloc: 'BLOC1', sourceVersion: 'V1', declaree: true });
      assert.equal(await appeler({ method: 'GET', headers: ORIGINE }), null, 'lecture sans clé admise');
      for (const path of ['/api/v1/health', '/api/v1/docs/openapi.json', '/api/v1/webhooks/livekit']) {
        // eslint-disable-next-line no-await-in-loop
        assert.equal(await appeler({ method: 'POST', path, headers: {} }), null, path);
      }
    });
  } finally { definirLiensCoreMesh(null); }
});

/** Exécute le middleware historique puis, si `next()` sans erreur, répond 201. */
const executer = (mw, req) => new Promise((resolve) => {
  const res = {
    statusCode: 200, entetes: {},
    setHeader(k, v) { this.entetes[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { resolve({ statut: this.statusCode, corps: b, rejoue: this.entetes['Idempotent-Replayed'] ?? null }); return this; },
  };
  mw(req, res, (e) => {
    if (e) return resolve({ statut: e.status, code: e.code });
    return res.status(201).json({ ok: req.body });
  });
});

test('OS-3 — même clé + corps différent : 409 dans les deux états ; même corps : rejeu', async () => {
  const { restore } = await withFakePrisma(prisma, {});
  try {
    const mw = idempotency('comm.test.os3');
    const req = (corps, cle) => ({ method: 'POST', headers: { 'idempotency-key': cle }, body: corps, user: { id: 'u1' } });
    for (const etat of ['true', 'false']) {
      // eslint-disable-next-line no-await-in-loop
      await avecDrapeau(etat, async () => {
        const cle = `cle-client-${etat}-0001`;
        const premier = await executer(mw, req({ a: 1 }, cle));
        assert.equal(premier.statut, 201);
        const meme = await executer(mw, req({ a: 1 }, cle));
        assert.equal(meme.rejoue, 'true', `${etat} : même corps rejoué`);
        const autre = await executer(mw, req({ a: 2 }, cle));
        // Arbitrage du 2026-12-18 : 409 dans TOUS les modes (jamais de rejeu d'une autre requête).
        assert.equal(autre.statut, 409, `${etat} : corps différent refusé`);
        assert.equal(autre.code, 'IDEMPOTENCY_KEY_REUSED');
      });
    }
  } finally { restore(); }
});

/*
 * OS-4 (D-P5-01, arbitrage du fondateur, options A + B) — envoi de message :
 * l'empreinte de la clé couvre AUSSI les paramètres de chemin (la conversation).
 * Même clé + même corps vers une AUTRE conversation : jamais le rejeu du message
 * de la première ; 409 en origine stricte. Même conversation + même corps : rejeu.
 */
test('OS-4 — clé d’envoi de message : la conversation fait partie de l’empreinte (409 en true)', async () => {
  const { restore } = await withFakePrisma(prisma, {});
  try {
    const mw = idempotency('comm.message.post', { facultatif: true, avecParametres: true });
    const req = (conversation, cle) => ({
      method: 'POST', headers: { 'idempotency-key': cle }, params: { id: conversation },
      body: { body: 'même texte' }, user: { id: 'u1' },
    });
    await avecDrapeau('true', async () => {
      const cle = 'cle-message-os4-0001';
      const premier = await executer(mw, req('conv-AAAAAAAAAAAA', cle));
      assert.equal(premier.statut, 201);
      const meme = await executer(mw, req('conv-AAAAAAAAAAAA', cle));
      assert.equal(meme.rejoue, 'true', 'même conversation, même corps : rejeu');
      const autre = await executer(mw, req('conv-BBBBBBBBBBBB', cle));
      assert.equal(autre.statut, 409, 'autre conversation sous la même clé : conflit');
      assert.equal(autre.code, 'IDEMPOTENCY_KEY_REUSED');
    });
  } finally { restore(); }
});

/*
 * OS-5 (arbitrage du fondateur du 2026-12-18) — `COREMESH_ORIGINE_STRICTE=false`,
 * route d'envoi de message : la règle « même clé + requête différente = 409 »
 * s'applique aussi en compatibilité (version mixte).
 */
test('OS-5 — false : envoi de message, même requête rejouée ; texte différent ou autre conversation → 409', async () => {
  const { restore } = await withFakePrisma(prisma, {});
  try {
    const mw = idempotency('comm.message.post', { facultatif: true, avecParametres: true });
    const req = (conversation, texte, cle) => ({
      method: 'POST', headers: { 'idempotency-key': cle }, params: { id: conversation },
      body: { body: texte }, user: { id: 'u1' },
    });
    await avecDrapeau('false', async () => {
      const cle = 'cle-message-os5-0001';
      const premier = await executer(mw, req('conv-AAAAAAAAAAAA', 'Bonjour', cle));
      assert.equal(premier.statut, 201);
      const meme = await executer(mw, req('conv-AAAAAAAAAAAA', 'Bonjour', cle));
      assert.equal(meme.rejoue, 'true', 'même requête : rejeu');
      const texte = await executer(mw, req('conv-AAAAAAAAAAAA', 'Bonjour !', cle));
      assert.equal(texte.statut, 409, 'texte différent : conflit');
      assert.equal(texte.code, 'IDEMPOTENCY_KEY_REUSED');
      const fil = await executer(mw, req('conv-BBBBBBBBBBBB', 'Bonjour', cle));
      assert.equal(fil.statut, 409, 'autre conversation : conflit');
      assert.equal(fil.code, 'IDEMPOTENCY_KEY_REUSED');
    });
  } finally { restore(); }
});
