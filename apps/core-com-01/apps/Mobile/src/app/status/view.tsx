import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAudioPlayer } from 'expo-audio';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppImage, Text } from '@/components/ui';
import { AvatarContact, heureListe } from '@/features/messaging/ui/ListeUi';
import {
  avecStatutsEnAttente,
  dureeAffichage,
  estExpire,
  indexDepart,
  marquerVuLocalement,
  progression,
  type ListeStatuts,
  type Statut,
} from '@/features/status/logiqueStatuts';
import { FAMILLE_POLICE } from '@/features/status/polices';
import { useI18n } from '@/i18n';
import { statusApi } from '@/services/api/endpoints';
import { queryKeys } from '@/services/query';
import { chargerStatuts, useStatutsEnAttente } from '@/services/statutsHorsLigne';
import { COLORS } from '@/theme/colors';
import { RADIUS, SPACING } from '@/theme/space';

const PAS_MS = 100;

/**
 * Visionneuse PLEIN ÉCRAN des statuts d'un auteur (`?userId=`) ou des miens
 * (`?mine=1`) : barre de progression temporelle segmentée, appui à droite /
 * gauche pour suivant / précédent, appui long pour pause. Chaque statut d'un
 * contact affiché est marqué vu (`POST /statuses/:id/view`). Pour mes statuts :
 * nombre et liste des spectateurs, suppression. Un statut qui expire pendant
 * l'affichage est sauté.
 */
