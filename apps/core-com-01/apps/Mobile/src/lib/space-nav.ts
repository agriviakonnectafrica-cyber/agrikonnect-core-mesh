/**
 * Navigation MOBILE de l'application de communication — un seul espace.
 *
 * Parité Web : apps/web/src/lib/space-nav.ts (`ESPACE_COMMUNICATION`). Les
 * espaces V1 (administration, producteur, coopérative, profil, site public)
 * ont été retirés avec leurs écrans. Les permissions servent
 * à l'AFFICHAGE ; le serveur revérifie tout.
 */
export interface Libelle {
  fr: string;
  en: string;
}

export interface LienCommunication {
  route: string;
  libelle: Libelle;
  icone: string;
  /** Au moins une de ces permissions est requise pour afficher l'entrée. */
  permissions?: readonly string[];
}

const l = (fr: string, en: string): Libelle => ({ fr, en });

export const MENU_COMMUNICATION: { titre: Libelle; liens: readonly LienCommunication[] } = {
  titre: l('Communication', 'Communication'),
  liens: [
    { route: '/messages', libelle: l('Discussions', 'Chats'), icone: 'chatbubbles-outline', permissions: ['messages.read'] },
    { route: '/status', libelle: l('Statuts (24 h)', 'Status (24 h)'), icone: 'aperture-outline', permissions: ['messages.read'] },
    { route: '/calls', libelle: l('Appels audio', 'Audio calls'), icone: 'call-outline', permissions: ['calls.start', 'calls.join'] },
    { route: '/comm-profile', libelle: l('Profil de communication', 'Communication profile'), icone: 'person-circle-outline' },
    { route: '/notifications', libelle: l('Notifications', 'Notifications'), icone: 'notifications-outline', permissions: ['notifications.read'] },
    { route: '/notifications/preferences', libelle: l('Préférences (Push, SMS)', 'Preferences (Push, SMS)'), icone: 'options-outline', permissions: ['notifications.read'] },
  ],
};

/**
 * Entrées visibles selon les permissions de communication renvoyées par
 * `GET /me`. Liste vide (profil repris hors ligne) : tout reste affiché, le
 * serveur tranchera au retour du réseau.
 */
export function liensVisibles(permissions: readonly string[]): LienCommunication[] {
  if (permissions.length === 0 || permissions.includes('*')) return [...MENU_COMMUNICATION.liens];
  return MENU_COMMUNICATION.liens.filter((lien) => !lien.permissions || lien.permissions.some((p) => permissions.includes(p)));
}
