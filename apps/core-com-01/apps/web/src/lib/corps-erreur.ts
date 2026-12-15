/**
 * Audit R8 (Lot C, Phase 2 V1) — lecture du corps d'une réponse d'erreur.
 *
 * Les exports CSV sont demandés en `responseType: 'text'` avec une
 * transformation identité (le CSV doit rester brut). En cas d'erreur, le corps
 * JSON du serveur `{ success:false, message, requestId, errors?, details? }`
 * arrive donc sous forme de CHAÎNE : lu tel quel, `message` et `requestId`
 * étaient perdus (message générique d'axios affiché à la place).
 *
 * Renvoie toujours un objet : l'objet reçu, l'objet JSON contenu dans une
 * chaîne, ou `{}` (corps vide, texte non JSON, tableau, valeur scalaire).
 * Module pur, sans dépendance : partagé à l'identique par le Web et le Mobile.
 */
export function lireCorpsErreur(donnees: unknown): Record<string, unknown> {
  if (typeof donnees === 'string') {
    const texte = donnees.trim();
    if (!texte.startsWith('{')) return {};
    try {
      return lireCorpsErreur(JSON.parse(texte) as unknown);
    } catch {
      return {};
    }
  }
  if (donnees && typeof donnees === 'object' && !Array.isArray(donnees)) {
    return donnees as Record<string, unknown>;
  }
  return {};
}
