import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { Button, ErrorState, LoadingState, Text } from '@/components/ui';
import { useI18n } from '@/i18n';
import { blocksApi } from '@/services/api/endpoints';
import { COLORS } from '@/theme/colors';
import { COMM } from '@/theme/comm';
import { RADIUS, SPACING } from '@/theme/space';

import { nomBloque } from './moderation';

/**
 * P-02 (DN-4.2, DN-9) — liste personnelle des utilisateurs bloqués et
 * déblocage. Prénom et nom au maximum, sinon un libellé neutre ; aucune autre
 * donnée. Liste sans en-tête d'organisation (ARB-01). Parité Web : panneau
 * « Utilisateurs bloqués » de pages/app/Messages.tsx.
 */
export function FeuilleBloques({ visible, onFermer }: { visible: boolean; onFermer: () => void }) {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const qc = useQueryClient();

  const liste = useQuery({
    queryKey: ['messaging', 'blocks'],
    queryFn: () => blocksApi.list({ limit: 100 }).then((r) => r.data),
    enabled: visible,
  });

  const deblocage = useMutation({
    mutationFn: (userId: string) => blocksApi.unblock(userId),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['messaging'] }),
  });

  const items = liste.data?.items ?? [];

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onFermer}>
      <View style={styles.fond}>
        <View style={styles.feuille}>
          <View style={styles.entete}>
            <Text preset="h3" color={COLORS.forestGreen}>{fr ? 'Utilisateurs bloqués' : 'Blocked users'}</Text>
            <Pressable onPress={onFermer} accessibilityRole="button" accessibilityLabel={fr ? 'Fermer' : 'Close'} hitSlop={10}>
              <Ionicons name="close" size={24} color={COLORS.slateGray} />
            </Pressable>
          </View>
          {liste.isLoading ? <LoadingState count={2} height={44} /> : null}
          {liste.isError ? <ErrorState error={liste.error} onRetry={() => void liste.refetch()} /> : null}
          {liste.data && items.length === 0 ? (
            <Text preset="bodySm" color={COLORS.slateGray}>{fr ? 'Vous n’avez bloqué aucun utilisateur.' : 'You have not blocked any user.'}</Text>
          ) : null}
          <ScrollView style={styles.liste}>
            {items.map((b) => (
              <View key={b.userId} style={styles.ligne}>
                <Text preset="bodySm" color={COLORS.textPrimary} style={styles.nom}>{nomBloque(b, fr ? 'Utilisateur' : 'User')}</Text>
                <Button
                  label={fr ? 'Débloquer' : 'Unblock'}
                  variant="outline"
                  size="sm"
                  onPress={() => deblocage.mutate(b.userId)}
                  loading={deblocage.isPending && deblocage.variables === b.userId}
                />
              </View>
            ))}
          </ScrollView>
          {deblocage.isError ? <ErrorState error={deblocage.error} /> : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fond: { flex: 1, backgroundColor: COMM.voile, justifyContent: 'flex-end' },
  feuille: { backgroundColor: COLORS.pureWhite, borderTopLeftRadius: RADIUS.lg, borderTopRightRadius: RADIUS.lg, padding: SPACING.lg, gap: SPACING.sm, maxHeight: '80%' },
  entete: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  liste: { maxHeight: 360 },
  ligne: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, paddingVertical: SPACING.xs },
  nom: { flex: 1 },
});
