import { useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, View } from 'react-native';
import { BandeauSynchro } from '@/components/app/BandeauSynchro';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';

import { IconButton, Text } from '@/components/ui';
import { RAYON, TACTILE } from '@/theme/agrikonnect';
import { COLORS } from '@/theme/colors';
import { COMM } from '@/theme/comm';
import { LAYOUT, SPACING } from '@/theme/space';
import { useI18n } from '@/i18n';
import { FeuilleParametres } from '@/components/app/FeuilleParametres';
import { COULEUR_ACTIVE } from '@/components/navigation/barreBasse';
import { useAuthStore } from '@/store/auth';
import { URL_RETOUR_ESPACE } from '@/lib/config';

/**
 * En-tête des écrans de communication (Mobile) : retour optionnel, titre et
 * sous-titre, CTA contextuel, raccourci notifications. Aucun lien vers le
 * site public, le profil ou les paramètres de compte (modules V1 retirés), ni
 * vers un écran de connexion.
 *
 * Navigation : barre d'onglets basse (TabBar) ; plus de tiroir latéral. L'icône
 * ⚙ en haut à droite ouvre les Paramètres (FeuilleParametres) qui reprennent
 * les fonctions de l'ancien menu.
 */
export function AppHeader({
  title,
  subtitle,
  back = true,
  showNotifications = true,
  ctaLabel,
  onCtaPress,
}: {
  title: string;
  subtitle?: string;
  back?: boolean;
  showNotifications?: boolean;
  ctaLabel?: string;
  onCtaPress?: () => void;
}) {
  const { t } = useI18n();
  const authentifie = useAuthStore((state) => state.status === 'authenticated');
  const [parametresOuverts, setParametresOuverts] = useState(false);
  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <View style={styles.header}>
        <View style={styles.row}>
          {back ? <IconButton icon="chevron-back" onPress={() => router.back()} accessibilityLabel={t('common.back')} color={COULEUR_ACTIVE} diameter={40} bordered={false} /> : null}
          {/* « ← Espace » : retour vers l'espace métier (affiché seulement si configuré). */}
          {URL_RETOUR_ESPACE ? (
            <Pressable
              onPress={() => { void Linking.openURL(URL_RETOUR_ESPACE as string); }}
              accessibilityRole="link"
              accessibilityLabel={t('ui.retourEspace')}
              style={({ pressed }) => [styles.retourEspace, pressed ? styles.ctaPressed : null]}
            >
              <Text preset="caption" color={COULEUR_ACTIVE} style={styles.ctaText}>{t('ui.retourEspace')}</Text>
            </Pressable>
          ) : null}
          <View style={styles.flex} />
          <View style={styles.actions}>
            {showNotifications ? (
              <IconButton icon="notifications-outline" onPress={() => router.push('/notifications')} accessibilityLabel={t('ui.notifications')} color={COULEUR_ACTIVE} background={COMM.surfaceDouce} diameter={40} bordered={false} />
            ) : null}
            {authentifie ? (
              <IconButton icon="settings-outline" onPress={() => setParametresOuverts(true)} accessibilityLabel={t('ui.parametres_ef8f0')} color={COULEUR_ACTIVE} background={COMM.surfaceDouce} diameter={40} bordered={false} />
            ) : null}
          </View>
        </View>
        {/* Titre sur sa propre ligne : jamais tronqué par les boutons (☰, retour, raccourcis).
            L'action principale de l'écran (CTA) se place à droite du titre. */}
        <View style={styles.ligneTitre}>
          <View style={styles.titles}>
            <Text preset="h2" color={COULEUR_ACTIVE} numberOfLines={2}>
              {title}
            </Text>
            {subtitle ? (
              <Text preset="caption" color={COLORS.slateGray} style={styles.subtitle} numberOfLines={2}>
                {subtitle}
              </Text>
            ) : null}
          </View>
          {ctaLabel && onCtaPress ? (
            <Pressable
              onPress={onCtaPress}
              accessibilityRole="button"
              accessibilityLabel={ctaLabel}
              style={({ pressed }) => [styles.cta, pressed ? styles.ctaPressed : null]}
            >
              <Ionicons name="add" size={16} color={COMM.surAction} />
              <Text preset="caption" color={COMM.surAction} style={styles.ctaText}>
                {ctaLabel}
              </Text>
            </Pressable>
          ) : null}
        </View>
        <BandeauSynchro />
      </View>
      {authentifie ? <FeuilleParametres visible={parametresOuverts} onFermer={() => setParametresOuverts(false)} /> : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  // Même habillage que la barre du haut publique et la barre basse :
  // fond blanc, filet fin, ombre légère ; SafeArea haute (encoche / barre d'état).
  safe: {
    backgroundColor: COLORS.pureWhite,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.lightBorder,
    ...Platform.select({ android: { elevation: 8 }, default: { boxShadow: '0 2px 12px rgba(12,30,21,0.08)' } }),
  },
  header: {
    paddingHorizontal: LAYOUT.screenPadding,
    paddingBottom: SPACING.sm,
    paddingTop: SPACING.xs,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  ligneTitre: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, marginTop: SPACING.xs },
  titles: { flex: 1, gap: 2 },
  flex: { flex: 1 },
  retourEspace: { minHeight: 40, justifyContent: 'center', paddingHorizontal: SPACING.xs },
  subtitle: { lineHeight: 18 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: SPACING.xs },
  cta: {
    minHeight: TACTILE.mobile - 6,
    paddingHorizontal: SPACING.sm,
    borderRadius: RAYON.pilule,
    backgroundColor: COMM.action,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  ctaPressed: { opacity: 0.88 },
  ctaText: { fontWeight: '700' },
});
