import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppImage, Text } from '@/components/ui';
import { useI18n } from '@/i18n';
import { COLORS } from '@/theme/colors';
import { COMM } from '@/theme/comm';
import { RADIUS, SPACING } from '@/theme/space';

import { libelleMetier, type FicheConversation } from '../conversationApi';
import type { Presence } from '../useConversation';

const initiales = (nom: string) =>
  nom
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((m) => m[0]?.toUpperCase() ?? '')
    .join('') || '?';

function libellePresence(presence: Presence | null, fr: boolean): string | null {
  if (!presence) return null;
  if (presence.enLigne) return fr ? 'En ligne' : 'Online';
  if (!presence.vuA) return fr ? 'Hors ligne' : 'Offline';
  const vu = new Date(presence.vuA);
  const heure = `${String(vu.getHours()).padStart(2, '0')}:${String(vu.getMinutes()).padStart(2, '0')}`;
  const aujourdhui = new Date().toDateString() === vu.toDateString();
  return fr ? `Vu ${aujourdhui ? 'aujourd’hui' : 'récemment'} à ${heure}` : `Last seen ${aujourdhui ? 'today' : 'recently'} at ${heure}`;
}

interface Props {
  conversationId: string;
  titreDeRepli: string;
  fiche: FicheConversation | null;
  presence: Presence | null;
  ecrit: boolean;
  onAppelVocal: () => void;
  appelOccupe: boolean;
  /**
   * AG-03 — appels activés par le serveur ET présents dans ce build. Le bouton
   * reste TOUJOURS visible ; indisponible, il est atténué et son appui explique
   * pourquoi (Expo Go, build sans module d'appel, serveur).
   */
  appelDisponible: boolean;
  /** AG-02 — archivage (absent si la discussion est fermée ou sans `messages.write`). */
  onArchiver?: () => void;
}

/**
 * En-tête fixe : retour · avatar et nom (→ fiche contact) · présence ou
 * « en train d'écrire… » · appel vocal (AUDIO uniquement : aucun appel vidéo).
 */
export function EnTeteConversation({ conversationId, titreDeRepli, fiche, presence, ecrit, onAppelVocal, appelOccupe, appelDisponible, onArchiver }: Props) {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const insets = useSafeAreaInsets();
  const pair = fiche?.peers[0] ?? null;
  const nom = fiche?.isGroup ? titreDeRepli : pair?.name ?? titreDeRepli;
  const metier = pair?.roles.map((r) => libelleMetier(r, fr ? 'fr' : 'en')).find(Boolean) ?? null;
  const sousTitre = ecrit
    ? fr ? 'en train d’écrire…' : 'typing…'
    : [libellePresence(presence, fr), metier].filter(Boolean).join(' · ') || (fr ? 'Discussion' : 'Conversation');

  return (
    <View style={[styles.racine, { paddingTop: insets.top + SPACING.xs }]}>
      <Pressable
        onPress={() => (router.canGoBack() ? router.back() : router.replace('/messages' as never))}
        accessibilityRole="button"
        accessibilityLabel={fr ? 'Retour aux discussions' : 'Back to conversations'}
        hitSlop={10}
        style={styles.retour}
      >
        <Ionicons name="arrow-back" size={24} color={COMM.accent} />
      </Pressable>

      <Pressable
        onPress={() => router.push(`/messages/contact/${encodeURIComponent(conversationId)}` as never)}
        accessibilityRole="button"
        accessibilityLabel={`${nom}. ${sousTitre}. ${fr ? 'Ouvrir la fiche' : 'Open profile'}`}
        style={styles.identite}
      >
        <View style={styles.avatar}>
          {pair?.avatarUrl ? (
            <AppImage uri={pair.avatarUrl} style={styles.avatarImage} radius={RADIUS.pill} />
          ) : (
            <Text preset="bodyMedium" color={COLORS.forestGreen}>{initiales(nom)}</Text>
          )}
          {presence?.enLigne ? <View style={styles.pastille} /> : null}
        </View>
        <View style={styles.textes}>
          <Text preset="bodyMedium" color={COMM.texte} numberOfLines={1}>{nom}</Text>
          <Text preset="caption" color={ecrit ? COMM.accent : COMM.texteSecondaire} numberOfLines={1}>{sousTitre}</Text>
        </View>
      </Pressable>

      {/* Appel AUDIO — toujours visible dans chaque discussion (aucune vidéo). */}
      <Pressable
        onPress={onAppelVocal}
        disabled={appelOccupe}
        accessibilityRole="button"
        accessibilityLabel={fr ? 'Appel audio' : 'Audio call'}
        accessibilityHint={appelDisponible ? undefined : fr ? 'Appels indisponibles ici : appuyez pour savoir pourquoi' : 'Calls unavailable here: tap to learn why'}
        hitSlop={8}
        style={[styles.actionAppel, !appelDisponible && styles.appelIndisponible, appelOccupe && styles.inactif]}
      >
        <Ionicons name="call" size={20} color={COMM.surAction} />
      </Pressable>
      {onArchiver ? (
        <Pressable onPress={onArchiver} accessibilityRole="button" accessibilityLabel={fr ? 'Archiver la discussion' : 'Archive conversation'} hitSlop={8} style={styles.action}>
          <Ionicons name="archive-outline" size={22} color={COMM.accent} />
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  racine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COMM.fond,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: COMM.separateur,
    paddingHorizontal: SPACING.sm,
    paddingBottom: SPACING.sm,
  },
  retour: { padding: SPACING.xs },
  identite: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: RADIUS.pill,
    backgroundColor: COLORS.paleGreen,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImage: { width: 40, height: 40 },
  pastille: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 11,
    height: 11,
    borderRadius: 6,
    backgroundColor: COMM.enLigne,
    borderWidth: 2,
    borderColor: COMM.fond,
  },
  textes: { flex: 1 },
  action: { padding: SPACING.sm },
  // Appel vocal : seule action pleine de l'en-tête (sauge, encre dessus).
  actionAppel: { width: 40, height: 40, borderRadius: 20, backgroundColor: COMM.action, alignItems: 'center', justifyContent: 'center' },
  inactif: { opacity: 0.55 },
  appelIndisponible: { backgroundColor: COMM.surfaceDouce, borderWidth: 1, borderColor: COMM.bordure },
});
