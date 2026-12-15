import { useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { useQuery } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AppImage, Button, Text } from '@/components/ui';
import { useNoteVocale } from '@/features/messaging/conversation/useNoteVocale';
import { LecteurNoteVocale } from '@/features/messaging/conversation/components/LecteurNoteVocale';
import {
  COULEURS_FOND,
  DUREE_MAX_NOTE_VOCALE_MS,
  LEGENDE_MAX,
  LIBELLES_POLICES,
  POLICES,
  TEXTE_MAX,
  contactsDepuisConversations,
  erreurBrouillon,
  type ConfidentialiteStatut,
  type GenreStatut,
  type PoliceStatut,
} from '@/features/status/logiqueStatuts';
import { useI18n } from '@/i18n';
import { commProfileApi, messagingApi } from '@/services/api/endpoints';
import { queryKeys } from '@/services/query';
import { publierStatut } from '@/services/statutsHorsLigne';
import { FAMILLE_POLICE } from '@/features/status/polices';
import { COLORS } from '@/theme/colors';
import { RADIUS, SPACING } from '@/theme/space';

/**
 * Composition d'un statut 24 h : texte stylé (fond, police), photo ou note
 * vocale (≤ 60 s) avec légende ; audience tous les contacts ou contacts choisis.
 * Hors ligne : le statut est gardé sur l'appareil et publié au retour du réseau.
 */
