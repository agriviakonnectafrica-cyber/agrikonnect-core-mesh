import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Modal, Pressable, StyleSheet, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { Ionicons } from '@expo/vector-icons';

import { AppImage, Text } from '@/components/ui';
import { useI18n } from '@/i18n';
import { COLORS } from '@/theme/colors';
import { COMM } from '@/theme/comm';
import { SPACING } from '@/theme/space';
import { messagingApi } from '@/services/api/endpoints';
import { queryKeys } from '@/services/query';
import { useAuthStore } from '@/store/auth';

import { discussionOuverte, libelleDiscussionFermee } from '../moderation';

import { BarreSaisie } from './components/BarreSaisie';
import { Bulle, CarteAppel, IndicateurFrappe, SeparateurJour } from './components/ElementsFil';
import { EnTeteConversation } from './components/EnTeteConversation';
import { FeuilleBlocage } from './components/FeuilleBlocage';
import type { ElementFil } from './timeline';
import { useAppelRapide } from './useAppelRapide';
import { useConversation } from './useConversation';
import { useEnvoi } from './useEnvoi';

/**
 * Écran de discussion 1-à-1 (ergonomie de messagerie instantanée).
 *
 * En-tête fixe · fil en FlatList INVERSÉE (le plus récent en bas, chargement
 * des anciens messages en remontant) · barre de saisie fixe au-dessus du
 * clavier. Hors ligne : tout s'affiche depuis la base locale et les envois
 * restent « en attente » jusqu'au retour du réseau.
 */
