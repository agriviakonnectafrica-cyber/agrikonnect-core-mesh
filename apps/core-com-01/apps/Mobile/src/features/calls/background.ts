import { Platform } from 'react-native';

import { appelsNatifsPossibles, chargerMessaging } from './native';
import { lireFinAppel, lireInvitation } from './pushPlan';
import { CANAL_APPELS, configurerCanaux, SON_SYSTEME } from '@/services/canauxNotifications';

import { afficherAppelEntrant, retirerAppelSysteme } from './systemCall';

declare const require: (id: string) => any;

/**
 * Réception des push d'appel quand l'application est en arrière-plan ou
 * FERMÉE (Android). Doit être enregistré au tout début du bundle, avant
 * l'application React : c'est fait dans `index.js`.
 *
 * Android : le serveur envoie un message FCM « data » prioritaire ; ce
 * gestionnaire s'exécute en tâche de fond et affiche l'écran d'appel natif.
 *
 * Aucune configuration CallKeep au chargement : la demande de compte d'appel
 * n'apparaît qu'au premier appel (compteAppel.ts). Tant que ce compte n'est
 * pas activé, un appel entrant sonne par une notification haute priorité du
 * canal `agrikonnect-calls` ; la toucher ouvre l'application (Accepter / Refuser).
 *
 * iOS : la sonnerie application fermée passe par PushKit (VoIP) et DOIT être
 * signalée à CallKit en code natif (AppDelegate) — voir
 * backend/docs/APPELS_AUDIO.md §8.3. Rien n'est fait ici pour iOS.
 */
export function enregistrerReceptionEnArrierePlan(): void {
  if (Platform.OS !== 'android' || !appelsNatifsPossibles()) return;
  const firebase = chargerMessaging();
  if (!firebase) return;
  firebase.setBackgroundMessageHandler(firebase.getMessaging(), async (message: any) => {
    const invitation = lireInvitation(message.data);
    if (invitation) {
      const natif = await afficherAppelEntrant(invitation.callId, invitation.callerName);
      if (!natif) await notifierAppelEntrant(invitation.callId, invitation.callerName);
      return;
    }
    const fin = lireFinAppel(message.data);
    if (fin) retirerAppelSysteme(fin, 'elsewhere');
  });
}

/**
 * Repli avant le premier appel : notification locale sur le canal des appels
 * (importance maximale, son système, écran verrouillé). Jamais bloquant.
 */
async function notifierAppelEntrant(callId: string, nomAppelant: string | null): Promise<void> {
  try {
    const notifications = require('expo-notifications');
    await configurerCanaux(notifications, Platform.OS);
    await notifications.scheduleNotificationAsync({
      content: {
        title: 'Appel audio entrant',
        body: nomAppelant ? `${nomAppelant} vous appelle` : 'Touchez pour répondre',
        data: { genre: 'APPEL_ENTRANT', callId },
        sound: SON_SYSTEME,
        categoryIdentifier: 'incoming-call',
      },
      trigger: { channelId: CANAL_APPELS },
    });
  } catch {
    /* module indisponible : l'appel reste visible à la prochaine ouverture */
  }
}

// Effet de bord voulu : importé en premier par index.js.
enregistrerReceptionEnArrierePlan();