export default function NouveauStatutScreen() {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const [genre, setGenre] = useState<GenreStatut>('TEXT');
  const [texte, setTexte] = useState('');
  const [fond, setFond] = useState(COULEURS_FOND[0]);
  const [police, setPolice] = useState<PoliceStatut>('SANS');
  const [legende, setLegende] = useState('');
  const [media, setMedia] = useState<{ uri: string; mime: string; taille: number; dureeMs?: number } | null>(null);
  const [audience, setAudience] = useState<ConfidentialiteStatut | null>(null);
  const [choisis, setChoisis] = useState<string[]>([]);
  const [envoi, setEnvoi] = useState(false);
  const note = useNoteVocale();

  const profil = useQuery({ queryKey: queryKeys.commProfile, queryFn: () => commProfileApi.get().then((r) => r.data) });
  const conversations = useQuery({
    queryKey: queryKeys.messaging.conversations,
    queryFn: () => messagingApi.conversations({ limit: 80 }).then((r) => r.data),
  });
  const contacts = contactsDepuisConversations(((conversations.data as { items?: never[] } | undefined)?.items ?? []) as never[]);
  const confidentialite = audience ?? profil.data?.visibility.statusPrivacy ?? 'ALL_CONTACTS';
  const audienceChoisie = audience ? choisis : choisis.length ? choisis : profil.data?.visibility.statusAudienceOrgIds ?? [];

  const choisirPhoto = async (camera: boolean) => {
    const permission = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return;
    const r = camera
      ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.6, exif: false })
      : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.6, exif: false });
    const a = r.canceled ? null : r.assets[0];
    if (a) setMedia({ uri: a.uri, mime: a.mimeType ?? 'image/jpeg', taille: a.fileSize ?? 0 });
  };

  const basculerEnregistrement = async () => {
    if (note.enregistre) {
      const r = await note.arreter();
      if (r) setMedia({ uri: r.uri, mime: 'audio/mp4', taille: 0, dureeMs: Math.min(r.dureeMs, DUREE_MAX_NOTE_VOCALE_MS) });
      return;
    }
    setMedia(null);
    const ok = await note.demarrer();
    if (!ok) Alert.alert(fr ? 'Micro refusé' : 'Microphone denied', fr ? 'Autorise le micro pour enregistrer une note vocale.' : 'Allow the microphone to record.');
  };
  // Note vocale de statut : arrêt automatique à 60 s.
  const limiteAtteinte = note.enregistre && note.dureeMs >= DUREE_MAX_NOTE_VOCALE_MS;
  useEffect(() => {
    if (limiteAtteinte) void basculerEnregistrement();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limiteAtteinte]);

  const brouillon = {
    kind: genre,
    text: texte,
    localUri: media?.uri ?? null,
    durationMs: media?.dureeMs ?? null,
    caption: legende,
    privacy: confidentialite,
    audienceOrgIds: audienceChoisie,
  };
  const erreur = erreurBrouillon(brouillon);

  const publier = async () => {
    if (erreur || envoi) return;
    setEnvoi(true);
    try {
      await publierStatut({
        kind: genre,
        ...(genre === 'TEXT' ? { text: texte.trim(), backgroundColor: fond, font: police } : {
          caption: legende.trim() || undefined,
          mediaMimeType: media?.mime,
          localUri: media?.uri,
          sizeBytes: media?.taille,
          ...(genre === 'AUDIO' ? { durationMs: media?.dureeMs } : {}),
        }),
        privacy: confidentialite,
        ...(confidentialite === 'SELECTED' ? { audienceOrgIds: audienceChoisie } : {}),
      });
      router.back();
    } catch (e) {
      Alert.alert(fr ? 'Publication impossible' : 'Cannot publish', e instanceof Error ? e.message : '');
    } finally {
      setEnvoi(false);
    }
  };

  const onglet = (cle: GenreStatut, icone: keyof typeof Ionicons.glyphMap, libelle: string) => (
    <Pressable
      key={cle}
      onPress={() => { setGenre(cle); setMedia(null); }}
      accessibilityRole="tab"
      accessibilityState={{ selected: genre === cle }}
      style={[styles.genre, genre === cle && styles.genreActif]}
    >
      <Ionicons name={icone} size={18} color={genre === cle ? COLORS.pureWhite : COLORS.pureWhite} />
      <Text preset="caption" color={COLORS.pureWhite} style={genre === cle ? styles.gras : undefined}>{libelle}</Text>
    </Pressable>
  );

  return (
    <View style={[styles.racine, { backgroundColor: genre === 'TEXT' ? fond : '#0F1F17' }]}>
      <SafeAreaView edges={['top', 'bottom']} style={styles.racine}>
        <View style={styles.haut}>
          <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel={fr ? 'Fermer' : 'Close'} style={styles.rond}>
            <Ionicons name="close" size={24} color={COLORS.pureWhite} />
          </Pressable>
          <View style={styles.genres} accessibilityRole="tablist">
            {onglet('TEXT', 'text', fr ? 'Texte' : 'Text')}
            {onglet('IMAGE', 'image-outline', 'Photo')}
            {onglet('AUDIO', 'mic-outline', fr ? 'Vocal' : 'Voice')}
          </View>
        </View>

        <ScrollView contentContainerStyle={styles.centre} keyboardShouldPersistTaps="handled">
          {genre === 'TEXT' ? (
            <TextInput
              value={texte}
              onChangeText={setTexte}
              placeholder={fr ? 'Écris ton statut…' : 'Type a status…'}
              placeholderTextColor="rgba(255,255,255,0.6)"
              multiline
              maxLength={TEXTE_MAX}
              autoFocus
              style={[styles.texte, { fontFamily: FAMILLE_POLICE[police] }]}
              accessibilityLabel={fr ? 'Texte du statut' : 'Status text'}
            />
          ) : genre === 'IMAGE' ? (
            media ? (
              <AppImage uri={media.uri} style={styles.apercu} fit="contain" />
            ) : (
              <View style={styles.choix}>
                <Button label={fr ? 'Prendre une photo' : 'Take a photo'} icon="camera-outline" variant="gold" onPress={() => void choisirPhoto(true)} />
                <Button label={fr ? 'Choisir dans la galerie' : 'Pick from gallery'} icon="images-outline" variant="outline" onPress={() => void choisirPhoto(false)} />
              </View>
            )
          ) : (
            <View style={styles.choix}>
              <Pressable
                onPress={() => void basculerEnregistrement()}
                accessibilityRole="button"
                accessibilityLabel={note.enregistre ? (fr ? 'Arrêter' : 'Stop') : fr ? 'Enregistrer' : 'Record'}
                style={[styles.micro, note.enregistre && styles.microActif]}
              >
                <Ionicons name={note.enregistre ? 'stop' : 'mic'} size={40} color={COLORS.pureWhite} />
              </Pressable>
              <Text preset="bodyMedium" color={COLORS.pureWhite}>
                {note.enregistre
                  ? `${Math.floor(note.dureeMs / 1000)} s / 60 s`
                  : media ? (fr ? 'Note prête — appuie pour recommencer' : 'Note ready — tap to redo') : fr ? 'Appuie pour enregistrer (60 s max)' : 'Tap to record (60 s max)'}
              </Text>
              {media && !note.enregistre ? (
                <View style={styles.lecteur}><LecteurNoteVocale source={media.uri} dureeSec={(media.dureeMs ?? 0) / 1000} mien /></View>
              ) : null}
            </View>
          )}
        </ScrollView>

        <View style={styles.bas}>
          {genre === 'TEXT' ? (
            <>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rangee}>
                {COULEURS_FOND.map((c) => (
                  <Pressable key={c} onPress={() => setFond(c)} accessibilityRole="button" accessibilityLabel={`Fond ${c}`} accessibilityState={{ selected: fond === c }}
                    style={[styles.pastilleCouleur, { backgroundColor: c }, fond === c && styles.pastilleActive]} />
                ))}
              </ScrollView>
              <View style={styles.rangee}>
                {POLICES.map((p) => (
                  <Pressable key={p} onPress={() => setPolice(p)} accessibilityRole="button" accessibilityState={{ selected: police === p }} style={[styles.police, police === p && styles.policeActive]}>
                    <Text preset="caption" color={COLORS.pureWhite} style={{ fontFamily: FAMILLE_POLICE[p] }}>{LIBELLES_POLICES[p]}</Text>
                  </Pressable>
                ))}
              </View>
            </>
          ) : (
            <TextInput
              value={legende}
              onChangeText={setLegende}
              maxLength={LEGENDE_MAX}
              placeholder={fr ? 'Ajouter une légende…' : 'Add a caption…'}
              placeholderTextColor="rgba(255,255,255,0.6)"
              style={styles.legende}
            />
          )}

          <View style={styles.rangee}>
            <Pressable onPress={() => setAudience('ALL_CONTACTS')} accessibilityRole="radio" accessibilityState={{ checked: confidentialite === 'ALL_CONTACTS' }} style={[styles.police, confidentialite === 'ALL_CONTACTS' && styles.policeActive]}>
              <Text preset="caption" color={COLORS.pureWhite}>{fr ? 'Tous mes contacts' : 'All contacts'}</Text>
            </Pressable>
            <Pressable onPress={() => setAudience('SELECTED')} accessibilityRole="radio" accessibilityState={{ checked: confidentialite === 'SELECTED' }} style={[styles.police, confidentialite === 'SELECTED' && styles.policeActive]}>
              <Text preset="caption" color={COLORS.pureWhite}>{fr ? 'Contacts choisis' : 'Selected contacts'}</Text>
            </Pressable>
          </View>
          {confidentialite === 'SELECTED' ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.rangee}>
              {contacts.length === 0 ? (
                <Text preset="caption" color={COLORS.pureWhite}>{fr ? 'Aucun contact de discussion directe.' : 'No direct-chat contacts.'}</Text>
              ) : contacts.map((c) => {
                const pris = audienceChoisie.includes(c.organizationId);
                return (
                  <Pressable key={c.organizationId} onPress={() => { setAudience('SELECTED'); setChoisis(pris ? audienceChoisie.filter((x) => x !== c.organizationId) : [...audienceChoisie, c.organizationId]); }}
                    accessibilityRole="checkbox" accessibilityState={{ checked: pris }} style={[styles.police, pris && styles.policeActive]}>
                    <Text preset="caption" color={COLORS.pureWhite}>{pris ? '✓ ' : ''}{c.nom}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null}

          <View style={styles.envoi}>
            <Text preset="caption" color="rgba(255,255,255,0.8)" style={styles.flex} numberOfLines={2}>
              {erreur ?? (fr ? 'Visible 24 h, puis supprimé automatiquement.' : 'Visible for 24 h, then deleted automatically.')}
            </Text>
            <Pressable onPress={() => void publier()} disabled={Boolean(erreur) || envoi} accessibilityRole="button" accessibilityLabel={fr ? 'Publier le statut' : 'Publish status'}
              style={[styles.publier, (erreur || envoi) && styles.desactive]}>
              <Ionicons name="send" size={22} color={COLORS.forestGreen} />
            </Pressable>
          </View>
        </View>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create({
  racine: { flex: 1 },
  flex: { flex: 1 },
  gras: { fontWeight: '700' },
  haut: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, paddingHorizontal: SPACING.md, paddingTop: SPACING.sm },
  rond: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.2)' },
  genres: { flex: 1, flexDirection: 'row', justifyContent: 'flex-end', gap: SPACING.xs },
  genre: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: SPACING.md, minHeight: 40, borderRadius: RADIUS.pill, backgroundColor: 'rgba(0,0,0,0.18)' },
  genreActif: { backgroundColor: 'rgba(255,255,255,0.28)' },
  centre: { flexGrow: 1, justifyContent: 'center', padding: SPACING.xl },
  texte: { color: '#FFFFFF', fontSize: 28, lineHeight: 36, textAlign: 'center', minHeight: 120 },
  apercu: { width: '100%', height: 420, borderRadius: RADIUS.lg },
  choix: { alignItems: 'center', gap: SPACING.md },
  micro: { width: 96, height: 96, borderRadius: 48, backgroundColor: COLORS.livingGreen, alignItems: 'center', justifyContent: 'center' },
  microActif: { backgroundColor: COLORS.error },
  lecteur: { width: '100%', padding: SPACING.md, borderRadius: RADIUS.lg, backgroundColor: 'rgba(255,255,255,0.12)' },
  bas: { gap: SPACING.sm, paddingHorizontal: SPACING.md, paddingBottom: SPACING.sm },
  rangee: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.xs, alignItems: 'center' },
  pastilleCouleur: { width: 34, height: 34, borderRadius: 17, borderWidth: 2, borderColor: 'rgba(255,255,255,0.4)' },
  pastilleActive: { borderColor: '#FFFFFF', borderWidth: 3 },
  police: { paddingHorizontal: SPACING.md, minHeight: 36, justifyContent: 'center', borderRadius: RADIUS.pill, borderWidth: 1, borderColor: 'rgba(255,255,255,0.5)' },
  policeActive: { backgroundColor: 'rgba(255,255,255,0.28)', borderColor: '#FFFFFF' },
  legende: { color: '#FFFFFF', borderRadius: RADIUS.pill, paddingHorizontal: SPACING.lg, minHeight: 46, backgroundColor: 'rgba(255,255,255,0.12)' },
  envoi: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md },
  publier: { width: 56, height: 56, borderRadius: 28, backgroundColor: COLORS.gold, alignItems: 'center', justifyContent: 'center' },
  desactive: { opacity: 0.4 },
});
