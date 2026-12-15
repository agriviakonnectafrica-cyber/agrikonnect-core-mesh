/**
 * Canaux de notification Android et catégorie d'appel — règles PURES (sans
 * module natif), testées sous Node (tests/sonneries-canaux.test.mts).
 *
 * Identifiants IDENTIQUES au backend (`backend/src/integrations/push.js`) :
 *   - `agrikonnect-messages` : messages, contact, notifications — importance
 *     HAUTE, son par défaut, vibration courte ;
 *   - `agrikonnect-calls` : appels entrants — importance MAXIMALE, son par
 *     défaut, vibration longue, visible sur l'écran verrouillé, traverse le
 *     mode « Ne pas déranger ».
 *
 * Android fige la configuration d'un canal à sa création (seul l'utilisateur
 * peut ensuite la modifier dans les réglages) : changer un réglage ici exige un
 * NOUVEL identifiant, côté application ET côté serveur.
 */

export const CANAL_MESSAGES = 'agrikonnect-messages';
export const CANAL_APPELS = 'agrikonnect-calls';
export const CATEGORIE_APPEL_ENTRANT = 'incoming-call';

export const VIBRATION_MESSAGES = [0, 250, 250, 250];
export const VIBRATION_APPELS = [0, 500, 300, 500, 300, 500];

/** Sous-ensemble des énumérations d'expo-notifications utilisé ici (injecté : testable sans module natif). */
export interface EnumsNotifications {
  AndroidImportance: { HIGH: number; MAX: number };
  AndroidNotificationVisibility: { PUBLIC: number; PRIVATE: number };
}

export interface DefinitionCanal {
  id: string;
  config: {
    name: string;
    description: string;
    importance: number;
    sound: 'default';
    enableVibrate: true;
    vibrationPattern: number[];
    lockscreenVisibility: number;
    bypassDnd: boolean;
    showBadge: boolean;
  };
}

/** Les deux canaux à créer au démarrage (pur, testé). */
export function definitionsCanaux(enums: EnumsNotifications): DefinitionCanal[] {
  return [
    {
      id: CANAL_MESSAGES,
      config: {
        name: 'Messages et notifications',
        description: 'Nouveaux messages, demandes de contact et alertes AgriKonnect.',
        importance: enums.AndroidImportance.HIGH,
        sound: 'default',
        enableVibrate: true,
        vibrationPattern: VIBRATION_MESSAGES,
        // Contenu masqué sur l'écran verrouillé : un message peut être personnel.
        lockscreenVisibility: enums.AndroidNotificationVisibility.PRIVATE,
        bypassDnd: false,
        showBadge: true,
      },
    },
    {
      id: CANAL_APPELS,
      config: {
        name: 'Appels entrants',
        description: 'Sonnerie des appels audio AgriKonnect, même téléphone verrouillé.',
        importance: enums.AndroidImportance.MAX,
        sound: 'default',
        enableVibrate: true,
        vibrationPattern: VIBRATION_APPELS,
        lockscreenVisibility: enums.AndroidNotificationVisibility.PUBLIC,
        bypassDnd: true,
        showBadge: false,
      },
    },
  ];
}

/** Canal d'une notification selon ses données de push (pur, testé). */
export function canalPourDonnees(donnees: Record<string, string | undefined> | null | undefined): string {
  if (donnees?.channelId === CANAL_APPELS || donnees?.channelId === CANAL_MESSAGES) return donnees.channelId;
  if (donnees?.genre === 'APPEL_ENTRANT' || donnees?.genre === 'APPEL_TERMINE') return CANAL_APPELS;
  return CANAL_MESSAGES;
}

/**
 * Crée les canaux Android et la catégorie `incoming-call` (idempotent : Android
 * ignore la recréation d'un canal existant). Jamais bloquant : un échec est
 * signalé à `noter` et n'empêche pas l'application de démarrer.
 */
export async function configurerCanaux(
  notifications: any,
  plateforme: string,
  noter: (erreur: unknown) => void = () => undefined,
): Promise<void> {
  try {
    if (plateforme === 'android') {
      for (const canal of definitionsCanaux(notifications)) {
        // eslint-disable-next-line no-await-in-loop
        await notifications.setNotificationChannelAsync(canal.id, canal.config);
      }
    }
    // iOS : catégorie portée par l'alerte APNs de repli (`aps.category`).
    // Toucher la notification ouvre l'application, qui affiche Accepter / Refuser.
    await notifications.setNotificationCategoryAsync?.(CATEGORIE_APPEL_ENTRANT, [
      { identifier: 'answer', buttonTitle: 'Répondre', options: { opensAppToForeground: true } },
    ]);
  } catch (erreur) {
    noter(erreur);
  }
}
