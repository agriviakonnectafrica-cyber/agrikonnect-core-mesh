import { useEffect, useState } from 'react';
import { Alert, StyleSheet, Switch, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { AppHeader } from '@/components/app/AppHeader';
import { EtatPush } from '@/components/settings/EtatPush';
import {
  AuthGate,
  Button,
  Card,
  ErrorState,
  LoadingState,
  Screen,
  Section,
  Text,
} from '@/components/ui';
import { formatRelative } from '@/lib/format';
import { etatConsentementSms } from '@/lib/phone';
import { notificationApi, pushDevicesApi, smsApi } from '@/services/api/endpoints';
import { useAuthStore } from '@/store/auth';
import type { NotificationChannel } from '@/services/api/types';
import { queryKeys } from '@/services/query';
import { COLORS } from '@/theme/colors';
import { RADIUS, SPACING } from '@/theme/space';
import { useI18n } from '@/i18n';

/** Canaux réglables ici ; le SMS est un OPT-IN : il exige aussi le consentement ci-dessous. */
const CHANNELS: NotificationChannel[] = ['IN_APP', 'PUSH', 'SMS'];

/** Types émis par les modules de communication (serveur : `message.received` ≡ `message.new`). */
const TYPES = [
  { type: 'message.new', fr: 'Nouveaux messages', en: 'New messages' },
  { type: 'call.incoming', fr: 'Appels audio entrants', en: 'Incoming audio calls' },
  { type: 'call.missed', fr: 'Appels manqués', en: 'Missed calls' },
] as const;

const LIBELLE_CANAL: Record<NotificationChannel, { fr: string; en: string }> = {
  IN_APP: { fr: 'Dans l’app', en: 'In app' },
  PUSH: { fr: 'Push', en: 'Push' },
  SMS: { fr: 'SMS', en: 'SMS' },
  EMAIL: { fr: 'E-mail', en: 'E-mail' },
};

/** Préférences de communication : push et appareils, consentement SMS, heures silencieuses, types × canaux. */
export default function NotificationPreferences() {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const queryClient = useQueryClient();
  const isAuthenticated = useAuthStore((state) => state.status === 'authenticated');
  const telephone = useAuthStore((state) => state.user?.phone ?? null);
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [saved, setSaved] = useState(false);

  const preferences = useQuery({
    queryKey: queryKeys.notifications.preferences,
    queryFn: () => notificationApi.preferences().then((r) => r.data),
    enabled: isAuthenticated,
  });
  const reglagesSms = useQuery({
    queryKey: [...queryKeys.sms.all, 'settings'],
    queryFn: () => smsApi.settings().then((r) => r.data),
    enabled: isAuthenticated,
  });
  const consentements = useQuery({
    queryKey: queryKeys.sms.consent,
    queryFn: () => smsApi.consents().then((r) => r.data),
    enabled: isAuthenticated,
  });
  const appareils = useQuery({
    queryKey: ['me', 'push-devices'],
    queryFn: () => pushDevicesApi.list().then((r) => r.data),
    enabled: isAuthenticated,
  });

  useEffect(() => {
    if (!preferences.data) return;
    const next: Record<string, boolean> = {};
    for (const { type } of TYPES) {
      for (const channel of CHANNELS) {
        const row = preferences.data.preferences.find((p) => p.type === type && p.channel === channel);
        // SMS : opt-in, désactivé tant qu'il n'a pas été explicitement activé.
        next[`${type}::${channel}`] = row ? row.enabled : channel === 'SMS' ? false : preferences.data.default.enabled;
      }
    }
    setDraft(next);
  }, [preferences.data]);

  const save = useMutation({
    mutationFn: () =>
      notificationApi.setPreferences(
        Object.entries(draft).map(([key, enabled]) => {
          const [type, channel] = key.split('::') as [string, NotificationChannel];
          return { type, channel, enabled };
        }),
      ),
    onSuccess: () => {
      setSaved(true);
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
    },
  });

  const usage = reglagesSms.data?.alertPurpose ?? 'ALERT';
  const accorde = (consentements.data?.items ?? []).some((c) => c.purpose === usage && c.status === 'GRANTED');
  const { canGrant, canAct } = etatConsentementSms(telephone, accorde);
  const basculerConsentement = useMutation({
    mutationFn: () => (accorde ? smsApi.withdraw(usage) : smsApi.grant(usage)),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.sms.all }),
    onError: (e) => Alert.alert(fr ? 'Consentement SMS' : 'SMS consent', e instanceof Error ? e.message : String(e)),
  });

  const retirerAppareil = useMutation({
    mutationFn: (id: string) => pushDevicesApi.remove(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['me', 'push-devices'] }),
  });

  const silence = reglagesSms.data?.quietHours;

  return (
    <Screen background={COLORS.naturalWhite}>
      <AppHeader title={fr ? 'Préférences' : 'Preferences'} subtitle={fr ? 'Push, SMS et types de notification' : 'Push, SMS and notification types'} />

      <Section bare contentStyle={styles.section}>
        <AuthGate
          title={fr ? 'Identité requise' : 'Identity required'}
          description={fr ? 'Votre identité n’est pas encore résolue.' : 'Your identity is not resolved yet.'}
          isAuthenticated={isAuthenticated}
          icon="notifications-outline"
        >
          {/* ── Push et appareils enregistrés ── */}
          <Card tone="white" style={styles.card}>
            <Text preset="bodyMedium" color={COLORS.textPrimary}>{fr ? 'Appareils push enregistrés' : 'Registered push devices'}</Text>
            <EtatPush />
            {appareils.isLoading ? <LoadingState count={1} height={48} /> : null}
            {appareils.isError ? <ErrorState error={appareils.error} onRetry={() => void appareils.refetch()} /> : null}
            {appareils.data?.length === 0 ? (
              <Text preset="caption" color={COLORS.slateGray}>{fr ? 'Aucun appareil enregistré.' : 'No registered device.'}</Text>
            ) : null}
            {(appareils.data ?? []).map((a) => (
              <View key={a.id} style={styles.ligne} accessibilityLabel={`${a.platform} …${a.tokenSuffix}`}>
                <Ionicons name={a.platform === 'IOS' ? 'logo-apple' : 'logo-android'} size={18} color={COLORS.forestGreen} />
                <View style={styles.flex}>
                  <Text preset="bodySm" color={COLORS.textPrimary}>
                    {a.platform} · {a.provider === 'APNS_VOIP' ? (fr ? 'appels (VoIP)' : 'calls (VoIP)') : a.provider} · …{a.tokenSuffix}
                  </Text>
                  <Text preset="caption" color={COLORS.slateGray}>
                    {a.appVersion ? `v${a.appVersion} · ` : ''}
                    {a.lastSeenAt ? formatRelative(a.lastSeenAt, locale) : ''}
                  </Text>
                </View>
                <Button
                  label={fr ? 'Retirer' : 'Remove'}
                  variant="ghost"
                  size="sm"
                  loading={retirerAppareil.isPending && retirerAppareil.variables === a.id}
                  onPress={() => retirerAppareil.mutate(a.id)}
                />
              </View>
            ))}
          </Card>

          {/* ── Consentement SMS (opt-in) et heures silencieuses ── */}
          <Card tone="white" style={styles.card}>
            <View style={styles.ligne}>
              <View style={styles.flex}>
                <Text preset="bodyMedium" color={COLORS.textPrimary}>{fr ? 'Recevoir des SMS' : 'Receive SMS'}</Text>
                <Text preset="caption" color={COLORS.slateGray}>
                  {telephone
                    ? `${fr ? 'Numéro' : 'Number'} : ${telephone}`
                    : fr ? 'Aucun numéro de téléphone sur votre profil.' : 'No phone number on your profile.'}
                </Text>
              </View>
              <Switch
                value={accorde}
                disabled={!canAct || basculerConsentement.isPending || consentements.isLoading}
                onValueChange={() => basculerConsentement.mutate()}
                trackColor={{ false: COLORS.lightBorder, true: COLORS.livingGreen }}
                thumbColor={COLORS.pureWhite}
                accessibilityLabel={fr ? 'Consentement SMS' : 'SMS consent'}
              />
            </View>
            {!canGrant && !accorde ? (
              <Text preset="caption" color={COLORS.warning}>
                {fr ? 'Un numéro au format international (+243…) est nécessaire pour activer les SMS.' : 'An international number (+243…) is required to enable SMS.'}
              </Text>
            ) : null}
            {consentements.data?.optOutNotice ? (
              <Text preset="caption" color={COLORS.slateGray} style={styles.lineHeight}>{consentements.data.optOutNotice}</Text>
            ) : null}
            <View style={styles.silence}>
              <Ionicons name="moon-outline" size={16} color={COLORS.slateGray} />
              <Text preset="caption" color={COLORS.slateGray} style={styles.flex}>
                {silence
                  ? silence.enabled
                    ? `${fr ? 'Heures silencieuses' : 'Quiet hours'} : ${silence.start} – ${silence.end} (${fr ? 'votre fuseau' : 'your time zone'}). ${fr ? 'Aucune alerte SMS n’est envoyée pendant cette plage.' : 'No SMS alert is sent during this window.'}`
                    : fr ? 'Heures silencieuses désactivées sur ce serveur.' : 'Quiet hours disabled on this server.'
                  : fr ? 'Heures silencieuses : chargement…' : 'Quiet hours: loading…'}
              </Text>
            </View>
          </Card>

          {/* ── Types × canaux ── */}
          {preferences.isLoading ? (
            <LoadingState count={2} height={90} />
          ) : preferences.isError ? (
            <ErrorState error={preferences.error} onRetry={() => void preferences.refetch()} />
          ) : (
            <>
              {TYPES.map(({ type, fr: libFr, en: libEn }) => (
                <Card key={type} tone="white" style={styles.card}>
                  <Text preset="bodyMedium" color={COLORS.textPrimary}>{fr ? libFr : libEn}</Text>
                  {CHANNELS.map((channel) => (
                    <View key={`${type}-${channel}`} style={styles.ligne}>
                      <Text preset="caption" color={COLORS.slateGray} style={styles.flex}>
                        {fr ? LIBELLE_CANAL[channel].fr : LIBELLE_CANAL[channel].en}
                        {channel === 'SMS' && !accorde ? (fr ? ' (consentement requis)' : ' (consent required)') : ''}
                      </Text>
                      <Switch
                        value={draft[`${type}::${channel}`] === true}
                        onValueChange={() => {
                          setSaved(false);
                          setDraft((c) => ({ ...c, [`${type}::${channel}`]: !c[`${type}::${channel}`] }));
                        }}
                        trackColor={{ false: COLORS.lightBorder, true: COLORS.livingGreen }}
                        thumbColor={COLORS.pureWhite}
                        accessibilityLabel={`${fr ? libFr : libEn} ${LIBELLE_CANAL[channel].fr}`}
                      />
                    </View>
                  ))}
                </Card>
              ))}
              {save.isError ? <ErrorState error={save.error} showRequestId /> : null}
              {saved ? (
                <Text preset="caption" color={COLORS.success}>{fr ? 'Préférences enregistrées.' : 'Preferences saved.'}</Text>
              ) : null}
              <Button
                label={fr ? 'Enregistrer les préférences' : 'Save preferences'}
                onPress={() => save.mutate()}
                variant="primary"
                fullWidth
                loading={save.isPending}
              />
            </>
          )}
        </AuthGate>
      </Section>
    </Screen>
  );
}

const styles = StyleSheet.create({
  section: { paddingTop: SPACING.sm, paddingBottom: SPACING.xxl, gap: SPACING.md },
  lineHeight: { lineHeight: 18 },
  card: { gap: SPACING.sm },
  ligne: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  flex: { flex: 1 },
  silence: { flexDirection: 'row', gap: SPACING.xs, alignItems: 'flex-start', padding: SPACING.sm, borderRadius: RADIUS.md, backgroundColor: '#E5EFE5' },
});
