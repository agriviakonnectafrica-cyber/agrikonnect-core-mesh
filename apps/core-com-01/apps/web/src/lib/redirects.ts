/**
 * Organisation active mémorisée (en-tête `X-Organization-Id`).
 *
 * L'ancien aiguillage par rôle (espaces producteur, coopérative, administration,
 * écran de connexion) est retiré avec les modules V1 : cette application ouvre
 * directement Messages, Appels audio, Notifications et Synchronisation.
 */
const CLE_CONTEXTE = 'agrikonnect.activeOrganizationId';

/** Lecture du contexte actif mémorisé (organisations multiples). */
export function getActiveOrganizationId(): string | null {
  try {
    return globalThis.localStorage?.getItem(CLE_CONTEXTE) ?? null;
  } catch {
    return null;
  }
}

/** Mémorisation du contexte actif. */
export function setActiveOrganizationId(id: string | null): void {
  try {
    if (id === null) globalThis.localStorage?.removeItem(CLE_CONTEXTE);
    else globalThis.localStorage?.setItem(CLE_CONTEXTE, id);
  } catch {
    /* stockage indisponible : le contexte reste explicite à l'appel */
  }
}
