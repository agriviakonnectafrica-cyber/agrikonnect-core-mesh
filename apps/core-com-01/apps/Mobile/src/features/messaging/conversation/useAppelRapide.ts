import { useCallback, useState } from 'react';
import { Alert } from 'react-native';

import { callsApi } from '@/features/calls/callsApi';
import { appelsNatifsPossibles } from '@/features/calls/native';
import { estExpoGo } from '@/lib/nativeEnv';
import { useCalls } from '@/features/calls/useCalls';
import { useI18n } from '@/i18n';

/**
 * Appel vocal en un geste depuis l'en-tête ou une carte « Appel manqué ».
 * Conversation 1-à-1 avec une seule personne joignable : appel direct.
 * Plusieurs personnes : choix rapide. Le serveur revérifie tout.
 */
export function useAppelRapide(conversationId: string) {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const disponible = useCalls((s) => s.disponible);
  const phase = useCalls((s) => s.phase);
  const appeler = useCalls((s) => s.appeler);
  const config = useCalls((s) => s.config);
  const [prepare, setPrepare] = useState(false);
  const occupe = prepare || !['idle', 'ended', 'error'].includes(phase);

  const lancer = useCallback(async () => {
    if (!disponible) {
      // Cause précise : le bouton reste visible, il doit dire pourquoi l'appel ne part pas.
      const raison = estExpoGo()
        ? fr
          ? 'Expo Go ne contient pas le module d’appel audio (WebRTC / LiveKit). Installez l’APK de l’application pour appeler.'
          : 'Expo Go does not include the audio call module (WebRTC / LiveKit). Install the app APK to make calls.'
        : !appelsNatifsPossibles()
          ? fr
            ? 'Ce build ne contient pas le module d’appel audio (EXPO_PUBLIC_NATIVE_CALLS ou modules natifs absents).'
            : 'This build does not include the audio call module (EXPO_PUBLIC_NATIVE_CALLS or native modules missing).'
          : config && !config.enabled
            ? (fr ? 'Appels désactivés par le serveur' : 'Calls disabled by the server') + (config.reasons.length ? ` : ${config.reasons.join(', ')}.` : '.')
            : fr
              ? 'Serveur d’appels injoignable pour le moment. Vérifiez la connexion ; une nouvelle tentative est automatique.'
              : 'Call server unreachable for now. Check your connection; it retries automatically.';
      Alert.alert(fr ? 'Appel audio indisponible' : 'Audio call unavailable', raison);
      return;
    }
    if (occupe) return;
    setPrepare(true);
    try {
      const { data } = await callsApi.eligible(conversationId);
      if (!data.callable || data.people.length === 0) {
        Alert.alert(fr ? 'Appel impossible' : 'Cannot call', fr ? 'Aucune personne joignable dans cette conversation.' : 'Nobody can be reached in this conversation.');
        return;
      }
      if (data.people.length === 1) {
        await appeler(conversationId, [data.people[0].userId]);
        return;
      }
      Alert.alert(
        fr ? 'Appeler' : 'Call',
        undefined,
        [
          ...data.people.slice(0, 4).map((p) => ({
            text: `${p.name ?? '—'} · ${p.organizationName}`,
            onPress: () => void appeler(conversationId, [p.userId]),
          })),
          { text: fr ? 'Annuler' : 'Cancel', style: 'cancel' as const },
        ],
      );
    } catch {
      Alert.alert(fr ? 'Appel impossible' : 'Cannot call', fr ? 'Vérifie ta connexion et réessaie.' : 'Check your connection and try again.');
    } finally {
      setPrepare(false);
    }
  }, [appeler, config, conversationId, disponible, fr, occupe]);

  return { lancer, disponible, occupe };
}
