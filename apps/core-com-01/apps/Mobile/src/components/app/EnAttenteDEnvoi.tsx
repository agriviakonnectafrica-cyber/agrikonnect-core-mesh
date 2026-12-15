import { Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { Text } from '@/components/ui';
import { useI18n } from '@/i18n';
import { renvoyerMessage, useMessagesEnAttente } from '@/services/messagesEnAttente';
import { COLORS } from '@/theme/colors';
import { COMM } from '@/theme/comm';
import { RADIUS, SPACING } from '@/theme/space';

const APERCU: Record<string, { fr: string; en: string }> = {
  AUDIO: { fr: 'Note vocale', en: 'Voice note' },
  IMAGE: { fr: 'Photo', en: 'Photo' },
  DOCUMENT: { fr: 'Document', en: 'Document' },
};

/**
 * « En attente d'envoi » : messages écrits hors ligne, encore sur le téléphone.
 * Ils partent seuls au retour du réseau (file FIFO, `localTempId` idempotent) ;
 * un message en échec peut être renvoyé. Rien n'est affiché si la file est vide.
 */
export function EnAttenteDEnvoi({ roomId, max = 5 }: { roomId?: string; max?: number }) {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const messages = useMessagesEnAttente(roomId);
  if (messages.length === 0) return null;
  return (
    <View style={styles.bloc} accessibilityRole="summary" testID="en-attente-d-envoi">
      <Text preset="caption" color={COLORS.slateGray} style={styles.titre}>
        {(fr ? `En attente d’envoi (${messages.length})` : `Waiting to send (${messages.length})`).toUpperCase()}
      </Text>
      {messages.slice(0, max).map((m) => {
        const echec = m.sync_status === 'FAILED';
        const apercu = m.content?.trim() || (fr ? APERCU[m.type]?.fr : APERCU[m.type]?.en) || '…';
        return (
          <View key={m.local_temp_id} style={styles.ligne}>
            <Ionicons
              name={echec ? 'alert-circle' : m.sync_status === 'UPLOADING' ? 'cloud-upload-outline' : 'time-outline'}
              size={16}
              color={echec ? COLORS.error : COLORS.forestGreen}
            />
            <View style={styles.flex}>
              <Text preset="bodySm" color={COLORS.textPrimary} numberOfLines={1}>{apercu}</Text>
              <Text preset="caption" color={COLORS.slateGray} numberOfLines={2}>
                {echec
                  ? `${fr ? 'Échec' : 'Failed'}${m.error_message ? ` : ${m.error_message}` : ''}`
                  : fr ? 'Gardé sur le téléphone — envoi au retour du réseau' : 'Kept on the phone — sent when back online'}
              </Text>
            </View>
            {echec ? (
              <Pressable
                onPress={() => void renvoyerMessage(m.local_temp_id)}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={fr ? 'Renvoyer' : 'Resend'}
              >
                <Ionicons name="refresh" size={18} color={COLORS.forestGreen} />
              </Pressable>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bloc: { gap: SPACING.xs, padding: SPACING.md, borderRadius: RADIUS.lg, backgroundColor: COMM.surfaceDouce, borderWidth: 1, borderColor: COMM.bordure },
  titre: { letterSpacing: 0.6 },
  ligne: { flexDirection: 'row', gap: SPACING.sm, alignItems: 'center' },
  flex: { flex: 1 },
});
