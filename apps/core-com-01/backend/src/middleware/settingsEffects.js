import { env } from '../config/env.js';
import { ApiError } from '../shared/errors/ApiError.js';

/**
 * Interrupteurs d'exploitation de la communication.
 *
 * Branché dans `app.js` **avant** les routes :
 *   app.use(env.apiPrefix, settingsEffects);
 *
 * Source : la CONFIGURATION (`COMM_MODULES_DISABLED`, `COMM_MAINTENANCE`),
 * et non plus la table `settings` de l'ancienne administration V1 (aucune
 * lecture SQL vers V1). Dans CORE-MESH, ces interrupteurs deviennent la
 * configuration du service (gestion de configuration CORE-MESH).
 *
 *  1. module listé dans `COMM_MODULES_DISABLED` → toute route du module
 *     répond **403 `module_disabled`** ;
 *  2. `COMM_MAINTENANCE=true` → écritures refusées (**403 `maintenance_mode`**),
 *     sauf `/webhooks` (rappels externes signés), `/integration` (services) et
 *     `/health`.
 */

/** Module → préfixes d'URL concernés (montage réel de `routes/index.js`). */
export const MODULE_PREFIXES = Object.freeze([
  /*
   * Appels audio : second interrupteur. L'interrupteur d'infrastructure
   * `CALLS_ENABLED` (désactivé par défaut) prime toujours — voir
   * src/modules/calls/callsConfig.js.
   */
  { module: 'appels', prefixes: ['/calls'] },
  // Les modules `sms` et `statuts` ont quitté COMP-05 le 2026-12-16.
]);

/** Le module est-il désactivé ? (fonction pure, testée) */
export const moduleDesactive = (flags, { module }) => flags[`modules.${module}`] === false;

const MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const EXEMPT_PREFIXES = ['/webhooks', '/integration', '/health'];

/** Drapeaux effectifs, même forme que l'ancienne lecture (`modules.<x>`, `platform.maintenance`). */
export const drapeauxDepuisConfiguration = ({ modulesDesactives = env.commModulesDisabled, maintenance = env.commMaintenance } = {}) => ({
  'platform.maintenance': maintenance,
  ...Object.fromEntries(modulesDesactives.map((m) => [`modules.${m}`, false])),
});

/** Lecture des drapeaux (modules qui en dépendent hors middleware). */
export const lireDrapeaux = async () => drapeauxDepuisConfiguration();

const normalizePath = (req) => {
  const brut = (req.originalUrl ?? req.url ?? '/').split('?')[0];
  if (brut.startsWith(env.apiPrefix)) return brut.slice(env.apiPrefix.length) || '/';
  return req.path || '/';
};

const matchModule = (chemin) =>
  MODULE_PREFIXES.find((entry) => entry.prefixes.some((p) => chemin === p || chemin.startsWith(`${p}/`))) ?? null;

export const settingsEffects = (req, _res, next) => {
  const chemin = normalizePath(req);
  const flags = drapeauxDepuisConfiguration();

  const entry = matchModule(chemin);
  if (entry && moduleDesactive(flags, entry)) {
    return next(ApiError.forbidden(`Module « ${entry.module} » désactivé par l'exploitation`, { code: 'module_disabled', module: entry.module }));
  }

  const exempt = EXEMPT_PREFIXES.some((p) => chemin === p || chemin.startsWith(`${p}/`));
  if (flags['platform.maintenance'] === true && MUTATION_METHODS.has(req.method) && !exempt) {
    return next(ApiError.forbidden('Communication en maintenance : opération temporairement refusée', { code: 'maintenance_mode' }));
  }
  return next();
};
