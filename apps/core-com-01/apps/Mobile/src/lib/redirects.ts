/**
 * Organisation active (en-tête `X-Organization-Id`).
 *
 * Seule fonction conservée de l'ancien module de redirections V1 (routes de
 * rôle, profil, espace, écran de connexion : retirés avec les modules métier).
 */
const CLE_CONTEXTE = 'agrikonnect.activeOrganizationId';

/**
 * Copie en MÉMOIRE du contexte actif : sur Android/iOS, `localStorage` n'existe
 * pas, le choix était perdu aussitôt (en-tête X-Organization-Id jamais envoyé).
 * La persistance native est assurée par services/organisationActive.ts.
 */
let contexteMemoire: string | null = null;

/** Lecture du contexte actif mémorisé (organisations multiples). */
export function getActiveOrganizationId(): string | null {
  try {
    return globalThis.localStorage?.getItem(CLE_CONTEXTE) ?? contexteMemoire;
  } catch {
    return contexteMemoire;
  }
}

/** Mémorisation du contexte actif. */
export function setActiveOrganizationId(id: string | null): void {
  contexteMemoire = id;
  try {
    if (id === null) globalThis.localStorage?.removeItem(CLE_CONTEXTE);
    else globalThis.localStorage?.setItem(CLE_CONTEXTE, id);
  } catch {
    /* stockage indisponible : la copie en mémoire suffit pour la session */
  }
}
