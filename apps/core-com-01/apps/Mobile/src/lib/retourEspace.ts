/**
 * Lien « ← Espace » : retour de la communication (COMP-05) vers l'espace
 * métier de la personne (V1 ou la version qui héberge le module).
 *
 * L'adresse vient de la configuration de build, jamais de l'utilisateur.
 * Règles de sûreté : `https:` obligatoire ; `http:` toléré seulement pour le
 * développement local (localhost, 127.0.0.1, émulateur Android 10.0.2.2).
 * Toute autre forme (javascript:, data:, schéma inconnu, URL invalide) est
 * ignorée : le lien n'est alors pas affiché.
 */
const HOTES_LOCAUX = new Set(['localhost', '127.0.0.1', '10.0.2.2']);

export function urlRetourEspace(brut: string | undefined | null): string | null {
  const valeur = brut?.trim();
  if (!valeur) return null;
  let url: URL;
  try {
    url = new URL(valeur);
  } catch {
    return null;
  }
  if (url.username || url.password) return null; // jamais d'identifiants dans un lien
  if (url.protocol === 'https:') return url.toString();
  if (url.protocol === 'http:' && HOTES_LOCAUX.has(url.hostname)) return url.toString();
  return null;
}
