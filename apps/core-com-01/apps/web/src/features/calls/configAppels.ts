/**
 * AG-03 — lecture de `GET /calls/config` sans désynchronisation durable.
 *
 * Avant : la configuration n'était lue qu'UNE fois par session ; une coupure
 * réseau ou un serveur en démarrage (Render, 502/503) à ce moment-là laissait
 * les appels indisponibles jusqu'à la reconnexion, alors que le serveur les
 * avait activés. Désormais seule une RÉPONSE du serveur (enabled true/false,
 * 401, 403 module coupé…) fait foi ; une erreur de transport est retentée.
 * (Copie identique Web / Mobile : features/calls/configAppels.ts.)
 */
export const DELAI_RELECTURE_CONFIG_MS = 30_000;

/** Erreur de transport (statut 0, absent) ou serveur indisponible (5xx) : relire plus tard. */
export function doitRelireConfig(erreur: unknown): boolean {
  const statut = (erreur as { status?: unknown } | null)?.status;
  if (typeof statut !== 'number' || statut === 0) return true;
  return statut >= 500;
}