export default function VisionneuseStatuts() {
  const { userId, mine } = useLocalSearchParams<{ userId?: string; mine?: string }>();
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const qc = useQueryClient();
  const enAttente = useStatutsEnAttente();
  const requete = useQuery({ queryKey: queryKeys.statuses, queryFn: chargerStatuts });
  const miens = mine === '1';

  const { statuts, auteur } = useMemo(() => {
    const liste = requete.data ? avecStatutsEnAttente(requete.data, enAttente.items) : null;
    if (!liste) return { statuts: [] as Statut[], auteur: null };
    if (miens) return { statuts: liste.mine.statuses, auteur: liste.mine.author };
    const groupe = [...liste.recent, ...liste.viewed].find((g) => g.author.userId === userId);
    return { statuts: groupe?.statuses ?? [], auteur: groupe?.author ?? null };
  }, [requete.data, enAttente.items, miens, userId]);

  const [index, setIndex] = useState<number | null>(null);
  const [ecoule, setEcoule] = useState(0);
  const [pause, setPause] = useState(false);
  const [spectateurs, setSpectateurs] = useState(false);
  const vus = useRef(new Set<string>());

  useEffect(() => {
    if (index === null && statuts.length) setIndex(miens ? 0 : indexDepart(statuts));
  }, [index, statuts, miens]);

  const courant = index !== null ? statuts[index] : undefined;
  const duree = courant ? dureeAffichage(courant) : 1;
  const player = useAudioPlayer(courant?.kind === 'AUDIO' ? { uri: courant.localUri ?? courant.mediaUrl ?? '' } : null);

  const suivant = () => {
    setEcoule(0);
    if (index === null || index + 1 >= statuts.length) router.back();
    else setIndex(index + 1);
  };
  const precedent = () => {
    setEcoule(0);
    if (index !== null && index > 0) setIndex(index - 1);
  };

  // Minuterie de progression (pause : appui long, liste des spectateurs).
  useEffect(() => {
    if (!courant || pause || spectateurs) return undefined;
    const t = setInterval(() => setEcoule((e) => e + PAS_MS), PAS_MS);
    return () => clearInterval(t);
  }, [courant, pause, spectateurs]);
  useEffect(() => {
    if (courant && ecoule >= duree) suivant();
    if (courant && estExpire(courant)) suivant();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ecoule, duree, courant]);

  // Note vocale : lecture synchronisée avec la progression.
  useEffect(() => {
    if (courant?.kind !== 'AUDIO') return;
    if (pause || spectateurs) player.pause();
    else player.play();
  }, [courant, pause, spectateurs, player]);

  // Vue enregistrée une fois par statut d'un CONTACT (jamais les miens ni ceux en attente).
  useEffect(() => {
    if (!courant || miens || courant.pending || vus.current.has(courant.id)) return;
    vus.current.add(courant.id);
    qc.setQueryData<ListeStatuts>(queryKeys.statuses, (d) => (d ? marquerVuLocalement(d, courant.id) : d));
    statusApi.view(courant.id).catch(() => undefined);
  }, [courant, miens, qc]);

  const spect = useQuery({
    queryKey: ['statuses', 'viewers', courant?.id],
    queryFn: () => statusApi.viewers(courant!.id).then((r) => r.data),
    enabled: Boolean(spectateurs && courant && miens && !courant.pending),
  });

  const supprimer = () => {
    if (!courant || courant.pending) return;
    Alert.alert(fr ? 'Supprimer ce statut ?' : 'Delete this status?', undefined, [
      { text: fr ? 'Annuler' : 'Cancel', style: 'cancel' },
      {
        text: fr ? 'Supprimer' : 'Delete', style: 'destructive',
        onPress: () => void statusApi.remove(courant.id).then(() => {
          void qc.invalidateQueries({ queryKey: queryKeys.statuses });
          router.back();
        }).catch(() => Alert.alert(fr ? 'Suppression impossible' : 'Cannot delete')),
      },
    ]);
  };

  if (!courant) {
    return (
      <SafeAreaView style={[styles.racine, styles.vide]}>
        <Text preset="bodyMedium" color={COLORS.pureWhite}>{requete.isLoading ? '…' : fr ? 'Aucun statut à afficher.' : 'No status to show.'}</Text>
        <Pressable onPress={() => router.back()} style={styles.rond} accessibilityRole="button" accessibilityLabel={fr ? 'Fermer' : 'Close'}>
          <Ionicons name="close" size={24} color={COLORS.pureWhite} />
        </Pressable>
      </SafeAreaView>
    );
  }

  return (
    <View style={[styles.racine, { backgroundColor: courant.kind === 'TEXT' ? courant.backgroundColor ?? COLORS.forestGreen : '#000' }]}>
      <SafeAreaView edges={['top', 'bottom']} style={styles.racine}>
        <View style={styles.barres} accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: statuts.length, now: (index ?? 0) + 1 }}>
          {statuts.map((s, i) => (
            <View key={s.id} style={styles.segment}>
              <View style={[styles.rempli, { width: `${i < (index ?? 0) ? 100 : i === index ? progression(ecoule, duree) * 100 : 0}%` }]} />
            </View>
          ))}
        </View>
        <View style={styles.entete}>
          <AvatarContact nom={auteur?.displayName ?? 'Moi'} cle={auteur?.userId ?? 'moi'} uri={auteur?.avatarUrl} taille={38} />
          <View style={styles.flex}>
            <Text preset="bodyMedium" color={COLORS.pureWhite} numberOfLines={1}>{miens ? (fr ? 'Mon statut' : 'My status') : auteur?.displayName}</Text>
            <Text preset="caption" color="rgba(255,255,255,0.8)">
              {courant.pending ? (fr ? 'En attente d’envoi' : 'Waiting to send') : heureListe(courant.createdAt, locale)}
            </Text>
          </View>
          {miens && !courant.pending ? (
            <Pressable onPress={supprimer} style={styles.rond} accessibilityRole="button" accessibilityLabel={fr ? 'Supprimer' : 'Delete'}>
              <Ionicons name="trash-outline" size={20} color={COLORS.pureWhite} />
            </Pressable>
          ) : null}
          <Pressable onPress={() => router.back()} style={styles.rond} accessibilityRole="button" accessibilityLabel={fr ? 'Fermer' : 'Close'}>
            <Ionicons name="close" size={24} color={COLORS.pureWhite} />
          </Pressable>
        </View>

        <View style={styles.contenu}>
          {courant.kind === 'TEXT' ? (
            <Text preset="h2" color={COLORS.pureWhite} style={[styles.texte, { fontFamily: FAMILLE_POLICE[courant.font ?? 'SANS'] }]}>{courant.text}</Text>
          ) : courant.kind === 'IMAGE' ? (
            courant.localUri || courant.mediaUrl ? (
              <AppImage uri={courant.localUri ?? courant.mediaUrl} style={styles.image} fit="contain" />
            ) : (
              <Text preset="bodyMedium" color={COLORS.pureWhite}>{fr ? 'Photo indisponible hors ligne' : 'Photo unavailable offline'}</Text>
            )
          ) : (
            <View style={styles.audio}>
              <Ionicons name="mic" size={64} color={COLORS.pureWhite} />
              <Text preset="bodyMedium" color={COLORS.pureWhite}>{fr ? 'Note vocale' : 'Voice note'} · {Math.round((courant.durationMs ?? 0) / 1000)} s</Text>
            </View>
          )}
          {courant.caption ? <Text preset="bodyMedium" color={COLORS.pureWhite} style={styles.legende}>{courant.caption}</Text> : null}

          {/* Zones tactiles : gauche = précédent, droite = suivant, appui long = pause. */}
          <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
            <View style={styles.zones}>
              <Pressable style={styles.flex} onPress={precedent} onLongPress={() => setPause(true)} onPressOut={() => setPause(false)} accessibilityLabel={fr ? 'Statut précédent' : 'Previous'} />
              <Pressable style={styles.flex} onPress={suivant} onLongPress={() => setPause(true)} onPressOut={() => setPause(false)} accessibilityLabel={fr ? 'Statut suivant' : 'Next'} />
            </View>
          </View>
        </View>

        {miens && !courant.pending ? (
          <Pressable onPress={() => setSpectateurs(true)} style={styles.vues} accessibilityRole="button" accessibilityLabel={fr ? 'Voir les spectateurs' : 'See viewers'}>
            <Ionicons name="eye-outline" size={20} color={COLORS.pureWhite} />
            <Text preset="bodyMedium" color={COLORS.pureWhite}>{courant.viewCount ?? 0}</Text>
          </Pressable>
        ) : null}
      </SafeAreaView>

      <Modal visible={spectateurs} transparent animationType="slide" onRequestClose={() => setSpectateurs(false)}>
        <Pressable style={styles.voile} onPress={() => setSpectateurs(false)} />
        <View style={styles.feuille}>
          <Text preset="h3" color={COLORS.forestGreen}>
            {fr ? 'Vu par' : 'Viewed by'} {spect.data ? `(${spect.data.viewCount})` : ''}
          </Text>
          <ScrollView style={styles.listeSpect}>
            {(spect.data?.items ?? []).map((v) => (
              <View key={v.viewer.userId} style={styles.ligneSpect}>
                <AvatarContact nom={v.viewer.displayName} cle={v.viewer.userId} uri={v.viewer.avatarUrl} taille={36} />
                <Text preset="bodyMedium" color={COLORS.textPrimary} style={styles.flex}>{v.viewer.displayName}</Text>
                <Text preset="caption" color={COLORS.slateGray}>{heureListe(v.viewedAt, locale)}</Text>
              </View>
            ))}
            {spect.data && spect.data.items.length < spect.data.viewCount ? (
              <Text preset="caption" color={COLORS.slateGray}>
                {fr ? 'Certains spectateurs ont désactivé leurs accusés de lecture.' : 'Some viewers turned off read receipts.'}
              </Text>
            ) : null}
            {spect.data && spect.data.viewCount === 0 ? <Text preset="caption" color={COLORS.slateGray}>{fr ? 'Pas encore de vue.' : 'No views yet.'}</Text> : null}
          </ScrollView>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  racine: { flex: 1 },
  vide: { backgroundColor: '#000', alignItems: 'center', justifyContent: 'center', gap: SPACING.md },
  flex: { flex: 1 },
  barres: { flexDirection: 'row', gap: 4, paddingHorizontal: SPACING.sm, paddingTop: SPACING.xs },
  segment: { flex: 1, height: 3, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.35)', overflow: 'hidden' },
  rempli: { height: 3, backgroundColor: '#FFFFFF' },
  entete: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, padding: SPACING.md },
  rond: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  contenu: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: SPACING.xl, gap: SPACING.lg },
  texte: { textAlign: 'center', fontSize: 28, lineHeight: 38 },
  image: { width: '100%', height: '80%' },
  audio: { alignItems: 'center', gap: SPACING.md },
  legende: { textAlign: 'center', backgroundColor: 'rgba(0,0,0,0.35)', padding: SPACING.sm, borderRadius: RADIUS.md },
  zones: { flex: 1, flexDirection: 'row' },
  vues: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, padding: SPACING.md },
  voile: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' },
  feuille: { backgroundColor: COLORS.pureWhite, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: SPACING.lg, gap: SPACING.md, maxHeight: '60%' },
  listeSpect: { flexGrow: 0 },
  ligneSpect: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md, paddingVertical: SPACING.sm },
});