export function EcranConversation({ conversationId, titreDeRepli }: { conversationId: string; titreDeRepli: string }) {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const conv = useConversation(conversationId);
  const envoi = useEnvoi(conversationId);
  const appel = useAppelRapide(conversationId);
  const [image, setImage] = useState<string | null>(null);
  const [aSignaler, setASignaler] = useState<{ id: string; apercu: string; senderId: string } | null>(null);

  /*
   * AG-02 — état de la discussion (même requête et même cache que la liste) :
   * fermée (ARCHIVED / BLOCKED) → plus de saisie, bannière explicative.
   */
  const qc = useQueryClient();
  const isAuthenticated = useAuthStore((s) => s.status === 'authenticated');
  const permissions = useAuthStore((s) => s.permissions);
  const moi = useAuthStore((s) => s.user?.id ?? null);
  const canWrite = permissions.includes('messages.write') || permissions.includes('*');
  const conversations = useQuery({
    queryKey: queryKeys.messaging.conversations,
    queryFn: () => messagingApi.conversations({ limit: 80 }).then((r) => r.data),
    enabled: isAuthenticated,
  });
  const statut = ((conversations.data as { items?: Array<{ id: string; status: string }> } | undefined)?.items ?? []).find((c) => c.id === conversationId)?.status;
  const ouverte = discussionOuverte(statut);
  const bandeauFermee = libelleDiscussionFermee(statut, fr);

  const archivage = useMutation({
    mutationFn: () => messagingApi.archive(conversationId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.messaging.conversations });
      if (router.canGoBack()) router.back();
      else router.replace('/messages' as never);
    },
    onError: () => Alert.alert(fr ? 'Archivage impossible' : 'Cannot archive', fr ? 'Vérifie ta connexion puis réessaie.' : 'Check your connection and try again.'),
  });
  const demanderArchivage = () =>
    Alert.alert(
      fr ? 'Archiver cette discussion ?' : 'Archive this conversation?',
      fr
        ? 'Elle sera fermée pour tous les participants : plus aucun message ne pourra y être envoyé, et elle ne pourra pas être rouverte.'
        : 'It will be closed for all participants: no more messages can be sent and it cannot be reopened.',
      [
        { text: fr ? 'Annuler' : 'Cancel', style: 'cancel' },
        { text: fr ? 'Archiver' : 'Archive', style: 'destructive', onPress: () => archivage.mutate() },
      ],
    );
  const signaler = useCallback((id: string, apercu: string, senderId: string) => setASignaler({ id, apercu, senderId }), []);

  const rendu = useCallback(
    ({ item }: { item: ElementFil }) => {
      switch (item.kind) {
        case 'jour':
          return <SeparateurJour libelle={item.libelle} />;
        case 'appel':
          return (
            <CarteAppel
              appel={item.appel}
              heure={item.heure}
              onRappeler={!appel.disponible || (item.appel.status === 'ENDED' && item.appel.outgoing) ? undefined : () => void appel.lancer()}
            />
          );
        default:
          return (
            <Bulle
              message={item.message}
              mien={item.mien}
              etat={item.etat}
              heure={item.heure}
              suiteDuPrecedent={item.suiteDuPrecedent}
              onRenvoyer={(id) => void envoi.renvoyer(id)}
              onImage={setImage}
              onSignaler={canWrite ? signaler : undefined}
            />
          );
      }
    },
    [appel, envoi, canWrite, signaler],
  );

  return (
    <View style={styles.racine}>
      <EnTeteConversation
        conversationId={conversationId}
        titreDeRepli={titreDeRepli}
        fiche={conv.fiche}
        presence={conv.presence}
        ecrit={conv.ecrit}
        onAppelVocal={() => void appel.lancer()}
        appelOccupe={appel.occupe}
        appelDisponible={appel.disponible}
        onArchiver={canWrite && ouverte && statut && !archivage.isPending ? demanderArchivage : undefined}
      />
      {/*
        Android edge-to-edge (Expo 58) : la fenêtre n'est plus redimensionnée à
        l'ouverture du clavier, et `KeyboardAvoidingView` de React Native ne
        faisait rien sur Android (behavior undefined) → clavier par-dessus la
        barre de saisie. react-native-keyboard-controller lit les insets réels
        du clavier et pousse la barre au-dessus, comme sur iOS.
      */}
      <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={0}>
        <FlatList
          data={conv.fil}
          inverted
          keyExtractor={(e) => e.key}
          renderItem={rendu}
          onEndReached={() => void conv.chargerPlusAnciens()}
          onEndReachedThreshold={0.4}
          initialNumToRender={20}
          maxToRenderPerBatch={20}
          windowSize={11}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          contentContainerStyle={styles.contenu}
          // Liste inversée : l'en-tête de liste s'affiche EN BAS (au-dessus de la saisie).
          ListHeaderComponent={<IndicateurFrappe visible={conv.ecrit} />}
          ListFooterComponent={
            conv.chargementAncien ? <ActivityIndicator style={styles.chargement} color={COLORS.forestGreen} /> : undefined
          }
        />
        {/*
          État vide HORS de la liste inversée : selon la version de React Native,
          ListEmptyComponent est déjà redressé ou non (un scaleY: -1 de plus le
          retournait tête en bas). Superposé à la liste, il ne subit aucune inversion.
        */}
        {conv.fil.length === 0 ? (
          <View style={styles.vide} pointerEvents="none">
            <Ionicons name="chatbubbles-outline" size={36} color={COLORS.slateGray} />
            <Text preset="bodySm" color={COLORS.slateGray} style={styles.videTexte}>
              {fr
                ? 'Aucun message. Écris, envoie une note vocale, une photo du terrain ou partage une parcelle.'
                : 'No messages yet. Write, send a voice note, a field photo or share a plot.'}
            </Text>
          </View>
        ) : null}
        {bandeauFermee ? (
          <View style={styles.fermee} accessibilityRole="text">
            <Ionicons name="lock-closed-outline" size={16} color={COLORS.slateGray} />
            <Text preset="bodySm" color={COLORS.slateGray} style={styles.flex}>{bandeauFermee}</Text>
          </View>
        ) : (
          <BarreSaisie envoi={envoi} />
        )}
      </KeyboardAvoidingView>

      <FeuilleBlocage
        messageId={aSignaler?.id ?? null}
        senderId={aSignaler?.senderId ?? null}
        moi={moi}
        apercu={aSignaler?.apercu ?? ''}
        onFermer={() => setASignaler(null)}
      />

      <Modal visible={Boolean(image)} transparent animationType="fade" onRequestClose={() => setImage(null)}>
        <Pressable style={styles.visionneuse} onPress={() => setImage(null)} accessibilityRole="button" accessibilityLabel={fr ? 'Fermer la photo' : 'Close photo'}>
          {image ? <AppImage uri={image} style={styles.pleinEcran} fit="contain" /> : null}
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  racine: { flex: 1, backgroundColor: COMM.fond },
  flex: { flex: 1 },
  contenu: { paddingVertical: SPACING.sm, flexGrow: 1 },
  chargement: { marginVertical: SPACING.md },
  // Superposé à la liste (au-dessus de la barre de saisie), jamais inversé.
  vide: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 96, alignItems: 'center', justifyContent: 'center', gap: SPACING.sm, padding: SPACING.xl },
  videTexte: { textAlign: 'center' },
  visionneuse: { flex: 1, backgroundColor: 'rgba(0,0,0,0.92)', justifyContent: 'center' },
  pleinEcran: { width: '100%', height: '80%' },
  fermee: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, padding: SPACING.md, backgroundColor: COMM.surfaceDouce, borderTopWidth: 1, borderTopColor: COMM.bordure },
});
