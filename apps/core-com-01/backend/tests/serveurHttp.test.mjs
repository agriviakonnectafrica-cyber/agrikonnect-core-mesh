/**
 * Tests du module `src/shared/http/serveurHttp.js` (Phase 4 : P4-5 + arrêt propre).
 *
 * Serveur HTTP réel sur 127.0.0.1, port éphémère : aucun réseau externe.
 *  SRV-1  délais appliqués = valeurs de production, ordre keepAlive < headers ≤ request
 *  SRV-2  configuration incohérente refusée
 *  SRV-3  arrêt : une seule exécution, étapes dans l'ordre, sortie 0
 *  SRV-4  connexion keep-alive inactive fermée tout de suite (pas d'attente de 65 s)
 *  SRV-5  une libération en échec → sortie 1, sans fuite du message d'erreur
 *  SRV-6  `server.js` utilise bien ce module (source unique)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  DELAIS_HTTP,
  appliquerDelaisHttp,
  creerArretPropre,
} from '../src/shared/http/serveurHttp.js';

const racine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Journal factice qui mémorise les lignes (pour vérifier l'absence de fuite). */
function journalMemoire() {
  const lignes = [];
  const ecrire = (niveau) => (message) => lignes.push(`${niveau}:${message}`);
  return { lignes, warn: ecrire('warn'), info: ecrire('info'), error: ecrire('error') };
}

/** Démarre un serveur qui répond 200 et renvoie son port. */
async function demarrer() {
  const server = http.createServer((_req, res) => res.end('ok'));
  appliquerDelaisHttp(server);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { server, port: server.address().port };
}

test('SRV-1 — délais de production appliqués et ordonnés', async () => {
  const { server } = await demarrer();
  try {
    assert.equal(server.keepAliveTimeout, 65_000);
    assert.equal(server.headersTimeout, 66_000);
    assert.equal(server.requestTimeout, DELAIS_HTTP.requestTimeout);
    assert.ok(server.keepAliveTimeout < server.headersTimeout);
    assert.ok(server.headersTimeout <= server.requestTimeout);
    assert.ok(Object.isFrozen(DELAIS_HTTP));
  } finally {
    server.close();
  }
});

test('SRV-2 — configuration incohérente refusée', () => {
  const faux = {};
  assert.throws(
    () => appliquerDelaisHttp(faux, { keepAliveTimeout: 65_000, headersTimeout: 60_000, requestTimeout: 0 }),
    /headersTimeout/,
  );
  assert.throws(
    () => appliquerDelaisHttp(faux, { keepAliveTimeout: 1_000, headersTimeout: 2_000, requestTimeout: 1_500 }),
    /requestTimeout/,
  );
  // Rien n'a été écrit sur le serveur quand la garde refuse.
  assert.equal(faux.keepAliveTimeout, undefined);
});

test('SRV-3 — arrêt exécuté une seule fois, dans l\'ordre, sortie 0', async () => {
  const { server } = await demarrer();
  const ordre = [];
  const journal = journalMemoire();
  let codeSortie;
  const fin = new Promise((ok) => {
    const arreter = creerArretPropre({
      server,
      avantFermeture: [() => ordre.push('planificateur'), () => ordre.push('temps-reel')],
      liberations: [async () => ordre.push('base'), async () => ordre.push('sentry')],
      journal,
      quitter: (code) => { codeSortie = code; ok(); },
      delaiForceMs: 5_000,
    });
    assert.equal(arreter('SIGTERM'), true);
    // Second signal pendant l'arrêt : ignoré.
    assert.equal(arreter('SIGTERM'), false);
    assert.equal(arreter('SIGINT'), false);
  });
  await fin;
  assert.equal(codeSortie, 0);
  assert.deepEqual(ordre, ['planificateur', 'temps-reel', 'base', 'sentry']);
  assert.equal(journal.lignes.filter((l) => l.includes('reçu')).length, 1);
  assert.equal(server.listening, false);
});

test('SRV-4 — connexion keep-alive inactive fermée immédiatement à l\'arrêt', async () => {
  const { server, port } = await demarrer();
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  // Une requête complète laisse une connexion keep-alive ouverte et inactive.
  await new Promise((ok, ko) => {
    http.get({ host: '127.0.0.1', port, path: '/', agent }, (res) => {
      res.resume();
      res.on('end', ok);
    }).on('error', ko);
  });
  const debut = Date.now();
  await new Promise((ok) => {
    creerArretPropre({
      server,
      journal: journalMemoire(),
      quitter: () => ok(),
      delaiForceMs: 5_000,
    })('SIGTERM');
  });
  agent.destroy();
  // Sans closeIdleConnections, `close` attendrait keepAliveTimeout (65 s).
  assert.ok(Date.now() - debut < 2_000, `arrêt trop lent : ${Date.now() - debut} ms`);
});

test('SRV-5 — libération en échec : sortie 1, message d\'erreur jamais journalisé', async () => {
  const { server } = await demarrer();
  const journal = journalMemoire();
  const code = await new Promise((ok) => {
    creerArretPropre({
      server,
      liberations: [async () => { throw new Error('postgres://utilisateur:SECRET@hote/base'); }],
      journal,
      quitter: ok,
      delaiForceMs: 5_000,
    })('SIGINT');
  });
  assert.equal(code, 1);
  assert.ok(journal.lignes.some((l) => l.startsWith('error:Libération en échec')));
  assert.ok(!journal.lignes.join('\n').includes('SECRET'), 'le message brut ne doit pas être journalisé');
});

test('SRV-6 — server.js utilise ce module (source unique)', () => {
  const serveur = readFileSync(path.join(racine, 'src/server.js'), 'utf8');
  assert.match(serveur, /appliquerDelaisHttp\(server\)/);
  assert.match(serveur, /creerArretPropre\(/);
  assert.doesNotMatch(serveur, /keepAliveTimeout\s*=/, 'aucune valeur en dur dans server.js');
});
