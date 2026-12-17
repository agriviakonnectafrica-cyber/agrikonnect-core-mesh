/**
 * Mission V1-COREMESH, Phase 3 (2026-12-17) — audit à 100 % du contrat servi
 * (`src/docs/openapi.json`) contre les routes RÉELLEMENT chargées par Express.
 *
 *  CR-1 parité exacte : chaque route montée est décrite, chaque opération décrite
 *       est montée (routeurs importés, pile Express lue, pas d'analyse de texte) ;
 *  CR-2 paramètres de chemin : déclarés, obligatoires, exactement ceux du chemin
 *       (dont les deux DELETE corrigés : push-devices/:id et blocks/:userId) ;
 *  CR-3 sécurité : jeton de service sur /integration, signature LiveKit sur le
 *       webhook (corrigé : le contrat annonçait un jeton utilisateur), rien sur
 *       la santé, jeton utilisateur partout ailleurs ; chaque opération a une réponse ;
 *  CR-4 la liste de montage de sync-openapi.mjs reflète src/routes/index.js.
 */
import './helpers/pinTestEnv.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const racine = new URL('../', import.meta.url);
const spec = JSON.parse(readFileSync(new URL('src/docs/openapi.json', racine), 'utf8'));
const sourceIndex = readFileSync(new URL('src/routes/index.js', racine), 'utf8');

/** Montages `router.use("/prefixe", variable)` de src/routes/index.js → fichier du module. */
const montages = () => {
  const imports = Object.fromEntries([...sourceIndex.matchAll(/import (\w+) from "\.\.\/(modules\/[^"]+)";/g)].map(([, v, f]) => [v, f]));
  return [...sourceIndex.matchAll(/router\.use\("([^"]+)", (\w+)\);/g)]
    .filter(([, , v]) => imports[v])
    .map(([, prefixe, v]) => ({ prefixe, fichier: imports[v] }));
};

/** Opérations réellement enregistrées dans les routeurs Express (méthode + chemin complet). */
const operationsMontees = async () => {
  const ops = new Set(['GET /api/v1/health']);
  for (const { prefixe, fichier } of montages()) {
    const { default: routeur } = await import(new URL(`src/${fichier}`, racine));
    for (const couche of routeur.stack) {
      if (!couche.route) continue;
      for (const methode of Object.keys(couche.route.methods)) {
        const sous = couche.route.path === '/' ? '' : couche.route.path;
        ops.add(`${methode.toUpperCase()} /api/v1${prefixe}${sous}`);
      }
    }
  }
  return ops;
};

const METHODES = ['get', 'post', 'put', 'patch', 'delete'];
const operationsDecrites = () => new Set(Object.entries(spec.paths).flatMap(([c, item]) => Object.keys(item).filter((m) => METHODES.includes(m)).map((m) => `${m.toUpperCase()} ${c}`)));

test('CR-1 — parité exacte entre routes Express chargées et contrat servi', async () => {
  const montees = await operationsMontees();
  const decrites = operationsDecrites();
  const nonDecrites = [...montees].filter((o) => !decrites.has(o));
  const nonMontees = [...decrites].filter((o) => !montees.has(o));
  assert.deepEqual(nonDecrites, [], 'montées mais non décrites');
  assert.deepEqual(nonMontees, [], 'décrites mais non montées');
  assert.ok(montees.size >= 40, `${montees.size} opérations`);
});

test('CR-2 — paramètres de chemin : exactement ceux du chemin, obligatoires', async () => {
  const { ecartsParametres } = await import('../scripts/sync-openapi.mjs');
  assert.deepEqual(ecartsParametres(spec.paths), []);
  const push = spec.paths['/api/v1/comm/me/push-devices/:id'].delete.parameters;
  const blocage = spec.paths['/api/v1/messaging/blocks/:userId'].delete.parameters;
  assert.deepEqual(push.map((p) => [p.name, p.in, p.required]), [['id', 'path', true]]);
  assert.deepEqual(blocage.map((p) => [p.name, p.in, p.required]), [['userId', 'path', true]]);
  // Détecteur : un DELETE sans paramètre est bien signalé.
  assert.equal(ecartsParametres({ '/x/:id': { delete: { responses: {} } } }).length, 1);
});

test('CR-3 — sécurité et réponses de chaque opération', () => {
  for (const [chemin, item] of Object.entries(spec.paths)) {
    for (const [methode, op] of Object.entries(item)) {
      if (!METHODES.includes(methode)) continue;
      const id = `${methode.toUpperCase()} ${chemin}`;
      const schemas = (op.security ?? []).flatMap((s) => Object.keys(s));
      if (chemin.startsWith('/api/v1/integration')) assert.deepEqual(schemas, ['serviceAuth'], id);
      else if (chemin.startsWith('/api/v1/webhooks')) assert.deepEqual(schemas, ['livekitWebhookSignature'], id);
      else if (chemin === '/api/v1/health') assert.deepEqual(schemas, [], id);
      else assert.deepEqual(schemas, ['bearerAuth'], id);
      assert.ok(Object.keys(op.responses ?? {}).length > 0, `${id} : aucune réponse`);
    }
  }
});

test('CR-4 — la liste de montage de sync-openapi.mjs reflète src/routes/index.js', () => {
  const script = readFileSync(new URL('scripts/sync-openapi.mjs', racine), 'utf8');
  const declares = [...script.matchAll(/\['([^']+)', 'src\/(modules\/[^']+)', 'router'/g)].map(([, p, f]) => `${p} ${f}`).sort();
  const reels = montages().map(({ prefixe, fichier }) => `${prefixe} ${fichier}`).sort();
  assert.deepEqual(declares, reels);
});
