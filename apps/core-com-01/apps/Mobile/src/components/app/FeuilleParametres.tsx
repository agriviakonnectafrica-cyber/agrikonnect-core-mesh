import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router, usePathname } from 'expo-router';
import Animated, { SlideInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/ui';
import { useI18n } from '@/i18n';
import { liensVisibles } from '@/lib/space-nav';
import { useAuthStore } from '@/store/auth';
import { COMM } from '@/theme/comm';
import { RADIUS, SPACING } from '@/theme/space';

/**
 * Paramètres de communication (Mobile) — remplace l'ancien tiroir latéral.
 * Ouverte par l'icône ⚙ de l'en-tête, elle propose les mêmes fonctions
 * (lib/space-nav.ts, filtrées par permissions) dans une feuille basse :
 * Discussions, Appels audio, Profil, Notifications, Préférences.
 * Fermeture : ✕, toucher le fond, ou bouton retour Android.
 */
export function FeuilleParametres({ visible, onFermer }: { visible: boolean; onFermer: () => void }) {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const insets = useSafeAreaInsets();
  const chemin = usePathname();
  const permissions = useAuthStore((s) => s.permissions);
  const liens = liensVisibles(permissions);
  const aller = (route: string) => {
    onFermer();
    if (chemin !== route) router.push(route as never);
  };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onFermer} statusBarTranslucent>
      <View style={styles.voile}>
        <Pressable style={styles.flex} onPress={onFermer} accessibilityRole="button" accessibilityLabel={fr ? 'Fermer les paramètres' : 'Close settings'} />
        <Animated.View
          entering={SlideInDown.duration(240)}
          style={[styles.feuille, { paddingBottom: insets.bottom + SPACING.md }]}
          accessibilityViewIsModal
          accessibilityLabel={fr ? 'Paramètres' : 'Settings'}
        >
          <View style={styles.poignee} />
          <View style={styles.entete}>
            <View style={styles.enteteIcone}>
              <Ionicons name="settings" size={18} color={COMM.accent} />
            </View>
            <Text preset="h3" color={COMM.texte} style={styles.flex}>{fr ? 'Paramètres' : 'Settings'}</Text>
            <Pressable onPress={onFermer} accessibilityRole="button" accessibilityLabel={fr ? 'Fermer' : 'Close'} hitSlop={8} style={styles.fermer}>
              <Ionicons name="close" size={20} color={COMM.texteSecondaire} />
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.liste} showsVerticalScrollIndicator={false}>
            {liens.map((item, index) => {
              const actif = chemin === item.route;
              return (
                <Pressable
                  key={item.route}
                  onPress={() => aller(item.route)}
                  accessibilityRole="link"
                  accessibilityState={{ selected: actif }}
                  style={({ pressed }) => [styles.ligne, index > 0 && styles.separateur, (actif || pressed) && styles.ligneActive]}
                >
                  <View style={styles.pastilleIcone}>
                    <Ionicons name={item.icone as keyof typeof Ionicons.glyphMap} size={19} color={COMM.accent} />
                  </View>
                  <Text preset="bodyMedium" color={COMM.texte} style={styles.flex} numberOfLines={1}>{fr ? item.libelle.fr : item.libelle.en}</Text>
                  <Ionicons name="chevron-forward" size={16} color={COMM.texteSecondaire} />
                </Pressable>
              );
            })}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  voile: { flex: 1, backgroundColor: COMM.voile, justifyContent: 'flex-end' },
  feuille: {
    backgroundColor: COMM.fond,
    borderTopLeftRadius: RADIUS.xl + 8,
    borderTopRightRadius: RADIUS.xl + 8,
    paddingHorizontal: SPACING.lg,
    paddingTop: SPACING.sm,
    maxHeight: '80%',
  },
  poignee: { alignSelf: 'center', width: 40, height: 4, borderRadius: 2, backgroundColor: COMM.bordure, marginBottom: SPACING.md },
  entete: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, paddingBottom: SPACING.md },
  enteteIcone: { width: 34, height: 34, borderRadius: 17, backgroundColor: COMM.surfaceDouce, alignItems: 'center', justifyContent: 'center' },
  fermer: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: COMM.surface, borderWidth: 1, borderColor: COMM.bordure },
  liste: { backgroundColor: COMM.surface, borderRadius: RADIUS.xl, borderWidth: 1, borderColor: COMM.bordure, overflow: 'hidden' },
  ligne: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md, paddingVertical: SPACING.md, paddingHorizontal: SPACING.md, minHeight: 56 },
  separateur: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COMM.separateur },
  ligneActive: { backgroundColor: COMM.selection },
  pastilleIcone: { width: 36, height: 36, borderRadius: 18, backgroundColor: COMM.surfaceDouce, alignItems: 'center', justifyContent: 'center' },
});
