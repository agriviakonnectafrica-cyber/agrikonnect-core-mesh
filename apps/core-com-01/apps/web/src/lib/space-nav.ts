import { tr } from '@/i18n';

/**
 * Navigation de l'application — périmètre STRICT des 4 modules transversaux :
 * Messages, Appels audio, Notifications (Push/SMS) et Synchronisation.
 *
 * Les espaces par rôle des anciens modules métier V1 (producteur, coopérative,
 * entreprise, agronome, administration, assistance) et leurs liens sont
 * retirés : aucun lien ne mène plus à une page supprimée.
 */

export interface LienEspace {
  to: string;
  label: string;
  icone?: string;
  badge?: string | number;
  children?: LienEspace[];
}

export interface GroupeEspace {
  titre: string;
  items: LienEspace[];
}

export interface EspaceDef {
  id: string;
  titre: string;
  groupes: GroupeEspace[];
}

export const ESPACE_COMMUNICATION: EspaceDef = {
  id: 'communication',
  get titre() { return 'Communications'; },
  groupes: [
    {
      get titre() { return tr('ui.menuPrincipal'); },
      items: [
        { to: '/app/messages', get label() { return 'Discussions'; }, icone: 'message' },
        { to: '/status', get label() { return 'Statuts (24 h)'; }, icone: 'cible' },
        { to: '/app/calls', get label() { return 'Appels audio'; }, icone: 'appel' },
        { to: '/comm-profile', get label() { return 'Profil de communication'; }, icone: 'personne' },
        { to: '/app/notifications', get label() { return tr('ui.notifications'); }, icone: 'cloche' },
        { to: '/notifications/preferences', get label() { return 'Préférences (Push, SMS)'; }, icone: 'reglages' },
      ],
    },
  ],
};

/**
 * Entrées affichées seulement si le serveur les autorisera : un rôle sans
 * `messages.read` / `calls.join` ne reçoit pas un lien menant à 403.
 * Même table que le Mobile (`apps/Mobile/src/lib/space-nav.ts`).
 */
export const PERMISSIONS_COMMUNICATION: Readonly<Record<string, string>> = {
  '/app/messages': 'messages.read',
  '/app/calls': 'calls.join',
  '/status': 'messages.read',
};

export function filtrerCommunication(groupes: GroupeEspace[], permissions: readonly string[]): GroupeEspace[] {
  const autorise = (to: string) => {
    const requise = PERMISSIONS_COMMUNICATION[to];
    return !requise || permissions.includes('*') || permissions.includes(requise);
  };
  return groupes
    .map((groupe) => ({ ...groupe, items: groupe.items.filter((item) => autorise(item.to)) }))
    .filter((groupe) => groupe.items.length > 0);
}
