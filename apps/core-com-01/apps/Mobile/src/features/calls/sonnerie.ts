/**
 * Sonnerie d'un appel entrant au PREMIER PLAN — logique PURE, testée sous Node
 * (tests/sonneries-canaux.test.mts). Le pilote natif (expo-audio + Vibration)
 * est dans `sonnerieNative.ts`.
 *
 * Application fermée ou téléphone verrouillé, c'est l'écran d'appel du système
 * (ConnectionService / CallKit) qui sonne. Application ouverte, l'écran
 * Accepter / Refuser in-app joue cette sonnerie : son en boucle + vibration
 * répétée, arrêtés à la réponse, au refus, à la fin ou à l'expiration.
 */
import type { CallPhase } from './callMachine';

/** Vibration identique au canal Android `agrikonnect-calls`. */
export const VIBRATION_SONNERIE = [0, 500, 300, 500, 300, 500];
/** Marge après `ringExpiresAt` : le serveur (calls.expireRinging) tranche, l'appareil ne sonne jamais au-delà. */
export const MARGE_EXPIRATION_MS = 2_000;

export interface PiloteSonnerie {
  jouerEnBoucle: () => void;
  couperSon: () => void;
  vibrer: (motif: number[], repeter: boolean) => void;
  arreterVibration: () => void;
}

export interface Sonnerie {
  readonly active: boolean;
  demarrer: () => void;
  arreter: () => void;
}

/**
 * Contrôleur idempotent : `demarrer` deux fois ne superpose pas deux sons,
 * `arreter` coupe toujours son ET vibration (même si rien ne joue). Une
 * erreur du lecteur audio n'empêche jamais la vibration, ni l'arrêt.
 */
export function creerSonnerie(pilote: PiloteSonnerie): Sonnerie {
  let active = false;
  const essayer = (action: () => void) => {
    try {
      action();
    } catch {
      /* lecteur indisponible : on continue (vibration seule) */
    }
  };
  return {
    get active() {
      return active;
    },
    demarrer() {
      if (active) return;
      active = true;
      essayer(() => pilote.vibrer(VIBRATION_SONNERIE, true));
      essayer(() => pilote.jouerEnBoucle());
    },
    arreter() {
      active = false;
      essayer(() => pilote.couperSon());
      essayer(() => pilote.arreterVibration());
    },
  };
}

/** Effet d'une transition de l'automate sur la sonnerie (pur, testé). */
export function actionSonnerie(avant: CallPhase, apres: CallPhase): 'demarrer' | 'arreter' | null {
  if (apres === 'incoming') return avant === 'incoming' ? null : 'demarrer';
  return avant === 'incoming' ? 'arreter' : null;
}

/** Délai avant l'arrêt local de la sonnerie (expiration), en ms ; `null` si date invalide. */
export function delaiExpiration(ringExpiresAt: string | null | undefined, maintenant = Date.now()): number | null {
  if (!ringExpiresAt) return null;
  const fin = Date.parse(ringExpiresAt);
  if (Number.isNaN(fin)) return null;
  return Math.max(0, fin - maintenant + MARGE_EXPIRATION_MS);
}
