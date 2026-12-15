/**
 * Aligne `src/docs/openapi.json` sur les routes RÉELLEMENT montées.
 *   node scripts/sync-openapi.mjs          → réécrit le contrat
 *   node scripts/sync-openapi.mjs --check  → échoue si contrat et routes divergent
 * Les opérations déjà décrites sont conservées telles quelles ; une route sans
 * description reçoit une entrée minimale ; une entrée sans route est retirée.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const racine = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const fichierSpec = path.join(racine, 'src', 'docs', 'openapi.json');

/** Montages de `src/routes/index.js` : préfixe → fichier de routes (et variable du routeur). */
const MONTAGES = [
  ['/comm/me/push-devices', 'src/modules/push/push.routes.js', 'router', 'V1 — Push'],
  ['/comm/me', 'src/modules/session/session.routes.js', 'router', 'Identité'],
  ['/notifications', 'src/modules/notifications/notifications.routes.js', 'router', 'Notifications'],
  ['/messaging', 'src/modules/messaging/messaging.routes.js', 'router', 'Messagerie'],
  ['/calls', 'src/modules/calls/calls.routes.js', 'router', 'Appels audio'],
  ['/sms', 'src/modules/smsDelivery/smsDelivery.routes.js', 'router', 'SMS'],
  ['/webhooks/twilio', 'src/modules/smsDelivery/smsDelivery.routes.js', 'twilioWebhookRouter', 'Webhooks'],
  ['/webhooks/livekit', 'src/modules/calls/calls.webhook.js', 'router', 'Webhooks'],
  ['/integration', 'src/modules/integration/integration.routes.js', 'router', 'Intégration V1→V10'],
  ['/statuses', 'src/modules/status/status.routes.js', 'router', 'Statuts'],
  ['/comm-profile', 'src/modules/commProfile/commProfile.routes.js', 'router', 'Profil de communication'],
];

export const routesMontees = () => {
  const routes = [{ methode: 'get', chemin: '/api/v1/health', tag: 'Santé' }];
  for (const [prefixe, fichier, variable, tag] of MONTAGES) {
    const source = fs.readFileSync(path.join(racine, fichier), 'utf8');
    const motif = new RegExp(`\\b${variable}\\.(get|post|put|patch|delete)\\(\\s*['"]([^'"]*)['"]`, 'g');
    for (const [, methode, sous] of source.matchAll(motif)) {
      const chemin = `/api/v1${prefixe}${sous === '/' ? '' : sous}`;
      routes.push({ methode, chemin, tag });
    }
  }
  return routes;
};

const securite = (chemin) => {
  if (chemin.startsWith('/api/v1/integration')) return [{ serviceAuth: [] }];
  if (chemin.startsWith('/api/v1/webhooks') || chemin === '/api/v1/health') return [];
  return [{ bearerAuth: [] }];
};

const spec = JSON.parse(fs.readFileSync(fichierSpec, 'utf8'));
const attendu = {};
for (const { methode, chemin, tag } of routesMontees()) {
  attendu[chemin] ??= {};
  attendu[chemin][methode] = spec.paths?.[chemin]?.[methode] ?? {
    tags: [tag],
    summary: `${methode.toUpperCase()} ${chemin}`,
    security: securite(chemin),
    responses: { 200: { $ref: '#/components/responses/Success' } },
  };
}
const trier = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
const nouveau = { ...spec, info: { ...spec.info, version: '1.1.0-comm' }, paths: trier(Object.fromEntries(Object.entries(attendu).map(([k, v]) => [k, trier(v)]))) };
const texte = `${JSON.stringify(nouveau, null, 2)}\n`;

if (process.argv.includes('--check')) {
  const actuel = fs.readFileSync(fichierSpec, 'utf8');
  if (actuel !== texte) {
    const avant = new Set(Object.entries(spec.paths ?? {}).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p}`)));
    const apres = new Set(Object.entries(nouveau.paths).flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m.toUpperCase()} ${p}`)));
    for (const op of avant) if (!apres.has(op)) console.error(`✖ décrit mais non monté : ${op}`);
    for (const op of apres) if (!avant.has(op)) console.error(`✖ monté mais non décrit : ${op}`);
    console.error('Contrat OpenAPI désaligné : node scripts/sync-openapi.mjs');
    process.exit(1);
  }
  console.log(`Contrat OpenAPI aligné : ${Object.keys(nouveau.paths).length} chemins.`);
} else {
  fs.writeFileSync(fichierSpec, texte);
  console.log(`openapi.json : ${Object.keys(nouveau.paths).length} chemins (avant : ${Object.keys(spec.paths ?? {}).length}).`);
}
