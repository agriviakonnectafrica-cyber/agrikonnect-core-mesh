/**
 * Authentification service-à-service (contrat inter-blocs).
 *
 * Les microservices du Bloc 2 (geo-worker GeoAI V3, ingestion IoT V4, IA V8)
 * et du Bloc 3 (conformité V9, passerelle partenaires V10) appellent le Bloc 1
 * avec `Authorization: Bearer <jeton>`. Les jetons sont déclarés dans
 * `INTEGRATION_SERVICE_TOKENS`, au format `nom:jeton` séparés par des virgules,
 * ce qui permet un jeton par consommateur et la rotation sans coupure (deux
 * jetons actifs pour un même nom).
 *
 * Fermé par défaut : sans jeton configuré, toute requête est refusée.
 * Un jeton de moins de 32 caractères est ignoré.
 * Ces jetons ne donnent jamais accès aux routes utilisateurs : ils ne sont
 * acceptés que par le routeur `/integration`.
 */
import { timingSafeEqual } from 'node:crypto';
import { ApiError } from '../shared/errors/ApiError.js';
import { sha256 } from '../shared/crypto.js';

const MIN_TOKEN_LENGTH = 32;

/** Fonction pure (testée) : lit la configuration des jetons de service. */
export const parseServiceTokens = (raw = '') =>
  String(raw)
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const separator = entry.indexOf(':');
      if (separator <= 0) return null;
      const name = entry.slice(0, separator).trim();
      const token = entry.slice(separator + 1).trim();
      if (!/^[a-z0-9][a-z0-9_-]{1,40}$/i.test(name) || token.length < MIN_TOKEN_LENGTH) return null;
      return { name, digest: sha256(token) };
    })
    .filter(Boolean);

const sameDigest = (a, b) => {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
};

/** Renvoie le nom du service authentifié, ou `null`. */
export const matchServiceToken = (token, configured) => {
  if (typeof token !== 'string' || token.length < MIN_TOKEN_LENGTH) return null;
  const digest = sha256(token);
  // Parcours complet : la durée ne dépend pas de la position du jeton reconnu.
  let found = null;
  for (const entry of configured) {
    if (sameDigest(entry.digest, digest) && !found) found = entry.name;
  }
  return found;
};

export const serviceAuth = (req, _res, next) => {
  const configured = parseServiceTokens(process.env.INTEGRATION_SERVICE_TOKENS);
  if (!configured.length) {
    return next(ApiError.unauthorized('API d\'intégration désactivée : aucun jeton de service configuré'));
  }

  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : null;
  const service = matchServiceToken(token, configured);
  if (!service) return next(ApiError.unauthorized('Jeton de service invalide'));

  req.service = { name: service };
  next();
};
