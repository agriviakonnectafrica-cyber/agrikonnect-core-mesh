/**
 * Middleware d'erreur Sentry pour Express — propre au projet.
 *
 * Pourquoi pas `Sentry.setupExpressErrorHandler(app, { shouldHandleError })` :
 * dans `@sentry/node` 11, cette API est DÉPRÉCIÉE et IGNORE `shouldHandleError`
 * (filtre interne sur `error.status >= 500` seulement) ; une erreur Prisma de
 * doublon (renvoyée en 409 par l'API) y serait comptée comme une 500. Ce
 * middleware applique exactement la classification de `errorHandler.js`.
 *
 * Contexte joint à l'événement : requête SANS CORPS (méthode, URL, en-têtes,
 * query — nettoyés ensuite par `beforeSend` : authentification, cookies, jetons
 * et paramètres sensibles masqués),
 * identifiant de requête, identifiant technique de l'utilisateur et de
 * l'organisation active (aucune donnée personnelle).
 */
import * as Sentry from '@sentry/node';

/** Requête au format attendu par Sentry (`normalizedRequest`). */
export const requeteNormalisee = (req) => {
  const url = req.originalUrl ?? req.url ?? '';
  const hote = typeof req.get === 'function' ? req.get('host') : req.headers?.host;
  return {
    method: req.method,
    url: hote ? `${req.protocol ?? 'http'}://${hote}${url}` : url,
    headers: { ...(req.headers ?? {}) },
    query_string: url.includes('?') ? url.slice(url.indexOf('?') + 1) : undefined,
    // Aucun corps : il peut contenir des données personnelles (nom, téléphone, e-mail).
  };
};

/**
 * @param {(erreur: unknown) => boolean} doitSignalerErreur vrai si l'API renvoie l'erreur en 5xx
 */
export const middlewareErreurSentry = (doitSignalerErreur) => (erreur, req, _res, next) => {
  if (doitSignalerErreur(erreur)) {
    Sentry.withScope((scope) => {
      scope.setSDKProcessingMetadata({ normalizedRequest: requeteNormalisee(req) });
      if (req.id) scope.setTag('request_id', String(req.id));
      if (req.user?.id) scope.setUser({ id: String(req.user.id) });
      if (req.tenant?.organizationId) scope.setTag('organization_id', String(req.tenant.organizationId));
      Sentry.captureException(erreur, { mechanism: { type: 'auto.middleware.express', handled: false } });
    });
  }
  next(erreur);
};
