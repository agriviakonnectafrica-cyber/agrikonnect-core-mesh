import { useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Switch, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { AppHeader } from '@/components/app/AppHeader';
import { EtatPush } from '@/components/settings/EtatPush';
import { Button, Card, ErrorState, Input, LoadingState, Screen, Section, Text } from '@/components/ui';
import { AvatarContact } from '@/features/messaging/ui/ListeUi';
import { contactsDepuisConversations } from '@/features/status/logiqueStatuts';
import { brouillonDepuisProfil, differencesProfil, heureValide, type BrouillonProfil } from '@/features/commProfile/logiqueProfil';
import { formatRelative } from '@/lib/format';
import { useI18n } from '@/i18n';
import { commProfileApi, messagingApi, pushDevicesApi, smsApi, type VisibiliteVuA } from '@/services/api/endpoints';
import { queryKeys } from '@/services/query';
import { COLORS } from '@/theme/colors';
import { RADIUS, SPACING } from '@/theme/space';

/**
 * Onglet PROFIL — profil de COMMUNICATION uniquement (`/comm-profile`).
 * Ce n'est PAS le profil métier V1 : nom, téléphone et e-mail du compte ne
 * sont ni affichés en édition ni modifiés ici. Contenu : nom affiché et avatar
 * de messagerie, humeur, visibilité (vu à, accusés de lecture, audience des
 * statuts), heures de silence, consentement SMS, appareils Push.
 */
export default function ProfilCommunicationScreen() {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const qc = useQueryClient();
  const profil = useQuery({ queryKey: queryKeys.commProfile, queryFn: () => commProfileApi.get().then((r) => r.data) });
  const conversations = useQuery({
    queryKey: queryKeys.messaging.conversations,
    queryFn: () => messagingApi.conversations({ limit: 80 }).then((r) => r.data),
  });
  const contacts = contactsDepuisConversations(((conversations.data as { items?: never[] } | undefined)?.items ?? []) as never[]);
  const [b, setB] = useState<BrouillonProfil | null>(null);
  useEffect(() => {
    if (profil.data) setB(brouillonDepuisProfil(profil.data));
  }, [profil.data]);

  const enregistrer = useMutation({
    mutationFn: () => commProfileApi.update(differencesProfil(profil.data!, b!)),
    onSuccess: (r) => {
      qc.setQueryData(queryKeys.commProfile, r.data);
      void qc.invalidateQueries({ queryKey: queryKeys.statuses });
    },
    onError: (e) => Alert.alert(fr ? 'Enregistrement impossible' : 'Cannot save', e instanceof Error ? e.message : ''),
  });

  const sms = useMutation({
    mutationFn: () => (profil.data?.sms.optedIn ? smsApi.withdraw(profil.data.sms.purpose) : smsApi.grant(profil.data?.sms.purpose)),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.commProfile }),
  });
  const retirerAppareil = useMutation({
    mutationFn: (id: string) => pushDevicesApi.remove(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.commProfile }),
  });

  const avatar = useMutation({
    mutationFn: async () => {
      const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return null;
      const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.5, allowsEditing: true, aspect: [1, 1], exif: false });
      const a = r.canceled ? null : r.assets[0];
      if (!a) return null;
      const blob = await (await fetch(a.uri)).blob();
      const mime = a.mimeType ?? 'image/jpeg';
      const ticket = await commProfileApi.avatarUploadUrl({ mimeType: mime, sizeBytes: a.fileSize ?? blob.size });
      const depot = await fetch(ticket.data.uploadUrl, { method: 'PUT', body: blob, headers: { 'Content-Type': mime } });
      if (!depot.ok) throw new Error(`Dépôt refusé (${depot.status})`);
      return commProfileApi.update({ avatarKey: ticket.data.media.storageKey });
    },
    onSuccess: (r) => { if (r) qc.setQueryData(queryKeys.commProfile, r.data); },
    onError: (e) => Alert.alert(fr ? 'Avatar non enregistré' : 'Avatar not saved', e instanceof Error ? e.message : ''),
  });

  const modifie = profil.data && b ? Object.keys(differencesProfil(profil.data, b)).length > 0 : false;
  const heuresInvalides = b ? !heureValide(b.quietStart) || !heureValide(b.quietEnd) : false;
  const radio = (valeur: VisibiliteVuA, libelle: string) => (
    <Pressable key={valeur} onPress={() => setB((x) => (x ? { ...x, lastSeen: valeur } : x))} accessibilityRole="radio"
      accessibilityState={{ checked: b?.lastSeen === valeur }} style={[styles.puce, b?.lastSeen === valeur && styles.puceActive]}>
      <Text preset="caption" color={b?.lastSeen === valeur ? COLORS.pureWhite : COLORS.forestGreen}>{libelle}</Text>
    </Pressable>
  );

  return (
    <Screen background={COLORS.naturalWhite}>
      <AppHeader title={fr ? 'Profil' : 'Profile'} back={false} subtitle={fr ? 'Profil de communication (pas le profil métier)' : 'Communication profile (not the business profile)'} />
      <Section bare contentStyle={styles.section}>
        {profil.isLoading || !b ? (
          profil.isError ? <ErrorState error={profil.error} onRetry={() => void profil.refetch()} /> : <LoadingState count={3} height={110} />
        ) : (
          <>
            <Card tone="white" style={styles.carte}>
              <View style={styles.identite}>
                <Pressable onPress={() => avatar.mutate()} accessibilityRole="button" accessibilityLabel={fr ? 'Changer l’avatar' : 'Change avatar'}>
                  <AvatarContact nom={b.displayName || profil.data!.effectiveDisplayName} cle={profil.data!.userId} uri={profil.data!.avatarUrl} taille={72} />
                  <View style={styles.camera}><Ionicons name={avatar.isPending ? 'hourglass-outline' : 'camera'} size={14} color={COLORS.pureWhite} /></View>
                </Pressable>
                <View style={styles.flex}>
                  <Text preset="h3" color={COLORS.textPrimary} numberOfLines={1}>{b.displayName || profil.data!.effectiveDisplayName}</Text>
                  <Text preset="caption" color={COLORS.slateGray}>{b.mood || (fr ? 'Aucune humeur' : 'No mood')}</Text>
                </View>
              </View>
              <Input label={fr ? 'Nom affiché dans les discussions' : 'Display name in chats'} value={b.displayName} maxLength={60}
                placeholder={profil.data!.accountName ?? ''} onChangeText={(v) => setB({ ...b, displayName: v })}
                helper={fr ? 'Vide : le nom du compte est utilisé.' : 'Empty: the account name is used.'} />
              <Input label={fr ? 'Humeur / statut' : 'Mood'} value={b.mood} maxLength={80} onChangeText={(v) => setB({ ...b, mood: v })} />
              <View style={styles.puces}>
                {profil.data!.moodSuggestions.map((m) => (
                  <Pressable key={m} onPress={() => setB({ ...b, mood: m })} style={[styles.puce, b.mood === m && styles.puceActive]} accessibilityRole="button">
                    <Text preset="caption" color={b.mood === m ? COLORS.pureWhite : COLORS.forestGreen}>{m}</Text>
                  </Pressable>
                ))}
              </View>
            </Card>

            <Text preset="overline" color={COLORS.slateGray}>{fr ? 'Confidentialité' : 'Privacy'}</Text>
            <Card tone="white" style={styles.carte}>
              <Text preset="bodyMedium" color={COLORS.textPrimary}>{fr ? 'Qui voit mon « vu à »' : 'Who sees my last seen'}</Text>
              <View style={styles.puces}>
                {radio('EVERYONE', fr ? 'Tout le monde' : 'Everyone')}
                {radio('CONTACTS', fr ? 'Mes contacts' : 'My contacts')}
                {radio('NOBODY', fr ? 'Personne' : 'Nobody')}
              </View>
              <Ligne libelle={fr ? 'Accusés de lecture' : 'Read receipts'}
                aide={fr ? 'Désactivés : vous ne voyez plus non plus ceux des autres.' : 'Off: you no longer see others’ either.'}>
                <Switch value={b.readReceipts} onValueChange={(v) => setB({ ...b, readReceipts: v })} trackColor={{ true: COLORS.livingGreen }} />
              </Ligne>
              <Text preset="bodyMedium" color={COLORS.textPrimary}>{fr ? 'Qui voit mes statuts (par défaut)' : 'Who sees my status (default)'}</Text>
              <View style={styles.puces}>
                {(['ALL_CONTACTS', 'SELECTED'] as const).map((v) => (
                  <Pressable key={v} onPress={() => setB({ ...b, statusPrivacy: v })} accessibilityRole="radio" accessibilityState={{ checked: b.statusPrivacy === v }}
                    style={[styles.puce, b.statusPrivacy === v && styles.puceActive]}>
                    <Text preset="caption" color={b.statusPrivacy === v ? COLORS.pureWhite : COLORS.forestGreen}>
                      {v === 'ALL_CONTACTS' ? (fr ? 'Tous mes contacts' : 'All contacts') : fr ? 'Contacts choisis' : 'Selected contacts'}
                    </Text>
                  </Pressable>
                ))}
              </View>
              {b.statusPrivacy === 'SELECTED' ? (
                <View style={styles.puces}>
                  {contacts.map((c) => {
                    const pris = b.statusAudienceOrgIds.includes(c.organizationId);
                    return (
                      <Pressable key={c.organizationId} accessibilityRole="checkbox" accessibilityState={{ checked: pris }}
                        onPress={() => setB({ ...b, statusAudienceOrgIds: pris ? b.statusAudienceOrgIds.filter((x) => x !== c.organizationId) : [...b.statusAudienceOrgIds, c.organizationId] })}
                        style={[styles.puce, pris && styles.puceActive]}>
                        <Text preset="caption" color={pris ? COLORS.pureWhite : COLORS.forestGreen}>{pris ? '✓ ' : ''}{c.nom}</Text>
                      </Pressable>
                    );
                  })}
                  {contacts.length === 0 ? <Text preset="caption" color={COLORS.slateGray}>{fr ? 'Aucun contact de discussion directe.' : 'No direct-chat contacts.'}</Text> : null}
                </View>
              ) : null}
            </Card>

            <Text preset="overline" color={COLORS.slateGray}>{fr ? 'Heures de silence' : 'Quiet hours'}</Text>
            <Card tone="white" style={styles.carte}>
              <Ligne libelle={fr ? 'Activer les heures de silence' : 'Enable quiet hours'}
                aide={fr ? 'Push et SMS ordinaires retenus ; les appels entrants sonnent toujours.' : 'Regular push and SMS held; incoming calls still ring.'}>
                <Switch value={b.quietEnabled} onValueChange={(v) => setB({ ...b, quietEnabled: v })} trackColor={{ true: COLORS.livingGreen }} />
              </Ligne>
              {b.quietEnabled ? (
                <View style={styles.heures}>
                  <View style={styles.flex}><Input label={fr ? 'Début' : 'Start'} value={b.quietStart} onChangeText={(v) => setB({ ...b, quietStart: v })} placeholder="22:00" maxLength={5} keyboardType="numbers-and-punctuation" error={heureValide(b.quietStart) ? null : 'HH:MM'} /></View>
                  <View style={styles.flex}><Input label={fr ? 'Fin' : 'End'} value={b.quietEnd} onChangeText={(v) => setB({ ...b, quietEnd: v })} placeholder="06:00" maxLength={5} keyboardType="numbers-and-punctuation" error={heureValide(b.quietEnd) ? null : 'HH:MM'} /></View>
                </View>
              ) : null}
              {b.quietEnabled ? <Input label={fr ? 'Fuseau horaire' : 'Time zone'} value={b.timezone} onChangeText={(v) => setB({ ...b, timezone: v })} autoCapitalize="none" /> : null}
              {profil.data!.quietHours.activeNow ? <Text preset="caption" color={COLORS.warning}>{fr ? 'Heures de silence en cours.' : 'Quiet hours active now.'}</Text> : null}
            </Card>

            <Button label={fr ? 'Enregistrer' : 'Save'} icon="checkmark" disabled={!modifie || heuresInvalides} loading={enregistrer.isPending} onPress={() => enregistrer.mutate()} fullWidth />

            <Text preset="overline" color={COLORS.slateGray}>{fr ? 'Canaux' : 'Channels'}</Text>
            <Card tone="white" style={styles.carte}>
              <Ligne libelle={fr ? 'Alertes par SMS (consentement)' : 'SMS alerts (consent)'}
                aide={profil.data!.sms.optedIn ? (fr ? 'Accordé — retirable à tout moment ici.' : 'Granted — withdraw any time here.') : fr ? 'Non accordé : aucun SMS ne vous sera envoyé.' : 'Not granted: no SMS will be sent.'}>
                <Switch value={profil.data!.sms.optedIn} disabled={sms.isPending} onValueChange={() => sms.mutate()} trackColor={{ true: COLORS.livingGreen }} />
              </Ligne>
              <Text preset="bodyMedium" color={COLORS.textPrimary}>{fr ? 'Appareils Push' : 'Push devices'}</Text>
              <EtatPush />
              {profil.data!.push.devices.map((d) => (
                <View key={d.id} style={styles.appareil}>
                  <Ionicons name={d.platform === 'IOS' ? 'logo-apple' : 'logo-android'} size={18} color={COLORS.forestGreen} />
                  <Text preset="caption" color={COLORS.textPrimary} style={styles.flex}>
                    {d.provider} ···{d.tokenSuffix}{d.lastSeenAt ? ` · ${formatRelative(d.lastSeenAt)}` : ''}
                  </Text>
                  <Button label={fr ? 'Retirer' : 'Remove'} size="sm" variant="ghost" onPress={() => retirerAppareil.mutate(d.id)} />
                </View>
              ))}
              {profil.data!.push.devices.length === 0 ? <Text preset="caption" color={COLORS.slateGray}>{fr ? 'Aucun appareil enregistré.' : 'No registered device.'}</Text> : null}
              <Button label={fr ? 'Préférences de notification' : 'Notification preferences'} variant="outline" size="sm" icon="options-outline" onPress={() => router.push('/notifications/preferences')} />
            </Card>
          </>
        )}
      </Section>
    </Screen>
  );
}

function Ligne({ libelle, aide, children }: { libelle: string; aide?: string; children: React.ReactNode }) {
  return (
    <View style={styles.ligne}>
      <View style={styles.flex}>
        <Text preset="bodyMedium" color={COLORS.textPrimary}>{libelle}</Text>
        {aide ? <Text preset="caption" color={COLORS.slateGray}>{aide}</Text> : null}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { paddingTop: SPACING.sm, paddingBottom: SPACING.xl, gap: SPACING.md },
  carte: { gap: SPACING.md },
  flex: { flex: 1 },
  identite: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md },
  camera: { position: 'absolute', right: 0, bottom: 0, width: 24, height: 24, borderRadius: 12, backgroundColor: COLORS.forestGreen, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: COLORS.pureWhite },
  puces: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.xs },
  puce: { paddingHorizontal: SPACING.md, minHeight: 36, justifyContent: 'center', borderRadius: RADIUS.pill, borderWidth: 1, borderColor: COLORS.forestGreen },
  puceActive: { backgroundColor: COLORS.forestGreen },
  ligne: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md },
  heures: { flexDirection: 'row', gap: SPACING.md },
  appareil: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
});
