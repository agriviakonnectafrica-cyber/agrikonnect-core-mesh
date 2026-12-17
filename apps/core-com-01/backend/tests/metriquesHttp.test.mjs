/**
 * Tests de `src/shared/observability/metriquesHttp.js` (Phase 4, métriques et alertes Day-2).
 *  MET-1  agrégation : volume, 4xx, 5xx, taux, p50/p95
 *  MET-2  fenêtre glissante de 5 min : les minutes anciennes sortent
 *  MET-3  alertes : 5xx > 5 % et p95 > 2 s, rien sous le volume minimal
 *  MET-4  surveillance : une ligne à la transition (déclenchée puis résolue), jamais en boucle
 *  MET-5  middleware réel (serveur HTTP local) : mesure + ligne d'accès sans chaîne de requête
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  SEUILS_HTTP,
  alertesHttp,
  creerCollecteur,
  demarrerSurveillanceHttp,
  middlewareMetriques,
} from '../src/shared/observability/metriquesHttp.js';

/** Horloge manuelle (ms) pour piloter la fenêtre glissante. */
const horlogeManuelle = (depart = 1_000_000_000) => {
  let t = depart;
  const h = () => t;
  h.avancer = (ms) => { t += ms; };
  return h;
};

/** Journal factice qui mémorise les objets écrits. */
const journalMemoire = () => {
  const lignes = [];
  const ecrire = (niveau) => (objet) => lignes.push({ niveau, ...objet });
  return { lignes, info: ecrire('info'), warn: ecrire('warn'), error: ecrire('error') };
};

test('MET-1 — agrégation volume, erreurs et centiles', () => {
  const c = creerCollecteur({ horloge: horlogeManuelle() });
  for (let i = 1; i <= 100; i += 1) c.enregistrer(200, i); // durées 1..100 ms
  c.enregistrer(404, 5);
  c.enregistrer(503, 5);
  const m = c.instantane();
  assert.equal(m.requetes, 102);
  assert.equal(m.erreursClient, 1);
  assert.equal(m.erreursServeur, 1);
  assert.equal(m.tauxErreurServeur, Number((1 / 102).toFixed(4)));
  assert.ok(m.latenceP50Ms >= 45 && m.latenceP50Ms <= 55, `p50 ${m.latenceP50Ms}`);
  assert.ok(m.latenceP95Ms >= 90 && m.latenceP95Ms <= 100, `p95 ${m.latenceP95Ms}`);
  assert.equal(m.fenetreMinutes, 5);
});

test('MET-2 — fenêtre glissante : au-delà de 5 min, les mesures sortent', () => {
  const h = horlogeManuelle();
  const c = creerCollecteur({ horloge: h });
  c.enregistrer(500, 10);
  h.avancer(4 * 60_000);
  c.enregistrer(200, 10);
  assert.equal(c.instantane().requetes, 2);
  h.avancer(60_000); // la première minute sort de la fenêtre
  assert.equal(c.instantane().requetes, 1);
  assert.equal(c.instantane().erreursServeur, 0);
  h.avancer(10 * 60_000);
  assert.deepEqual(
    { requetes: c.instantane().requetes, p95: c.instantane().latenceP95Ms },
    { requetes: 0, p95: null },
  );
});

test('MET-3 — seuils d\'alerte et volume minimal', () => {
  const base = { fenetreMinutes: 5, erreursClient: 0, latenceP50Ms: 10 };
  // Sous le volume minimal : aucune alerte même à 100 % d'échec.
  assert.deepEqual(alertesHttp({ ...base, requetes: 5, erreursServeur: 5, tauxErreurServeur: 1, latenceP95Ms: 9_000 }), []);
  const types = alertesHttp({ ...base, requetes: 100, erreursServeur: 10, tauxErreurServeur: 0.1, latenceP95Ms: 3_000 }).map((a) => a.type);
  assert.deepEqual(types, ['http_5xx_rate', 'http_latency_p95']);
  // Pile au seuil : pas d'alerte (strictement supérieur).
  assert.deepEqual(
    alertesHttp({ ...base, requetes: 100, erreursServeur: 5, tauxErreurServeur: SEUILS_HTTP.tauxErreurServeur, latenceP95Ms: SEUILS_HTTP.latenceP95Ms }),
    [],
  );
  // Format compatible avec la console admin (supervisionAlerts).
  const [a] = alertesHttp({ ...base, requetes: 100, erreursServeur: 10, tauxErreurServeur: 0.1, latenceP95Ms: 10 });
  for (const cle of ['type', 'severity', 'service', 'mode', 'message', 'howToFix']) assert.ok(a[cle], cle);
});

test('MET-4 — surveillance : une ligne par transition, relais externe une seule fois', () => {
  const journal = journalMemoire();
  const signalees = [];
  let instantane = { fenetreMinutes: 5, requetes: 100, erreursClient: 0, erreursServeur: 20, tauxErreurServeur: 0.2, latenceP50Ms: 5, latenceP95Ms: 10 };
  const arreter = demarrerSurveillanceHttp({ journal, signaler: (a) => signalees.push(a.type), lire: () => instantane, intervalleMs: 3_600_000 });
  try {
    assert.deepEqual(arreter.evaluer(), ['http_5xx_rate']);
    assert.deepEqual(arreter.evaluer(), ['http_5xx_rate']); // toujours active : pas de nouvelle ligne
    instantane = { ...instantane, erreursServeur: 0, tauxErreurServeur: 0 };
    assert.deepEqual(arreter.evaluer(), []);
  } finally {
    arreter();
  }
  assert.deepEqual(
    journal.lignes.map((l) => `${l.niveau}:${l.etat}:${l.alerte}`),
    ['error:declenchee:http_5xx_rate', 'warn:resolue:http_5xx_rate'],
  );
  assert.deepEqual(signalees, ['http_5xx_rate']);
});

test('MET-5 — middleware sur un vrai serveur : mesure et ligne d\'accès sans chaîne de requête', async () => {
  const collecteur = creerCollecteur();
  const journal = journalMemoire();
  const mw = middlewareMetriques({ collecteur, journal });
  const serveur = http.createServer((req, res) => {
    req.id = 'req-essai-1';
    req.originalUrl = req.url;
    mw(req, res, () => {
      res.statusCode = req.url.startsWith('/panne') ? 500 : 200;
      res.end('ok');
    });
  });
  await new Promise((ok) => serveur.listen(0, '127.0.0.1', ok));
  const { port } = serveur.address();
  const appeler = (chemin) => new Promise((ok, ko) => {
    http.get({ host: '127.0.0.1', port, path: chemin }, (r) => { r.resume(); r.on('end', ok); }).on('error', ko);
  });
  try {
    await appeler('/api/v1/ok?token=SECRET-NE-DOIT-PAS-SORTIR');
    await appeler('/panne');
  } finally {
    serveur.close();
  }
  const m = collecteur.instantane();
  assert.equal(m.requetes, 2);
  assert.equal(m.erreursServeur, 1);
  const acces = journal.lignes.filter((l) => l.type === 'acces');
  assert.equal(acces.length, 2);
  assert.deepEqual(
    { methode: acces[0].methode, chemin: acces[0].chemin, statut: acces[0].statut, requestId: acces[0].requestId },
    { methode: 'GET', chemin: '/api/v1/ok', statut: 200, requestId: 'req-essai-1' },
  );
  assert.equal(typeof acces[0].dureeMs, 'number');
  assert.ok(!JSON.stringify(journal.lignes).includes('SECRET'), 'la chaîne de requête ne sort jamais');
});
