/**
 * Aucun nom de variable serveur, de clé ou de jeton dans un message montré à
 * l'utilisateur (CORE-MESH-PREPROD-FINISH-001, point 1).
 *
 * RCA : l'envoi d'une note vocale sans stockage configuré affichait
 * « SUPABASE_SERVICE_ROLE_KEY absente » sur le téléphone.
 *
 * Trois niveaux vérifiés :
 *  1. le détecteur `estMessageTechnique` (vrais positifs et faux positifs) ;
 *  2. le gestionnaire d'erreurs réel : une ApiError mal rédigée sort neutre ;
 *  3. un contrôle STATIQUE de tout `src/` : aucun message littéral passé à
 *     `ApiError` ne contient un nom technique.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ApiError } from '../src/shared/errors/ApiError.js';
import { errorHandler } from '../src/shared/http/errorHandler.js';
import {
  estMessageTechnique,
  messagePublic,
  MESSAGE_SERVICE_INDISPONIBLE,
} from '../src/shared/http/messagePublic.js';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

test('détecteur : noms de variables, clés et jetons repérés', () => {
  for (const texte of [
    'Stockage des médias indisponible (SUPABASE_SERVICE_ROLE_KEY absente)',
    'LIVEKIT_API_SECRET manquant',
    'Vérifiez DATABASE_URL',
    'jeton VAULT_TOKEN refusé',
    'EXPO_PUBLIC_API_BASE_URL non défini',
    'clé service_role absente',
    'lu depuis process.env',
  ]) {
    assert.equal(estMessageTechnique(texte), true, texte);
  }
});

test('détecteur : messages métier ordinaires laissés intacts', () => {
  for (const texte of [
    'Envoi de fichiers momentanément indisponible, réessaie plus tard',
    'Rôle SUPER_ADMIN requis',
    'Conversation archivée',
    'Pièce jointe vide ou trop volumineuse (maximum 25 Mo)',
    '',
  ]) {
    assert.equal(estMessageTechnique(texte), false, texte);
    assert.equal(messagePublic(texte), texte);
  }
});

/** Réponse HTTP minimale pour appeler le gestionnaire réel. */
const fausseReponse = () => {
  const r = { statut: null, corps: null, entetes: {} };
  return {
    r,
    set: (k, v) => { r.entetes[k] = v; },
    status(s) { r.statut = s; return this; },
    json(b) { r.corps = b; return this; },
  };
};

test('gestionnaire d\'erreurs : une ApiError technique sort avec un message neutre (fr et en)', () => {
  for (const [locale, attendu] of [
    ['fr', MESSAGE_SERVICE_INDISPONIBLE],
    ['en', 'Service temporarily unavailable, please try again shortly'],
  ]) {
    const res = fausseReponse();
    const err = new ApiError(503, 'Stockage indisponible (SUPABASE_SERVICE_ROLE_KEY absente)', { code: 'MEDIA_STORAGE_UNAVAILABLE' });
    errorHandler(err, { locale, id: 'req-test', method: 'POST', originalUrl: '/api/v1/test' }, res, () => {});
    assert.equal(res.r.statut, 503);
    assert.equal(res.r.corps.message, attendu);
    assert.equal(res.r.corps.code, 'MEDIA_STORAGE_UNAVAILABLE', 'le code machine reste disponible pour le client');
    assert.equal(JSON.stringify(res.r.corps).includes('SUPABASE'), false);
  }
});

test('détecteur : APNS_VOIP (canal push d\'appel) est une valeur métier, APNS_KEY_ID une variable', () => {
  assert.equal(estMessageTechnique('APNS_VOIP'), false);
  assert.equal(estMessageTechnique('APNS_KEY_ID absente'), true);
});

test('gestionnaire d\'erreurs : un message propre n\'est pas modifié', () => {
  const res = fausseReponse();
  errorHandler(ApiError.notFound('Ressource introuvable'), { locale: 'fr', id: 'x', method: 'GET', originalUrl: '/' }, res, () => {});
  assert.equal(res.r.corps.message, 'Ressource introuvable');
});

const fichiers = (d) => readdirSync(d).flatMap((n) => {
  const c = path.join(d, n);
  if (statSync(c).isDirectory()) return fichiers(c);
  return c.endsWith('.js') ? [c] : [];
});

test('contrôle statique : aucun message littéral d\'ApiError ne contient un nom technique', () => {
  // `new ApiError(503, '…'` ou `ApiError.badRequest('…'` : premier littéral de texte de l'appel.
  const appel = /ApiError(?:\.[a-zA-Z]+)?\(\s*(?:\d{3}\s*,\s*)?(['"`])((?:\\.|(?!\1).)*)\1/g;
  const fuites = [];
  let nombre = 0;
  for (const f of fichiers(SRC)) {
    const source = readFileSync(f, 'utf8');
    for (const m of source.matchAll(appel)) {
      nombre += 1;
      if (estMessageTechnique(m[2])) fuites.push(`${path.relative(SRC, f)} : ${m[2]}`);
    }
  }
  assert.ok(nombre > 50, `le contrôle doit voir les messages d'ApiError (vus : ${nombre})`);
  assert.deepEqual(fuites, []);
});
