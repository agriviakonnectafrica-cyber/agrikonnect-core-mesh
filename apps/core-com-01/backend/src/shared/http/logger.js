/**
 * Exigences CDC couvertes : SEC-11, NFR-05.
 *
 * Chaque identifiant renvoie à la règle appliquée dans ce fichier ; la preuve
 * exécutable correspondante est référencée dans `tests/` (voir docs/TRACEABILITY.md).
 */
import { env } from '../../config/env.js';

/**
 * Journalisation applicative.
 *
 * SEC-11 — aucune donnée sensible dans les journaux : les clés susceptibles de
 * porter un secret (mot de passe, jeton, clé d'API, en-tête d'autorisation,
 * secret TOTP) sont remplacées avant écriture, y compris lorsqu'elles
 * apparaissent dans un objet imbriqué.
 */

const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
const currentLevel = LEVELS[env.LOG_LEVEL] ?? LEVELS.info;

/** Phase 4 — format : JSON par défaut en production (agrégation), texte ailleurs. */
export const FORMAT_JOURNAL = env.LOG_FORMAT ?? (env.isProd ? 'json' : 'texte');

const SENSITIVE_KEYS = [
  'password',
  'newpassword',
  'currentpassword',
  'passwordhash',
  'token',
  'accesstoken',
  'refreshtoken',
  'tokenhash',
  'authorization',
  'apikey',
  'keyhash',
  'secret',
  'secrethash',
  'mfaencryptionkey',
  'otp',
  'code',
  'backupcodes',
];

const REDACTED = '[redacted]';

const isSensitive = (key) => SENSITIVE_KEYS.includes(String(key).toLowerCase().replace(/[_-]/g, ''));

/**
 * SEC-11 (Phase 4) — secrets glissés DANS une chaîne : un message d'erreur de
 * pilote contient souvent l'URL de connexion complète (`postgres://u:mdp@hôte`),
 * un en-tête recopié contient `Bearer <jeton>`. La partie secrète est masquée,
 * le reste du message (diagnostic) est conservé.
 */
export const masquerChaine = (texte) =>
  String(texte)
    // schéma://utilisateur:motdepasse@ → schéma://utilisateur:[redacted]@
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]+):[^\s@'"]+@/gi, `$1:${REDACTED}@`)
    // Bearer <jeton> / Basic <jeton>
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, `$1 ${REDACTED}`)
    // JWT isolé (trois segments base64url commençant par eyJ)
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, REDACTED)
    // ?token=… / &apikey=… dans une URL
    .replace(/([?&](?:token|access_token|refresh_token|apikey|api_key|key|secret|password)=)[^&\s'"]+/gi, `$1${REDACTED}`);

/** Remplace récursivement toute valeur dont la clé est sensible. */
export const redact = (value, depth = 0) => {
  if (typeof value === 'string') return masquerChaine(value);
  if (value instanceof Error) {
    return {
      name: value.name,
      message: masquerChaine(value.message),
      code: value.code ?? null,
      stack: value.stack ? masquerChaine(value.stack) : undefined,
    };
  }
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, isSensitive(key) ? REDACTED : redact(item, depth + 1)]),
  );
};

const stamp = () => new Date().toISOString();

/**
 * Ligne JSON (Phase 4) : `ts`, `niveau`, `msg` (chaînes jointes), puis les
 * champs du premier objet simple (ligne d'accès, alerte…) ; les erreurs vont
 * dans `erreur` ; tout autre argument dans `donnees`. Une ligne = un événement :
 * jamais de retour à la ligne brut (pile comprise, échappée par JSON).
 */
export const ligneJson = (level, args, horodatage = stamp()) => {
  const nettoyes = args.map((arg) => redact(arg));
  const ligne = { ts: horodatage, niveau: level };
  const textes = [];
  const donnees = [];
  args.forEach((arg, i) => {
    const valeur = nettoyes[i];
    if (typeof valeur === 'string') textes.push(valeur.trim());
    else if (arg instanceof Error) ligne.erreur = valeur;
    else if (valeur && typeof valeur === 'object' && !Array.isArray(valeur) && !ligne.champs) {
      ligne.champs = true;
      for (const [cle, v] of Object.entries(valeur)) if (!(cle in ligne)) ligne[cle] = v;
    } else if (valeur !== undefined) donnees.push(valeur);
  });
  delete ligne.champs;
  if (textes.length) ligne.msg = textes.join(' ');
  if (donnees.length) ligne.donnees = donnees;
  try {
    return JSON.stringify(ligne);
  } catch {
    // Structure circulaire ou BigInt : on garde au moins le message.
    return JSON.stringify({ ts: horodatage, niveau: level, msg: textes.join(' '), illisible: true });
  }
};

const log = (level, ...args) => {
  if (LEVELS[level] < currentLevel) return;
  const consoleFn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  if (FORMAT_JOURNAL === 'json') {
    consoleFn(ligneJson(level, args));
    return;
  }
  consoleFn(`[${stamp()}] [${level.toUpperCase()}]`, ...args.map((arg) => redact(arg)));
};

export const logger = {
  debug: (...a) => log('debug', ...a),
  info: (...a) => log('info', ...a),
  warn: (...a) => log('warn', ...a),
  error: (...a) => log('error', ...a),
};
