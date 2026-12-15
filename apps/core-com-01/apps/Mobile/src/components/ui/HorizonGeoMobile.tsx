import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Svg, { Circle, G, Path, Rect, Text as SvgText } from 'react-native-svg';

import { CREME, ENCRE, FONCTION, RAYON, ROUGE, SCIENTIFIQUE, TERRE, VERT } from '@/theme/agrikonnect';
import { COLORS } from '@/theme/colors';
import { RADIUS, SPACING } from '@/theme/space';
import { placerMarqueurs, type MarqueurCarte, type TonCarte } from '@/lib/tableau-de-bord';
import { Text } from './Text';

const ACCENT: Record<TonCarte, string> = {
  green: VERT[500],
  amber: FONCTION.attention,
  red: ROUGE[500],
  blue: SCIENTIFIQUE[500],
  neutral: ENCRE[500],
};

export interface LegendeCarte {
  label: string;
  tone: TonCarte;
  count?: number;
}

/**
 * Carte géographique d'un tableau de bord — équivalent Mobile de
 * HorizonGeoMapCard (Web) : mêmes marqueurs placés par le même calcul
 * (`placerMarqueurs` : GPS, sinon ancre du pays, sinon grille), même légende
 * chiffrée. Toucher un marqueur affiche son libellé ; un second toucher ouvre
 * sa fiche (quand elle existe). Sans recherche : 12 marqueurs au plus, comme le
 * Web sans filtre.
 */
export function MobileHorizonGeoCard({
  title,
  markers,
  legend,
  emptyMessage,
}: {
  title: string;
  markers: MarqueurCarte[];
  legend: LegendeCarte[];
  emptyMessage: string;
}) {
  const places = useMemo(() => placerMarqueurs(markers), [markers]);
  const [choisi, setChoisi] = useState<string | null>(null);
  const selection = places.find((m) => m.id === choisi) ?? null;

  return (
    <View style={styles.card}>
      <Text preset="h3" color={COLORS.textPrimary}>{title}</Text>
      <View style={styles.cadre}>
        <Svg width="100%" height={undefined} viewBox="0 0 600 245" style={styles.svg} accessibilityLabel={title}>
          <Rect x="0" y="0" width="600" height="245" fill={SCIENTIFIQUE[50]} />
          <Path d="M 65 20 L 225 118 L 385 108 L 545 195 M 165 230 L 295 114 L 460 35" fill="none" stroke={CREME[300]} strokeWidth="1.6" strokeDasharray="5 4" />
          {places.map((m) => (
            <G key={m.id} transform={`translate(${m.x.toFixed(1)}, ${m.y.toFixed(1)})`}>
              {m.isHub ? (
                <>
                  <Rect x="-38" y="-13" width="76" height="24" rx="12" fill={ENCRE[900]} />
                  <SvgText x="0" y="3" textAnchor="middle" fontSize="10" fontWeight="700" fill="#FFFFFF">{m.code.slice(0, 10)}</SvgText>
                </>
              ) : (
                <>
                  <Rect x="-36" y="-36" width="72" height="20" rx="7" fill="#FFFFFF" stroke={choisi === m.id ? ACCENT[m.tone] : CREME[300]} strokeWidth={choisi === m.id ? 1.6 : 1} />
                  <SvgText x="0" y="-23" textAnchor="middle" fontSize="9.5" fontWeight="700" fill={ENCRE[700]}>{m.code.slice(0, 10)}</SvgText>
                  <Circle cx="0" cy="0" r={choisi === m.id ? 13 : 11} fill={ACCENT[m.tone]} stroke="#FFFFFF" strokeWidth="2.5" />
                </>
              )}
            </G>
          ))}
        </Svg>
        {/* Zones tactiles au-dessus du SVG (onPress sur un groupe SVG n'existe pas sous react-native-web). */}
        {places.map((m) => (
          <Pressable
            key={`zone-${m.id}`}
            accessibilityRole="button"
            accessibilityLabel={m.label}
            onPress={() => {
              if (choisi === m.id && m.onPress) m.onPress();
              else setChoisi(m.id);
            }}
            style={[styles.zone, { left: `${(m.x / 600) * 100}%`, top: `${(m.y / 245) * 100}%` }]}
          />
        ))}
        {places.length === 0 ? (
          <View style={styles.vide} pointerEvents="none">
            <Text preset="caption" color={COLORS.slateGray} style={styles.centre}>{emptyMessage}</Text>
          </View>
        ) : null}
      </View>

      {selection ? (
        <Pressable
          onPress={selection.onPress}
          disabled={!selection.onPress}
          accessibilityRole={selection.onPress ? 'link' : undefined}
          style={styles.selection}
        >
          <View style={[styles.point, { backgroundColor: ACCENT[selection.tone] }]} />
          <View style={styles.flex}>
            <Text preset="bodyMedium" color={COLORS.textPrimary} numberOfLines={1}>{selection.label}</Text>
            <Text preset="caption" color={COLORS.slateGray}>
              {selection.code}
              {selection.countryCode ? ` · ${selection.countryCode}` : ''}
            </Text>
          </View>
        </Pressable>
      ) : null}

      <View style={styles.legende}>
        {legend.map((item) => (
          <View key={item.label} style={styles.pastille}>
            <View style={[styles.point, { backgroundColor: ACCENT[item.tone] }]} />
            <Text preset="caption" color={COLORS.textPrimary}>
              {item.label}
              {typeof item.count === 'number' ? ` · ${item.count}` : ''}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.pureWhite,
    borderRadius: RAYON.carte,
    borderWidth: 1,
    borderColor: CREME[200],
    padding: SPACING.md,
    gap: SPACING.md,
  },
  cadre: { borderRadius: RADIUS.lg, overflow: 'hidden', borderWidth: 1, borderColor: CREME[200] },
  svg: { aspectRatio: 600 / 245 },
  vide: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', padding: SPACING.md, backgroundColor: 'rgba(255,255,255,0.75)' },
  centre: { textAlign: 'center' },
  selection: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, padding: SPACING.sm, borderRadius: RADIUS.lg, backgroundColor: TERRE[100] },
  legende: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.xs },
  pastille: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4, paddingHorizontal: SPACING.sm, borderRadius: RAYON.pilule, backgroundColor: CREME[100] },
  point: { width: 8, height: 8, borderRadius: RAYON.pilule },
  flex: { flex: 1 },
  zone: { position: 'absolute', width: 36, height: 36, marginLeft: -18, marginTop: -18, borderRadius: 18 },
});
