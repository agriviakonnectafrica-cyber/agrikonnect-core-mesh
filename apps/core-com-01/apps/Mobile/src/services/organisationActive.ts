import { setActiveOrganizationId } from '@/lib/redirects';
import { stockageLocal } from '@/services/stockageLocal';

/**
 * Organisation ACTIVE (comptes à plusieurs organisations) — comme le sélecteur
 * d'en-tête du Web. Sur Android, `localStorage` n'existe pas : le choix vivait
 * nulle part et l'en-tête `X-Organization-Id` n'était jamais envoyé (le serveur
 * retenait toujours l'organisation par défaut). Il est gardé en mémoire
 * (lib/redirects.ts) et rendu DURABLE ici (expo-sqlite/kv-store).
 */
const CLE = 'agrikonnect.activeOrganizationId';

export async function choisirOrganisationActive(id: string | null): Promise<void> {
  setActiveOrganizationId(id);
  try {
    if (id === null) await stockageLocal().removeItem(CLE);
    else await stockageLocal().setItem(CLE, id);
  } catch {
    /* stockage indisponible : le choix vaut pour la session */
  }
}

export async function restaurerOrganisationActive(): Promise<void> {
  try {
    const id = await stockageLocal().getItem(CLE);
    if (id) setActiveOrganizationId(id);
  } catch {
    /* rien à restaurer */
  }
}
