import { Alert, Modal, Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { Button, Text } from '@/components/ui';
import { useI18n } from '@/i18n';
import { blocksApi } from '@/services/api/endpoints';
import { COLORS } from '@/theme/colors';
import { COMM } from '@/theme/comm';
import { RADIUS, SPACING } from '@/theme/space';

import { peutBloquer } from '../../moderation';

/**
 * P-02 — actions sur un message REÇU (appui long sur la bulle) : blocage
 * individuel de l'expéditeur, confirmé (`POST /messaging/blocks`).
 *
 * Le signalement de message a été retiré : sa route relevait du module de
 * modération V1 et n'est pas montée par ce serveur (l'appel finissait en
 * 404). Parité Web : pages/app/Messages.tsx.
 */
export function FeuilleBlocage({
  messageId,
  senderId,
  moi,
  apercu,
  onFermer,
}: {
  messageId: string | null;
  senderId?: string | null;
  moi?: string | null;
  apercu: string;
  onFermer: () => void;
}) {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const qc = useQueryClient();
  const bloquable = peutBloquer(senderId, moi);

  // P-02 (DN-4.1) — blocage individuel de l'expéditeur, après confirmation.
  const blocage = useMutation({
    mutationFn: () => blocksApi.block(senderId as string),
    onSuccess: () => {
      onFermer();
      void qc.invalidateQueries({ queryKey: ['messaging'] });
      Alert.alert(fr ? 'Utilisateur bloqué.' : 'User blocked.');
    },
    onError: () => Alert.alert(fr ? 'Blocage impossible' : 'Blocking failed', fr ? 'Vérifie ta connexion puis réessaie.' : 'Check your connection and try again.'),
  });
  const confirmerBlocage = () =>
    Alert.alert(
      fr ? 'Bloquer l’expéditeur' : 'Block sender',
      fr
        ? 'Bloquer cet utilisateur ? Vous ne verrez plus ses messages. Vous pourrez le débloquer à tout moment depuis la liste des utilisateurs bloqués.'
        : 'Block this user? You will no longer see their messages. You can unblock them at any time from the blocked users list.',
      [
        { text: fr ? 'Annuler' : 'Cancel', style: 'cancel' },
        { text: fr ? 'Confirmer le blocage' : 'Confirm blocking', style: 'destructive', onPress: () => blocage.mutate() },
      ],
    );

  return (
    <Modal visible={Boolean(messageId)} transparent animationType="slide" onRequestClose={onFermer}>
      <View style={styles.fond}>
        <View style={styles.feuille}>
          <View style={styles.entete}>
            <Text preset="h3" color={COLORS.forestGreen}>{fr ? 'Ce message' : 'This message'}</Text>
            <Pressable onPress={onFermer} accessibilityRole="button" accessibilityLabel={fr ? 'Annuler' : 'Cancel'} hitSlop={10}>
              <Ionicons name="close" size={24} color={COLORS.slateGray} />
            </Pressable>
          </View>
          <Text preset="caption" color={COLORS.slateGray} numberOfLines={2}>« {apercu.slice(0, 120)} »</Text>
          {bloquable ? (
            <Button
              label={fr ? 'Bloquer l’expéditeur' : 'Block sender'}
              variant="outline"
              onPress={confirmerBlocage}
              disabled={blocage.isPending}
              loading={blocage.isPending}
            />
          ) : (
            <Text preset="bodySm" color={COLORS.slateGray}>{fr ? 'Aucune action disponible.' : 'No action available.'}</Text>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fond: { flex: 1, backgroundColor: COMM.voile, justifyContent: 'flex-end' },
  feuille: { backgroundColor: COLORS.pureWhite, borderTopLeftRadius: RADIUS.lg, borderTopRightRadius: RADIUS.lg, padding: SPACING.lg, gap: SPACING.sm },
  entete: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
});
