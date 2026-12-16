/**
 * Appels audio coupés côté serveur (pilote) : le backend répond 503 avec le
 * code `CALLS_UNAVAILABLE` (CALLS_ENABLED=false, LiveKit non configuré ou
 * module « appels » coupé dans l'administration — calls.service.js). Le code
 * `CALLS_DISABLED` est accepté aussi. Dans ce cas l'écran affiche un encart
 * informatif neutre avec « Réessayer », et non un bloc d'erreur technique.
 *
 * Fonction pure (sans React Native) : testée par tests/appels-indisponibles.test.mts.
 */
export const CODES_APPELS_INDISPONIBLES: readonly string[] = ['CALLS_UNAVAILABLE', 'CALLS_DISABLED'];

export function appelsIndisponibles(erreur: unknown): boolean {
  const code = (erreur as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && CODES_APPELS_INDISPONIBLES.includes(code);
}

/** Textes de l'encart (français par défaut, anglais si la langue est `en`). */
export function texteAppelsIndisponibles(locale: string): { titre: string; description: string; action: string } {
  return locale === 'en'
    ? {
        titre: 'Audio calls are temporarily unavailable',
        description: 'Your chats keep working. Please try again in a few moments.',
        action: 'Retry',
      }
    : {
        titre: 'Les appels audio sont temporairement indisponibles',
        description: 'Vos discussions restent accessibles. Réessayez dans quelques instants.',
        action: 'Réessayer',
      };
}

/** Contexte lu au moment du toucher sur « Appeler » (injecté : fonction pure). */
export interface ContexteIndisponibilite {
  /** Application lancée dans Expo Go (aucun module d'appel natif). */
  expoGo: boolean;
  /** Le build contient les modules natifs d'appel (LiveKit, CallKeep). */
  modulesNatifs: boolean;
  /** Configuration renvoyée par `GET /calls/config` (null : serveur non joint). */
  config: { enabled: boolean; reasons: string[] } | null;
}

/**
 * Message de l'alerte « Appel audio indisponible » pour l'UTILISATEUR FINAL.
 *
 * Jamais de code technique à l'écran (CALLS_ENABLED_FALSE,
 * LIVEKIT_NOT_CONFIGURED, MODULE_DISABLED_BY_ADMIN, nom de variable de
 * build…) : ces raisons restent côté serveur (`GET /calls/config`, journaux)
 * pour le support. L'utilisateur reçoit une phrase simple et une conduite à tenir.
 */
export function messageAppelIndisponible(contexte: ContexteIndisponibilite, locale: string): string {
  const fr = locale !== 'en';
  if (contexte.expoGo || !contexte.modulesNatifs) {
    return fr
      ? 'Cette version de l’application ne permet pas encore les appels audio. Installez la dernière version d’AgriKonnect pour appeler.'
      : 'This version of the app does not support audio calls yet. Install the latest AgriKonnect version to make calls.';
  }
  if (contexte.config && !contexte.config.enabled) {
    return fr
      ? 'Les appels audio sont momentanément indisponibles. Vos discussions restent accessibles ; réessayez un peu plus tard.'
      : 'Audio calls are temporarily unavailable. Your chats keep working; please try again later.';
  }
  return fr
    ? 'Le service d’appel est injoignable pour le moment. Vérifiez votre connexion ; une nouvelle tentative est automatique.'
    : 'The call service cannot be reached right now. Check your connection; it retries automatically.';
}
