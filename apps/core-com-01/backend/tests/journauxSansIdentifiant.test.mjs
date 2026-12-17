/**
 * Point 2C / 2.4 — journaux temps réel et e-mail sans donnée personnelle ni identifiant.
 *
 * Garde statique : dans les fichiers qui manipulent des sockets ou des e-mails,
 * aucun appel `logger.*` / `console.*` n'interpole un identifiant d'utilisateur,
 * une adresse e-mail, un téléphone, un jeton ou un nom. Seuls des compteurs,
 * motifs et codes sont journalisés.
 *  JSI-1  fichiers surveillés lus (anti faux vert) et 0 interpolation interdite
 *  JSI-2  le détecteur attrape un cas fautif (témoin)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const racine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SURVEILLES = ['src/realtime/index.js', 'src/realtime/bus.js', 'src/integrations/email.js'];

/** Variables interdites dans un message journalisé. */
const INTERDITES = /\$\{\s*(?:[\w.?]*\.)?(userId|user_id|email|to|phone|telephone|token|jeton|displayName|name|fullName|organizationId)\b/;

/** Constats `fichier:ligne` d'appels de journal qui interpolent une variable interdite. */
export function analyser(relatif, texte) {
  const constats = [];
  texte.split('\n').forEach((ligne, i) => {
    if (/\b(logger|console)\s*\.\s*\w+\??\.?\s*\(/.test(ligne) && INTERDITES.test(ligne)) {
      constats.push(`${relatif}:${i + 1}`);
    }
  });
  return constats;
}

test('JSI-1 — aucun identifiant ni coordonnée interpolé dans les journaux surveillés', () => {
  const presents = SURVEILLES.filter((f) => existsSync(path.join(racine, f)));
  assert.ok(presents.length >= 2, `fichiers surveillés lus : ${presents.join(', ')}`);
  const constats = presents.flatMap((f) => analyser(f, readFileSync(path.join(racine, f), 'utf8')));
  assert.deepEqual(constats, []);
});

test('JSI-2 — le détecteur attrape un cas fautif (témoin)', () => {
  const temoin = [
    "logger.debug?.(`[realtime] déconnexion ${userId} (${reason})`);",
    "logger.info(`[EMAIL] → ${to}`);",
    "logger.info(`[realtime] ${n} connexion(s)`);",
  ].join('\n');
  assert.deepEqual(analyser('temoin.js', temoin), ['temoin.js:1', 'temoin.js:2']);
});
