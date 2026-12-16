import { useEffect, useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';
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
import { notificationApi, pushDevicesApi } from '@/services/api/endpoints';
import { useAuthStore } from '@/store/auth';
import type { NotificationChannel } from '@/services/api/types';
import { queryKeys } from '@/services/query';
import { COLORS } from '@/theme/colors';
import { SPACING } from '@/theme/space';
import { useI18n } from '@/i18n';

/**
 * Canaux réglables ici : dans l'app et Push. Le SMS sortant a été retiré de
 * COMP-05 (décision du fondateur, 2026-12-16 : il relève de COMP-06 / CORE-INT-01).
 */
const CHANNELS: NotificationChannel[] = ['IN_APP', 'PUSH'];

/** Types émis par les modules de communication (serveur : `message.received` ≡ `message.new`). */
const TYPES = [
  { type: 'message.new', fr: 'Nouveaux messages', en: 'New messages' },
  { type: 'call.incoming', fr: 'Appels audio entrants', en: 'Incoming audio calls' },
  { type: 'call.missed', fr: 'Appels manqués', en: 'Missed calls' },
] as const;

const LIBELLE_CANAL: Record<NotificationChannel, { fr: string; en: string }> = {
  IN_APP: { fr: 'Dans l’app', en: 'In app' },
  PUSH: { fr: 'Push', en: 'Push' },
  EMAIL: { fr: 'E-mail', en: 'E-mail' },
};

/**
 * Préférences de communication : appareils Push et types × canaux.
 * Les heures de silence se règlent dans l'onglet Profil (`/comm-profile`).
 */
export default function NotificationPreferences() {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const queryClient = useQueryClient();
  const isAuthenticated = useAuthStore((state) => state.status === 'authenticated');
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [saved, setSaved] = useState(false);

  const preferences = useQuery({
    queryKey: queryKeys.notifications.preferences,
    queryFn: () => notificationApi.preferences().then((r) => r.data),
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
        next[`${type}::${channel}`] = row ? row.enabled : preferences.data.default.enabled;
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

  const retirerAppareil = useMutation({
    mutationFn: (id: string) => pushDevicesApi.remove(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['me', 'push-devices'] }),
  });

  return (
    <Screen background={COLORS.naturalWhite}>
      <AppHeader title={fr ? 'Préférences' : 'Preferences'} subtitle={fr ? 'Push et types de notification' : 'Push and notification types'} />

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
  card: { gap: SPACING.sm },
  ligne: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  flex: { flex: 1 },
});
