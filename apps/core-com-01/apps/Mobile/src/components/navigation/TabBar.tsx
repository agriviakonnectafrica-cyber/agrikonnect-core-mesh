import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router, usePathname } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Text } from '@/components/ui';
import { useI18n } from '@/i18n';
import { messagingApi } from '@/services/api/endpoints';
import { queryKeys } from '@/services/query';
import { chargerStatuts } from '@/services/statutsHorsLigne';
import { useAuthStore } from '@/store/auth';
import { COMM } from '@/theme/comm';
import {
  HAUTEUR_BARRE_BASSE,
  LARGEUR_MAX_BARRE,
  ONGLETS_BARRE,
  barreEspaceMasquee,
  iconePleine,
  margeSecuriteBarre,
  ongletActif,
  texteBadge,
  type CleOnglet,
} from './barreBasse';

/**
 * Barre de navigation basse — EXACTEMENT 4 onglets : Discussions, Statuts,
 * Appels (audio), Profil (de communication). Rendue sous la pile de
 * navigation (dans le flux, jamais en position absolue) : le contenu ne passe
 * jamais dessous. Masquée sur les écrans plein écran (fil ouvert, visionneuse
 * et composition de statut).
 *
 * Pastilles : messages non lus (même requête que la liste Discussions, cache
 * partagé) et auteurs ayant des statuts non vus.
 */
export function TabBar() {
  const chemin = usePathname();
  const insets = useSafeAreaInsets();
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const authentifie = useAuthStore((s) => s.status === 'authenticated');
  const masquee = barreEspaceMasquee(chemin);

  const conversations = useQuery({
    queryKey: queryKeys.messaging.conversations,
    queryFn: () => messagingApi.conversations({ limit: 80 }).then((r) => r.data),
    enabled: authentifie,
    refetchInterval: 15_000,
  });
  const statuts = useQuery({
    queryKey: queryKeys.statuses,
    queryFn: chargerStatuts,
    enabled: authentifie,
    refetchInterval: 60_000,
  });

  if (masquee) return null;

  const donnees = conversations.data as { totalUnread?: number; items?: Array<{ unread?: number }> } | undefined;
  const nonLus = donnees?.totalUnread ?? (donnees?.items ?? []).reduce((n, c) => n + (c.unread ?? 0), 0);
  const badges: Partial<Record<CleOnglet, number>> = {
    discussions: nonLus,
    statuts: statuts.data?.recent.length ?? 0,
  };
  const actif = ongletActif(chemin);

  return (
    <View style={[styles.barre, { paddingBottom: margeSecuriteBarre(insets.bottom) }]} accessibilityRole="tablist">
      {/* Capsule flottante bordée (dans le flux : le contenu ne passe jamais dessous). */}
      <View style={styles.capsule}>
        {ONGLETS_BARRE.map((onglet) => {
          const selectionne = actif === onglet.cle;
          const badge = texteBadge(badges[onglet.cle]);
          const libelle = fr ? onglet.libelle.fr : onglet.libelle.en;
          const icone = (selectionne ? iconePleine(onglet.icone) : onglet.icone) as keyof typeof Ionicons.glyphMap;
          // Statuts : simple point (nouveautés) ; Discussions : compteur de non-lus.
          const point = onglet.cle === 'statuts' && Boolean(badge);
          return (
            <Pressable
              key={onglet.cle}
              onPress={() => {
                if (!selectionne || chemin !== onglet.route) router.replace(onglet.route as never);
              }}
              accessibilityRole="tab"
              accessibilityState={{ selected: selectionne }}
              accessibilityLabel={badge ? `${libelle}, ${badge}` : libelle}
              style={({ pressed }) => [styles.onglet, selectionne && styles.ongletActif, pressed && !selectionne && styles.ongletAppuye]}
            >
              <View style={styles.zoneIcone}>
                <Ionicons name={icone} size={25} color={selectionne ? COMM.accent : COMM.texteSecondaire} />
                {badge && !point ? (
                  <View style={styles.compteur}>
                    <Text preset="caption" color={COMM.surAction} style={styles.texteBadge}>{badge}</Text>
                  </View>
                ) : null}
                {point ? <View style={styles.point} /> : null}
              </View>
              <Text
                preset="caption"
                color={selectionne ? COMM.texte : COMM.texteSecondaire}
                style={[styles.libelle, selectionne && styles.libelleActif]}
                numberOfLines={1}
              >
                {libelle}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Fond identique à celui des écrans : la capsule semble flotter au-dessus.
  barre: { backgroundColor: COMM.fond, paddingTop: 6, paddingHorizontal: 12 },
  capsule: {
    flexDirection: 'row',
    alignItems: 'center',
    height: HAUTEUR_BARRE_BASSE,
    width: '100%',
    maxWidth: LARGEUR_MAX_BARRE,
    alignSelf: 'center',
    paddingHorizontal: 5,
    borderRadius: HAUTEUR_BARRE_BASSE / 2,
    backgroundColor: COMM.surface,
    borderWidth: 1,
    borderColor: COMM.bordure,
    ...Platform.select({
      android: { elevation: 6 },
      default: { boxShadow: '0 6px 20px rgba(59, 88, 57, 0.14), 0 1px 3px rgba(59, 88, 57, 0.08)' },
    }),
  },
  // Onglet actif : pilule qui englobe icône ET libellé.
  onglet: {
    flex: 1,
    height: HAUTEUR_BARRE_BASSE - 10,
    borderRadius: (HAUTEUR_BARRE_BASSE - 10) / 2,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  ongletActif: { backgroundColor: COMM.surfaceDouce, borderColor: '#CFE0CE' },
  ongletAppuye: { backgroundColor: COMM.fond },
  zoneIcone: { width: 30, height: 27, alignItems: 'center', justifyContent: 'center' },
  libelle: { fontSize: 12, lineHeight: 15 },
  libelleActif: { fontWeight: '700' },
  compteur: {
    position: 'absolute', top: -6, left: 17, minWidth: 21, height: 21, borderRadius: 11, paddingHorizontal: 5,
    backgroundColor: COMM.action, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: COMM.surface,
  },
  point: { position: 'absolute', top: 0, right: 0, width: 10, height: 10, borderRadius: 5, backgroundColor: COMM.action, borderWidth: 2, borderColor: COMM.surface },
  texteBadge: { fontSize: 11, lineHeight: 13, fontWeight: '700' },
});
