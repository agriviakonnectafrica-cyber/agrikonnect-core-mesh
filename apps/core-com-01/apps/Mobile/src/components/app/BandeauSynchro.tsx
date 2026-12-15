import { useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useOnlineManager } from '@/components/app/useOnlineManager';

import { Text } from '@/components/ui';
import { useI18n } from '@/i18n';
import {
  abonnerEcritures,
  forcerEcritures,
  rejouerEcritures,
  resumeFile,
  supprimerEcriture,
} from '@/services/ecrituresHorsLigne';
import type { EcritureEnAttente } from '@/services/fileEcritures';
import { resumeMessages, useMessagesEnAttente } from '@/services/messagesEnAttente';
import { offlineSyncEngine } from '@/services/OfflineSyncEngine';
import { COLORS } from '@/theme/colors';
import { COMM } from '@/theme/comm';
import { RADIUS, SPACING } from '@/theme/space';

/**
 * Bandeau d'état hors ligne : « Hors ligne », messages gardés sur le
 * téléphone (file SQLite de l'OfflineSyncEngine), écritures en attente et
 * refus du serveur, avec « Synchroniser ». Rien n'est affiché quand tout est
 * envoyé et en ligne.
 */
export function BandeauSynchro() {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const enLigne = useOnlineManager();
  const [file, setFile] = useState<EcritureEnAttente[]>([]);
  useEffect(() => abonnerEcritures(setFile), []);
  const messages = useMessagesEnAttente();
  const bilanMessages = resumeMessages(messages);
  const { enAttente: ecrituresEnAttente, refusees, conflits } = resumeFile(file);
  const enAttente = ecrituresEnAttente + bilanMessages.enAttente;

  if (enLigne && file.length === 0 && messages.length === 0) return null;

  const details = () =>
    Alert.alert(
      fr ? 'Envois en attente' : 'Pending uploads',
      file
        .map((e) => `• ${e.libelle}${e.refusDefinitif ? (fr ? ` — refusé : ${e.erreur ?? ''}` : ` — rejected: ${e.erreur ?? ''}`) : ''}`)
        .join('\n') || (fr ? 'Rien en attente.' : 'Nothing pending.'),
      [
        ...(conflits > 0
          ? [{
              text: fr ? 'Écraser (conflits)' : 'Overwrite (conflicts)',
              onPress: () => void forcerEcritures(file.filter((e) => e.conflit).map((e) => e.id)),
            }]
          : []),
        ...(refusees > 0
          ? [{
              text: conflits > 0 ? (fr ? 'Abandonner' : 'Discard') : fr ? 'Retirer les refusés' : 'Remove rejected',
              style: 'destructive' as const,
              onPress: () => file.filter((e) => e.refusDefinitif).forEach((e) => void supprimerEcriture(e.id)),
            }]
          : []),
        { text: 'OK' },
      ],
    );

  return (
    // Deux boutons FRÈRES dans le bandeau (jamais <button> dans <button> sur le Web).
    <View style={[styles.bandeau, refusees > 0 ? styles.alerte : enLigne ? styles.attente : styles.horsLigne]}>
      <Pressable onPress={details} accessibilityRole="button" style={styles.detail}>
        <Ionicons name={enLigne ? (refusees > 0 ? 'alert-circle' : 'cloud-upload-outline') : 'cloud-offline-outline'} size={16} color={COLORS.textPrimary} />
        <Text preset="caption" color={COLORS.textPrimary} style={styles.flex} numberOfLines={2}>
          {!enLigne ? (fr ? 'Hors ligne — vos messages sont gardés sur le téléphone. ' : 'Offline — your messages are kept on the phone. ') : ''}
          {enAttente > 0 ? (fr ? `${enAttente} envoi(s) en attente.` : `${enAttente} pending.`) : ''}
          {bilanMessages.echecs > 0 ? (fr ? ` ${bilanMessages.echecs} message(s) en échec.` : ` ${bilanMessages.echecs} failed message(s).`) : ''}
          {conflits > 0 ? (fr ? ` ${conflits} modification(s) en conflit — toucher pour choisir.` : ` ${conflits} conflicting edit(s) — tap to choose.`) : ''}
          {refusees - conflits > 0 ? (fr ? ` ${refusees - conflits} refusé(s) par le serveur.` : ` ${refusees - conflits} rejected.`) : ''}
        </Text>
      </Pressable>
      {enLigne && enAttente > 0 ? (
        <Pressable onPress={() => { void rejouerEcritures(); void offlineSyncEngine.triggerSync(); }} hitSlop={8} accessibilityRole="button" accessibilityLabel={fr ? 'Synchroniser' : 'Sync'}>
          <Ionicons name="refresh" size={18} color={COLORS.forestGreen} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bandeau: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm, borderRadius: RADIUS.lg, marginTop: SPACING.sm },
  // Palette naturelle : hors ligne = gris végétal, en attente = sauge très claire,
  // refus/échec = rose terre assourdi. Le sens est porté par l'icône + le texte.
  horsLigne: { backgroundColor: COMM.bordure },
  attente: { backgroundColor: COMM.surfaceDouce },
  alerte: { backgroundColor: COMM.danger },
  flex: { flex: 1 },
  detail: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
});
