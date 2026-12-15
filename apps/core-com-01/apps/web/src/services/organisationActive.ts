import { getActiveOrganizationId, setActiveOrganizationId } from '@/lib/redirects';
import { queryClient } from '@/services/query';

/**
 * Contexte d'organisation actif (en-tête `X-Organization-Id`), côté Web.
 * Miroir de apps/Mobile/src/services/organisationActive.ts.
 */

/**
 * Audit W-H2 — organisation mémorisée, SEULEMENT si elle appartient au compte
 * connecté. Une valeur laissée par un autre compte (poste partagé) est effacée :
 * envoyée au serveur, elle provoquerait un 404 « Organisation introuvable »
 * sur chaque route multi-tenant.
 */
export function organisationActiveValide(organisationsDuCompte: ReadonlyArray<{ id: string }> | undefined | null): string | null {
  const memorisee = getActiveOrganizationId();
  if (!memorisee) return null;
  if (organisationsDuCompte?.some((organisation) => organisation.id === memorisee)) return memorisee;
  setActiveOrganizationId(null);
  return null;
}

/**
 * Audit WM-M4 — tout changement de contexte invalide le cache : sans cela, les
 * écrans de l'organisation A restent affichés alors que les écritures partent
 * sous l'en-tête de B. Point d'entrée UNIQUE (barre latérale, page Organisations).
 */
export function changerOrganisationActive(id: string | null): void {
  setActiveOrganizationId(id || null);
  void queryClient.invalidateQueries();
}
