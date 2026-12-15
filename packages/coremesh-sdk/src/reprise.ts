/**
 * Politique de reprise : quoi rejouer, et combien de temps attendre.
 *
 * - Attente exponentielle à gigue complète (« full jitter ») :
 *   attente = aléa × min(plafond, base × 2^tentative). La gigue évite que
 *   toutes les versions relancent CORE-MESH au même instant après une panne.
 * - `Retry-After` du serveur est respecté (secondes ou date HTTP), borné par
 *   le plafond : un serveur ne peut pas bloquer un client indéfiniment.
 * - Seules les erreurs d'indisponibilité sont rejouées. Une écriture n'est
 *   rejouée QUE parce que sa clé d'idempotence reste constante : le serveur
 *   ne l'exécute donc qu'une fois.
 */

/** Statuts HTTP pour lesquels une nouvelle tentative a un sens. */
export const STATUTS_REJOUABLES: ReadonlySet<number> = new Set([408, 425, 429, 500, 502, 503, 504]);

/** Statuts signalant une saturation (le service demande explicitement de ralentir). */
export const STATUTS_SATURATION: ReadonlySet<number> = new Set([429, 503]);

/** Attente avant la tentative `n` (n = 0 pour la première reprise). */
export function attenteGigue(n: number, baseMs: number, plafondMs: number, aleatoire: () => number): number {
  const exponentielle = Math.min(plafondMs, baseMs * 2 ** n);
  const tirage = Math.min(Math.max(aleatoire(), 0), 1);
  return Math.floor(tirage * exponentielle);
}

/**
 * Lit `Retry-After` (RFC 9110 §10.2.3) : nombre de secondes ou date HTTP.
 * Renvoie une attente en ms bornée à [0, plafondMs], ou `null` si absent/illisible.
 */
export function lireRetryAfter(valeur: string | null, maintenantMs: number, plafondMs: number): number | null {
  if (!valeur) return null;
  const texte = valeur.trim();
  if (/^\d+$/.test(texte)) return Math.min(plafondMs, Number(texte) * 1000);
  const date = Date.parse(texte);
  if (Number.isNaN(date)) return null;
  return Math.min(plafondMs, Math.max(0, date - maintenantMs));
}
