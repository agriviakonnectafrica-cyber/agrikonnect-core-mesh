import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { AuthGate, Button, Card, ErrorState, LoadingState, Section, Text } from '@/components/ui';
import { formatRelative } from '@/lib/format';
import { notificationApi, pushDevicesApi } from '@/services/endpoints';
import type { NotificationChannel } from '@/services/types';
import { queryKeys } from '@/services/query';
import { useAuthStore } from '@/store/auth';
import { useI18n } from '@/i18n';
import { COLORS } from '@/theme';

/**
 * Canaux réglables : dans l'app et Push. Parité Mobile. Le SMS sortant a été
 * retiré de COMP-05 (décision du fondateur, 2026-12-16 : il relève de
 * COMP-06 / CORE-INT-01). Les heures de silence se règlent dans le Profil.
 */
const CANAUX: NotificationChannel[] = ['IN_APP', 'PUSH'];

/** Types émis par les modules de communication (serveur : `message.received` ≡ `message.new`). */
const TYPES = [
  { type: 'message.new', fr: 'Nouveaux messages', en: 'New messages' },
  { type: 'call.incoming', fr: 'Appels audio entrants', en: 'Incoming audio calls' },
  { type: 'call.missed', fr: 'Appels manqués', en: 'Missed calls' },
] as const;

const LIBELLE_CANAL: Record<NotificationChannel, { fr: string; en: string }> = {
  IN_APP: { fr: 'Dans l’app', en: 'In app' },
  PUSH: { fr: 'Push (mobile)', en: 'Push (mobile)' },
  EMAIL: { fr: 'E-mail', en: 'E-mail' },
};

const CLE_APPAREILS = ['me', 'push-devices'] as const;

export default function NotificationPreferences() {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const queryClient = useQueryClient();
  const isAuthenticated = useAuthStore((state) => state.status === 'authenticated');
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [enregistre, setEnregistre] = useState(false);

  const preferences = useQuery({
    queryKey: queryKeys.notifications.preferences,
    queryFn: () => notificationApi.preferences().then((r) => r.data),
    enabled: isAuthenticated,
  });
  const appareils = useQuery({
    queryKey: CLE_APPAREILS,
    queryFn: () => pushDevicesApi.list().then((r) => r.data),
    enabled: isAuthenticated,
  });

  useEffect(() => {
    if (!preferences.data) return;
    const next: Record<string, boolean> = {};
    for (const { type } of TYPES) {
      for (const canal of CANAUX) {
        const ligne = preferences.data.preferences.find((p) => p.type === type && p.channel === canal);
        next[`${type}::${canal}`] = ligne ? ligne.enabled : preferences.data.default.enabled;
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
      setEnregistre(true);
      void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
    },
  });

  const retirerAppareil = useMutation({
    mutationFn: (id: string) => pushDevicesApi.remove(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: CLE_APPAREILS }),
  });

  const ligne = { display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' as const };

  return (
    <Section>
      <AuthGate isAuthenticated={isAuthenticated} title={fr ? 'Préférences' : 'Preferences'} icon="🔔">
        <div style={{ maxWidth: 820, display: 'grid', gap: 16 }}>
          <div>
            <Text preset="h1" style={{ marginBottom: 8 }}>{fr ? 'Préférences de communication' : 'Communication preferences'}</Text>
            <Text preset="bodyMd" color={COLORS.slateGray}>
              {fr ? 'Appareils push et canal de chaque notification. Les heures de silence se règlent dans le Profil.' : 'Push devices and channel of each notification. Quiet hours are set in the Profile.'}
            </Text>
          </div>

          {/* ── Appareils push enregistrés (application mobile) ── */}
          <Card tone="white">
            <Text preset="h3" style={{ marginBottom: 12 }}>{fr ? 'Appareils push enregistrés' : 'Registered push devices'}</Text>
            {appareils.isLoading ? <LoadingState count={1} height={48} /> : null}
            {appareils.isError ? <ErrorState error={appareils.error} onRetry={() => void appareils.refetch()} /> : null}
            {appareils.data?.length === 0 ? (
              <Text preset="caption" color={COLORS.slateGray}>
                {fr ? 'Aucun appareil : ouvrez l’application mobile et autorisez les notifications.' : 'No device: open the mobile app and allow notifications.'}
              </Text>
            ) : null}
            <div style={{ display: 'grid', gap: 8 }}>
              {(appareils.data ?? []).map((a) => (
                <div key={a.id} style={ligne}>
                  <div>
                    <Text preset="bodyMd" color={COLORS.textPrimary}>
                      📱 {a.platform} · {a.provider === 'APNS_VOIP' ? (fr ? 'appels (VoIP)' : 'calls (VoIP)') : a.provider} · …{a.tokenSuffix}
                    </Text>
                    <Text preset="caption" color={COLORS.slateGray}>
                      {a.appVersion ? `v${a.appVersion} · ` : ''}{a.lastSeenAt ? formatRelative(a.lastSeenAt, locale) : ''}
                    </Text>
                  </div>
                  <Button
                    label={fr ? 'Retirer' : 'Remove'}
                    variant="ghost"
                    size="sm"
                    loading={retirerAppareil.isPending && retirerAppareil.variables === a.id}
                    onClick={() => retirerAppareil.mutate(a.id)}
                  />
                </div>
              ))}
            </div>
          </Card>

          {/* ── Types × canaux ── */}
          {preferences.isLoading ? (
            <LoadingState count={3} height={80} />
          ) : preferences.isError ? (
            <ErrorState error={preferences.error} onRetry={() => void preferences.refetch()} />
          ) : (
            <div style={{ display: 'grid', gap: 12 }}>
              {TYPES.map(({ type, fr: libFr, en: libEn }) => (
                <Card key={type} tone="white">
                  <Text preset="h3" style={{ marginBottom: 12 }}>{fr ? libFr : libEn}</Text>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12 }}>
                    {CANAUX.map((canal) => {
                      const key = `${type}::${canal}`;
                      return (
                        <label key={canal} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          <input
                            type="checkbox"
                            checked={draft[key] === true}
                            onChange={() => {
                              setEnregistre(false);
                              setDraft((current) => ({ ...current, [key]: !current[key] }));
                            }}
                          />
                          {fr ? LIBELLE_CANAL[canal].fr : LIBELLE_CANAL[canal].en}
                        </label>
                      );
                    })}
                  </div>
                </Card>
              ))}
              {save.error ? <ErrorState error={save.error} /> : null}
              {enregistre ? <Text preset="caption" color={COLORS.success}>{fr ? 'Préférences enregistrées.' : 'Preferences saved.'}</Text> : null}
              <Button label={fr ? 'Enregistrer les préférences' : 'Save preferences'} loading={save.isPending} onClick={() => save.mutate()} />
            </div>
          )}
        </div>
      </AuthGate>
    </Section>
  );
}
