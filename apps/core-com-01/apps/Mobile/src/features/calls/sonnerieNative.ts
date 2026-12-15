import { Vibration } from 'react-native';

import { creerSonnerie, type Sonnerie } from './sonnerie';

/**
 * Pilote natif de la sonnerie au premier plan : expo-audio (lecture en boucle
 * de `assets/sons/sonnerie-appel.wav`) + `Vibration` en motif répété.
 *
 * Le lecteur est créé à chaque sonnerie et LIBÉRÉ à l'arrêt (`remove`) : le
 * focus audio est rendu avant que LiveKit n'ouvre le micro. `require`
 * paresseux et protégé : sans expo-audio, l'appareil vibre seulement.
 * Le mode silencieux d'iOS est respecté (pas de `playsInSilentMode`), comme
 * pour une sonnerie système.
 */
declare const require: (id: string) => any;

let lecteur: { play: () => void; pause: () => void; remove: () => void; loop: boolean } | null = null;

function chargerAudio(): { createAudioPlayer: (source: unknown) => any } | null {
  try {
    return require('expo-audio');
  } catch {
    return null;
  }
}

export const sonnerieAppel: Sonnerie = creerSonnerie({
  jouerEnBoucle() {
    const audio = chargerAudio();
    if (!audio) return;
    lecteur?.remove();
    lecteur = audio.createAudioPlayer(require('../../../assets/sons/sonnerie-appel.wav'));
    lecteur!.loop = true;
    lecteur!.play();
  },
  couperSon() {
    const courant = lecteur;
    lecteur = null;
    if (!courant) return;
    try {
      courant.pause();
    } finally {
      courant.remove();
    }
  },
  vibrer: (motif, repeter) => Vibration.vibrate(motif, repeter),
  arreterVibration: () => Vibration.cancel(),
});
