import { Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';

import { AppHeader } from '@/components/app/AppHeader';
import { Button, Card, EmptyState, ErrorState, LoadingState, Screen, Section, Text } from '@/components/ui';
import { AvatarContact, heureListe } from '@/features/messaging/ui/ListeUi';
import { avecStatutsEnAttente, tempsRestant, type GroupeAuteur, type Statut } from '@/features/status/logiqueStatuts';
import { useI18n } from '@/i18n';
import { queryKeys } from '@/services/query';
import { abandonnerStatut, chargerStatuts, renvoyerStatut, useStatutsEnAttente } from '@/services/statutsHorsLigne';
import { useAuthStore } from '@/store/auth';
import { COLORS } from '@/theme/colors';
import { RADIUS, SPACING } from '@/theme/space';

/**
 * Onglet STATUTS — statuts éphémères 24 h.
 * Sections : « Mon statut », « Mises à jour récentes » (non vus), « Vues ».
 * Hors ligne : dernier état connu (SQLite) sans aucun statut expiré, et
 * statuts publiés sans réseau marqués « en attente d'envoi ».
 */
export default function StatutsScreen() {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const authentifie = useAuthStore((s) => s.status === 'authenticated');
  const enAttente = useStatutsEnAttente();
  const requete = useQuery({ queryKey: queryKeys.statuses, queryFn: chargerStatuts, enabled: authentifie, refetchInterval: 60_000 });

  const liste = requete.data ? avecStatutsEnAttente(requete.data, enAttente.items) : null;
  const miens = liste?.mine.statuses ?? enAttente.items;
  const echecs = enAttente.bruts.filter((b) => b.status === 'FAILED');

  return (
    <Screen background={COLORS.naturalWhite}>
      <AppHeader title={fr ? 'Statuts' : 'Status'} back={false} subtitle={fr ? 'Visibles 24 h par vos contacts' : 'Visible to your contacts for 24 h'} />
      <Section bare contentStyle={styles.section}>
        {requete.data?.horsLigne ? (
          <View style={styles.bandeau} accessibilityRole="alert">
            <Ionicons name="cloud-offline-outline" size={16} color={COLORS.slateGray} />
            <Text preset="caption" color={COLORS.slateGray}>{fr ? 'Hors ligne : derniers statuts connus (expirés retirés).' : 'Offline: last known statuses (expired removed).'}</Text>
          </View>
        ) : null}

        <Text preset="overline" color={COLORS.slateGray}>{fr ? 'Mon statut' : 'My status'}</Text>
        {/* Deux boutons FRÈRES (jamais imbriqués : <button> dans <button> est invalide sur le Web). */}
        <Card tone="white" padded={false} style={styles.ligneMoi}>
          <Pressable
            onPress={() => (miens.length ? router.push('/status/view?mine=1' as never) : router.push('/status/new' as never))}
            accessibilityRole="button"
            accessibilityLabel={miens.length ? (fr ? 'Voir mes statuts' : 'View my status') : fr ? 'Ajouter un statut' : 'Add status'}
            style={({ pressed }) => [styles.ligne, styles.ligneMoiPrincipal, pressed && styles.appuye]}
          >
            <Anneau statuts={miens} mien>
              <AvatarContact nom={liste?.mine.author.displayName ?? 'Moi'} cle="moi" uri={liste?.mine.author.avatarUrl} taille={52} />
            </Anneau>
            <View style={styles.corps}>
              <Text preset="bodyMedium" color={COLORS.textPrimary}>{fr ? 'Mon statut' : 'My status'}</Text>
              <Text preset="caption" color={COLORS.slateGray} numberOfLines={1}>
                {miens.length
                  ? `${miens.length} ${fr ? 'statut(s)' : 'status(es)'} · ${fr ? 'expire dans' : 'expires in'} ${tempsRestant(miens[0])}`
                  : fr ? 'Appuie pour partager une mise à jour' : 'Tap to share an update'}
              </Text>
            </View>
          </Pressable>
          <Pressable onPress={() => router.push('/status/new' as never)} accessibilityRole="button" accessibilityLabel={fr ? 'Nouveau statut' : 'New status'} style={[styles.plus, styles.plusMoi]}>
            <Ionicons name="add" size={22} color={COLORS.pureWhite} />
          </Pressable>
        </Card>
        {enAttente.items.length ? (
          <Text preset="caption" color={COLORS.warning}>
            {fr ? `${enAttente.items.length} statut(s) en attente d’envoi — partiront au retour du réseau.` : `${enAttente.items.length} status(es) waiting to be sent.`}
          </Text>
        ) : null}
        {echecs.map((b) => (
          <Card key={b.local_temp_id} tone="pale" style={styles.echec}>
            <Text preset="caption" color={COLORS.error}>{fr ? 'Statut refusé par le serveur : ' : 'Status rejected: '}{b.error_message ?? ''}</Text>
            <View style={styles.actions}>
              <Button label={fr ? 'Réessayer' : 'Retry'} size="sm" variant="outline" onPress={() => void renvoyerStatut(b.local_temp_id)} />
              <Button label={fr ? 'Abandonner' : 'Discard'} size="sm" variant="ghost" onPress={() => void abandonnerStatut(b.local_temp_id)} />
            </View>
          </Card>
        ))}

        {requete.isLoading ? (
          <LoadingState count={3} height={72} />
        ) : requete.isError ? (
          <ErrorState error={requete.error} onRetry={() => void requete.refetch()} />
        ) : liste && liste.recent.length + liste.viewed.length === 0 ? (
          <EmptyState
            icon="aperture-outline"
            title={fr ? 'Aucune mise à jour' : 'No updates'}
            description={fr ? 'Les statuts de vos contacts de conversation apparaîtront ici pendant 24 h.' : 'Your contacts’ statuses will show here for 24 h.'}
          />
        ) : liste ? (
          <>
            <ListeGroupes titre={fr ? 'Mises à jour récentes' : 'Recent updates'} groupes={liste.recent} locale={locale} />
            <ListeGroupes titre={fr ? 'Vues' : 'Viewed'} groupes={liste.viewed} locale={locale} />
          </>
        ) : null}
      </Section>
    </Screen>
  );
}

function ListeGroupes({ titre, groupes, locale }: { titre: string; groupes: GroupeAuteur[]; locale: string }) {
  if (!groupes.length) return null;
  return (
    <View style={styles.bloc}>
      <Text preset="overline" color={COLORS.slateGray}>{titre}</Text>
      <Card tone="white" padded={false}>
        {groupes.map((g, i) => (
          <Pressable
            key={g.author.userId}
            onPress={() => router.push(`/status/view?userId=${encodeURIComponent(g.author.userId)}` as never)}
            accessibilityRole="button"
            accessibilityLabel={`${g.author.displayName}, ${g.statuses.length} statut(s)`}
            style={({ pressed }) => [styles.ligne, i > 0 && styles.separateur, pressed && styles.appuye]}
          >
            <Anneau statuts={g.statuses}>
              <AvatarContact nom={g.author.displayName} cle={g.author.userId} uri={g.author.avatarUrl} taille={52} />
            </Anneau>
            <View style={styles.corps}>
              <Text preset="bodyMedium" color={COLORS.textPrimary} numberOfLines={1}>{g.author.displayName}</Text>
              <Text preset="caption" color={COLORS.slateGray} numberOfLines={1}>
                {heureListe(g.lastAt, locale)}{g.author.mood ? ` · ${g.author.mood}` : ''}
              </Text>
            </View>
          </Pressable>
        ))}
      </Card>
    </View>
  );
}

/** Anneau segmenté : un arc par statut, vert si non vu, gris si vu. */
function Anneau({ statuts, children, mien = false }: { statuts: Statut[]; children: React.ReactNode; mien?: boolean }) {
  const nonVu = statuts.some((s) => !s.viewed);
  const couleur = statuts.length === 0 ? 'transparent' : mien || !nonVu ? COLORS.lightBorder : COLORS.livingGreen;
  return (
    <View style={[styles.anneau, { borderColor: couleur, borderStyle: statuts.length > 1 ? 'dashed' : 'solid' }]}>{children}</View>
  );
}

const styles = StyleSheet.create({
  section: { paddingTop: SPACING.sm, paddingBottom: SPACING.xl, gap: SPACING.md },
  bloc: { gap: SPACING.sm },
  ligne: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md, paddingHorizontal: SPACING.lg, paddingVertical: SPACING.md },
  separateur: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: COLORS.lightBorder },
  appuye: { backgroundColor: '#E5EFE5' },
  ligneMoi: { flexDirection: 'row', alignItems: 'center' },
  ligneMoiPrincipal: { flex: 1, paddingRight: 0 },
  plusMoi: { marginRight: SPACING.lg },
  corps: { flex: 1, gap: 2 },
  plus: { width: 40, height: 40, borderRadius: 20, backgroundColor: COLORS.forestGreen, alignItems: 'center', justifyContent: 'center' },
  anneau: { padding: 2, borderRadius: 32, borderWidth: 2.5 },
  bandeau: { flexDirection: 'row', alignItems: 'center', gap: 6, padding: SPACING.sm, borderRadius: RADIUS.md, backgroundColor: '#DCE4DC' },
  echec: { gap: SPACING.xs },
  actions: { flexDirection: 'row', gap: SPACING.sm },
});
