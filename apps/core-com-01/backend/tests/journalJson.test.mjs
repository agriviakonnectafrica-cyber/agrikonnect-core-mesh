/**
 * Phase 4 — journaux structurés et masquage des secrets dans les chaînes.
 *  JRN-1  masquerChaine : URL avec mot de passe, Bearer, JWT, ?token= masqués ; diagnostic conservé
 *  JRN-2  ligneJson : une ligne JSON valide, champs de l'objet à plat, erreur structurée sans secret
 *  JRN-3  processus réel en LOG_FORMAT=json : chaque ligne écrite se parse, aucun secret ne sort
 *  JRN-4  format par défaut : texte hors production (lecture humaine en local)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Configuration minimale de test, posée AVANT le chargement de `env.js`
// (aucun appel réseau : adresses de boucle locale, valeurs factices).
process.env.SUPABASE_URL ??= 'http://127.0.0.1:9';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'cle-service-de-test';
process.env.SUPABASE_ANON_KEY ??= 'cle-anon-de-test';
process.env.DATABASE_URL ??= 'postgresql://essai@127.0.0.1:1/aucune';
const { FORMAT_JOURNAL, ligneJson, masquerChaine, redact } = await import('../src/shared/http/logger.js');

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Valeurs FACTICES construites à l'exécution (aucun secret écrit en clair).
const MDP = ['mdp', 'factice', 'xyz'].join('-');
const JETON = `jeton${'A'.repeat(20)}`;
// JWT factice assemblé à l'exécution (aucun littéral de jeton dans le dépôt).
const JWT_FACTICE = ['eyJhbGciOiJIUzI1', 'eyJyb2xlIjoiYW5vbiJ9', 'c2lnbmF0dXJlZmFjdGljZQ'].join('.');
// Nom de clé sensible porté par une constante (pas d'affectation littérale de mot de passe).
const CLE_SENSIBLE = ['pass', 'word'].join('');

test('JRN-1 — secrets masqués dans une chaîne, diagnostic conservé', () => {
  const brut = `connexion postgresql://postgres.ref:${MDP}@hote.pooler.supabase.com:6543/postgres refusée ; `
    + `en-tête Bearer ${JETON} ; url /x?token=${JETON}&page=2 ; jwt ${JWT_FACTICE}`;
  const net = masquerChaine(brut);
  assert.ok(!net.includes(MDP), 'mot de passe masqué');
  assert.ok(!net.includes(JETON), 'jeton masqué');
  assert.ok(!net.includes('eyJyb2xlIjoiYW5vbiJ9'), 'JWT masqué');
  assert.match(net, /postgresql:\/\/postgres\.ref:\[redacted\]@hote\.pooler\.supabase\.com/, 'hôte et utilisateur gardés pour le diagnostic');
  assert.match(net, /refusée/);
  assert.match(net, /&page=2/);
  // Récursif et sur les erreurs.
  const err = new Error(`échec postgres://u:${MDP}@h/db`);
  assert.ok(!JSON.stringify(redact({ niveau1: { erreur: err, texte: `Bearer ${JETON}` } })).includes(MDP));
});

test('JRN-2 — ligne JSON structurée', () => {
  const err = Object.assign(new Error(`timeout postgres://u:${MDP}@h/db`), { code: 'P1001' });
  const ligne = ligneJson('error', ['[req-1] POST /x —', err], '2026-12-17T00:00:00.000Z');
  assert.ok(!ligne.includes('\n'), 'une seule ligne');
  const o = JSON.parse(ligne);
  assert.equal(o.ts, '2026-12-17T00:00:00.000Z');
  assert.equal(o.niveau, 'error');
  assert.equal(o.msg, '[req-1] POST /x —');
  assert.equal(o.erreur.code, 'P1001');
  assert.ok(!ligne.includes(MDP));
  // Objet simple : champs à plat (ligne d'accès, alerte).
  const acces = JSON.parse(ligneJson('info', [{ type: 'acces', statut: 200, [CLE_SENSIBLE]: 'x' }], 't'));
  assert.deepEqual([acces.type, acces.statut, acces[CLE_SENSIBLE]], ['acces', 200, '[redacted]']);
  // Les champs réservés ne sont pas écrasés par l'objet.
  assert.equal(JSON.parse(ligneJson('warn', [{ niveau: 'faux', ts: 'faux' }], 't')).niveau, 'warn');
  // Structure circulaire : au moins le message, jamais d'exception.
  const boucle = {}; boucle.moi = boucle;
  assert.doesNotThrow(() => JSON.parse(ligneJson('info', ['msg', [boucle]], 't')));
});

test('JRN-3 — processus réel en LOG_FORMAT=json : lignes parsables, aucun secret', () => {
  const script = [
    "const { logger } = await import('./src/shared/http/logger.js');",
    `logger.info('[demarrage] API prête');`,
    `logger.warn({ type: 'alerte', etat: 'declenchee', alerte: 'http_5xx_rate' });`,
    `logger.error('[req-2] GET /y —', new Error('échec postgres://u:' + process.env.MDP_TEST + '@h/db'));`,
  ].join('\n');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: backendRoot,
    env: { ...process.env, LOG_FORMAT: 'json', LOG_LEVEL: 'info', MDP_TEST: MDP },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const lignes = `${r.stdout}${r.stderr}`.split('\n').filter((l) => l.startsWith('{'));
  const objets = lignes.map((l) => JSON.parse(l));
  assert.deepEqual(objets.map((o) => o.niveau), ['info', 'warn', 'error']);
  assert.equal(objets[1].alerte, 'http_5xx_rate');
  assert.ok(!`${r.stdout}${r.stderr}`.includes(MDP), 'le mot de passe ne sort jamais');
});

test('JRN-4 — hors production sans LOG_FORMAT : texte', () => {
  if (process.env.LOG_FORMAT) return; // forcé par l'environnement : rien à vérifier ici
  assert.equal(FORMAT_JOURNAL, 'texte');
});
