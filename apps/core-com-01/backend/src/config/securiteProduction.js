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
 *
 * Phase 4 (fail-closed) : chaque origine CORS est une origine `https`
 * publique (ni `http`, ni hôte local ou privé, ni chemin) et la liste n'est
 * pas vide ; `SUPABASE_URL` est en `https` sur un hôte public.
 */

/** Hôtes locaux ou de réseaux privés : refusés en production. */
const HOTE_LOCAL_OU_PRIVE = /^(?:localhost|.*\.localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\]|10(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2})$/i;

/** Vrai si `valeur` est une URL https sur un hôte public, sans identifiants. */
export const estHttpsPublique = (valeur) => {
  try {
    const url = new URL(String(valeur));
    return url.protocol === 'https:' && !HOTE_LOCAL_OU_PRIVE.test(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
};

/** Vrai si `valeur` est exactement une origine (schéma + hôte + port), sans chemin. */
const estOrigineSeule = (valeur) => {
  try {
    return new URL(valeur).origin === valeur.replace(/\/$/, '');
  } catch {
    return false;
  }
};

export const verifierSecuriteProduction = ({ NODE_ENV, CORS_ORIGIN, SUPABASE_URL } = {}) => {
  const erreurs = [];
  if (NODE_ENV !== 'production') return { erreurs };
  const origines = String(CORS_ORIGIN ?? '').split(',').map((o) => o.trim()).filter(Boolean);
  if (origines.includes('*')) {
    erreurs.push('CORS_ORIGIN ne peut pas contenir « * » en production : liste les origines https autorisées.');
  }
  if (origines.length === 0) {
    erreurs.push('CORS_ORIGIN est vide en production : liste les origines https du site web.');
  }
  origines.forEach((origine, rang) => {
    if (origine === '*') return; // déjà signalé ci-dessus
    if (!estHttpsPublique(origine) || !estOrigineSeule(origine)) {
      erreurs.push(`CORS_ORIGIN (entrée n° ${rang + 1}) doit être une origine https publique, sans chemin, en production.`);
    }
  });
  if (SUPABASE_URL !== undefined && !estHttpsPublique(SUPABASE_URL)) {
    erreurs.push('SUPABASE_URL doit être une adresse https publique en production.');
  }
  return { erreurs };
};
