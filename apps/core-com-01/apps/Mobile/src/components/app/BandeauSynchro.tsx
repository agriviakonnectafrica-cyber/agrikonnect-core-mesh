import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useOnlineManager } from '@/components/app/useOnlineManager';

import { Text } from '@/components/ui';
import { useI18n } from '@/i18n';
import { resumeMessages, useMessagesEnAttente } from '@/services/messagesEnAttente';
import { offlineSyncEngine } from '@/services/OfflineSyncEngine';
import { COLORS } from '@/theme/colors';
import { COMM } from '@/theme/comm';
import { RADIUS, SPACING } from '@/theme/space';

/**
 * Bandeau d'état hors ligne : « Hors ligne », messages gardés sur le téléphone
 * et échecs d'envoi, avec « Synchroniser ». Rien n'est affiché quand tout est
 * envoyé et en ligne.
 *
 * Source UNIQUE : la file `sync_operations` du moteur @agrikonnect/offline-core
 * (localTempId = clientOpId), lue au travers des messages locaux. L'ancienne
 * file d'écritures dormante (ecrituresHorsLigne / fileEcritures) a été
 * supprimée (décision du fondateur, 2026-12-16).
 */
export function BandeauSynchro() {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const enLigne = useOnlineManager();
  const messages = useMessagesEnAttente();
  const { enAttente, echecs } = resumeMessages(messages);

  // En ligne et rien en attente : aucun bandeau.
  if (enLigne && messages.length === 0) return null;

  // Détail au toucher : bilan simple, sans jargon technique.
  const details = () =>
    Alert.alert(
      fr ? 'Envois en attente' : 'Pending uploads',
      messages.length === 0
        ? fr ? 'Rien en attente.' : 'Nothing pending.'
        : fr
          ? `${enAttente} message(s) en attente d'envoi, ${echecs} en échec.`
          : `${enAttente} message(s) waiting to be sent, ${echecs} failed.`,
      [{ text: 'OK' }],
    );

  return (
    // Deux boutons FRÈRES dans le bandeau (jamais <button> dans <button> sur le Web).
    <View style={[styles.bandeau, echecs > 0 ? styles.alerte : enLigne ? styles.attente : styles.horsLigne]}>
      <Pressable onPress={details} accessibilityRole="button" style={styles.detail}>
        <Ionicons name={enLigne ? (echecs > 0 ? 'alert-circle' : 'cloud-upload-outline') : 'cloud-offline-outline'} size={16} color={COLORS.textPrimary} />
        <Text preset="caption" color={COLORS.textPrimary} style={styles.flex} numberOfLines={2}>
          {!enLigne ? (fr ? 'Hors ligne — vos messages sont gardés sur le téléphone. ' : 'Offline — your messages are kept on the phone. ') : ''}
          {enAttente > 0 ? (fr ? `${enAttente} envoi(s) en attente.` : `${enAttente} pending.`) : ''}
          {echecs > 0 ? (fr ? ` ${echecs} message(s) en échec.` : ` ${echecs} failed message(s).`) : ''}
        </Text>
      </Pressable>
      {enLigne && enAttente > 0 ? (
        // Relance immédiate du moteur unique (envoi puis tirage du delta serveur).
        <Pressable onPress={() => void offlineSyncEngine.triggerSync()} hitSlop={8} accessibilityRole="button" accessibilityLabel={fr ? 'Synchroniser' : 'Sync'}>
          <Ionicons name="refresh" size={18} color={COLORS.forestGreen} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bandeau: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm, borderRadius: RADIUS.lg, marginTop: SPACING.sm },
  // Palette naturelle : hors ligne = gris végétal, en attente = sauge très claire,
  // échec = rose terre assourdi. Le sens est porté par l'icône + le texte.
  horsLigne: { backgroundColor: COMM.bordure },
  attente: { backgroundColor: COMM.surfaceDouce },
  alerte: { backgroundColor: COMM.danger },
  flex: { flex: 1 },
  detail: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
});
