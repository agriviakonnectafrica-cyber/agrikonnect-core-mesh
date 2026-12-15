import { Linking, Platform, Pressable, StyleSheet, View } from 'react-native';
import Svg, { Circle, Defs, Line, Path, Pattern, Rect } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';

import { Text } from '@/components/ui';
import { useI18n } from '@/i18n';
import { COLORS } from '@/theme/colors';
import { COMM } from '@/theme/comm';
import { RADIUS, SPACING } from '@/theme/space';

import { formatSurface, urlCarte, type Parcelle, type Position } from '../messageContent';

/**
 * Cartes métier du fil (position GPS, parcelle). Aperçu VECTORIEL dessiné sur
 * l'appareil : aucun fond de carte téléchargé (données mobiles, hors ligne).
 * Le toucher ouvre l'application Cartes du téléphone, ou la fiche parcelle.
 */
function MiniCarte({ mien, precision }: { mien: boolean; precision?: boolean }) {
  const trait = 'rgba(59,88,57,0.14)';
  const fond = mien ? COMM.surface : COMM.surfaceDouce;
  return (
    <Svg width="100%" height={110}>
      <Defs>
        <Pattern id="grille" width={22} height={22} patternUnits="userSpaceOnUse">
          <Line x1={0} y1={0} x2={22} y2={0} stroke={trait} strokeWidth={1} />
          <Line x1={0} y1={0} x2={0} y2={22} stroke={trait} strokeWidth={1} />
        </Pattern>
      </Defs>
      <Rect x={0} y={0} width="100%" height={110} fill={fond} />
      <Rect x={0} y={0} width="100%" height={110} fill="url(#grille)" />
      <Path d="M0 78 C 60 60, 120 96, 400 70" stroke={COMM.bordure} strokeWidth={6} fill="none" />
      {precision ? <Circle cx="50%" cy={50} r={26} fill="rgba(168,196,165,0.28)" stroke={COMM.action} /> : null}
      <Circle cx="50%" cy={50} r={9} fill={COMM.accent} stroke={COMM.surface} strokeWidth={3} />
    </Svg>
  );
}

const ouvrirCartes = (lat: number, lng: number, libelle: string) => {
  const etiquette = encodeURIComponent(libelle);
  const natif = Platform.select({
    ios: `maps://?q=${etiquette}&ll=${lat},${lng}`,
    android: `geo:${lat},${lng}?q=${lat},${lng}(${etiquette})`,
  });
  void (natif ? Linking.openURL(natif).catch(() => Linking.openURL(urlCarte(lat, lng))) : Linking.openURL(urlCarte(lat, lng)));
};

export function CartePosition({ position, mien }: { position: Position; mien: boolean }) {
  const { locale } = useI18n();
  const couleur = COMM.texte;
  const libelle = locale === 'fr' ? 'Position partagée' : 'Shared location';
  return (
    <Pressable
      onPress={() => ouvrirCartes(position.lat, position.lng, libelle)}
      accessibilityRole="link"
      accessibilityLabel={`${libelle}, ${position.lat.toFixed(5)}, ${position.lng.toFixed(5)}`}
      style={styles.carte}
    >
      <MiniCarte mien={mien} precision={Boolean(position.precisionM)} />
      <View style={styles.legende}>
        <Ionicons name="location" size={16} color={COMM.accent} />
        <View style={styles.flex}>
          <Text preset="bodyMedium" color={couleur}>{libelle}</Text>
          <Text preset="caption" color={COMM.texteSecondaire}>
            {position.lat.toFixed(5)}, {position.lng.toFixed(5)}
            {position.precisionM ? ` · ±${position.precisionM} m` : ''}
          </Text>
        </View>
        <Ionicons name="open-outline" size={16} color={COMM.texteSecondaire} />
      </View>
    </Pressable>
  );
}

export function CarteParcelle({ parcelle, mien }: { parcelle: Parcelle; mien: boolean }) {
  const { locale } = useI18n();
  const couleur = COMM.texte;
  const secondaire = COMM.texteSecondaire;
  const surface = formatSurface(parcelle.surfaceHa);
  // Carte reçue dans un ancien message : la fiche parcelle (module V1 retiré)
  // n'existe plus dans cette application → position sur la carte.
  const ouvrir = () => ouvrirCartes(parcelle.lat, parcelle.lng, parcelle.nom);
  return (
    <Pressable onPress={ouvrir} accessibilityRole="link" accessibilityLabel={`${locale === 'fr' ? 'Parcelle' : 'Plot'} ${parcelle.nom}`} style={styles.carte}>
      <MiniCarte mien={mien} />
      <View style={styles.legende}>
        <Ionicons name="leaf" size={16} color={COMM.accent} />
        <View style={styles.flex}>
          <Text preset="bodyMedium" color={couleur} numberOfLines={1}>{parcelle.nom}</Text>
          <Text preset="caption" color={secondaire} numberOfLines={1}>
            {[surface, parcelle.culture].filter(Boolean).join(' · ') || (locale === 'fr' ? 'Parcelle' : 'Plot')}
          </Text>
        </View>
        <Ionicons name="open-outline" size={16} color={secondaire} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  carte: { width: 240, borderRadius: RADIUS.lg, overflow: 'hidden' },
  legende: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, paddingTop: SPACING.sm },
  flex: { flex: 1 },
});
