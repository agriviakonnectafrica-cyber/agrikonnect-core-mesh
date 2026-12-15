/**
 * Contrôles de démarrage en production (fonction pure, testée).
 *
 * `CORS_ORIGIN` ne peut pas contenir `*` : avec `credentials: true`, toute
 * origine pourrait appeler l'API au nom d'un utilisateur connecté. Les
 * messages citent les variables, jamais leurs valeurs.
 *
 * Les anciennes clés `MFA_ENCRYPTION_KEY` et `SETTINGS_SECRET_KEY` ne sont
 * plus exigées : la MFA et les paramètres d'administration appartiennent à V1,
 * dont ce code n'embarque plus aucune implémentation.
 */
export const verifierSecuriteProduction = ({ NODE_ENV, CORS_ORIGIN } = {}) => {
  const erreurs = [];
  if (NODE_ENV !== 'production') return { erreurs };
  const origines = String(CORS_ORIGIN ?? '').split(',').map((o) => o.trim());
  if (origines.includes('*')) {
    erreurs.push('CORS_ORIGIN ne peut pas contenir « * » en production : liste les origines https autorisées.');
  }
  return { erreurs };
};
