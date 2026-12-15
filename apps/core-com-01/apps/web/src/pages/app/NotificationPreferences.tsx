import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { AuthGate, Button, Card, ErrorState, LoadingState, Section, Text } from '@/components/ui';
import { formatRelative } from '@/lib/format';
import { etatConsentementSms } from '@/lib/phone';
import { notificationApi, pushDevicesApi, smsApi } from '@/services/endpoints';
import type { NotificationChannel } from '@/services/types';
import { queryKeys } from '@/services/query';
import { useAuthStore } from '@/store/auth';
import { useI18n } from '@/i18n';
import { COLORS } from '@/theme';

/** Canaux réglables ; le SMS est un OPT-IN qui exige aussi le consentement. Parité Mobile. */
const CANAUX: NotificationChannel[] = ['IN_APP', 'PUSH', 'SMS'];

/** Types émis par les modules de communication (serveur : `message.received` ≡ `message.new`). */
const TYPES = [
  { type: 'message.new', fr: 'Nouveaux messages', en: 'New messages' },
  { type: 'call.incoming', fr: 'Appels audio entrants', en: 'Incoming audio calls' },
  { type: 'call.missed', fr: 'Appels manqués', en: 'Missed calls' },
] as const;

const LIBELLE_CANAL: Record<NotificationChannel, { fr: string; en: string }> = {
  IN_APP: { fr: 'Dans l’app', en: 'In app' },
  PUSH: { fr: 'Push (mobile)', en: 'Push (mobile)' },
  SMS: { fr: 'SMS', en: 'SMS' },
  EMAIL: { fr: 'E-mail', en: 'E-mail' },
};

const CLE_APPAREILS = ['me', 'push-devices'] as const;

export default function NotificationPreferences() {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const queryClient = useQueryClient();
  const isAuthenticated = useAuthStore((state) => state.status === 'authenticated');
  const telephone = useAuthStore((state) => state.user?.phone ?? null);
  const [draft, setDraft] = useState<Record<string, boolean>>({});
  const [enregistre, setEnregistre] = useState(false);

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
        next[`${type}::${canal}`] = ligne ? ligne.enabled : canal === 'SMS' ? false : preferences.data.default.enabled;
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

  const usage = reglagesSms.data?.alertPurpose ?? 'ALERT';
  const accorde = (consentements.data?.items ?? []).some((c) => c.purpose === usage && c.status === 'GRANTED');
  const { canGrant, canAct } = etatConsentementSms(telephone, accorde);
  const basculerConsentement = useMutation({
    mutationFn: () => (accorde ? smsApi.withdraw(usage) : smsApi.grant(usage)),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.sms.all }),
  });

  const retirerAppareil = useMutation({
    mutationFn: (id: string) => pushDevicesApi.remove(id),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: CLE_APPAREILS }),
  });

  const silence = reglagesSms.data?.quietHours;
  const ligne = { display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' as const };

  return (
    <Section>
      <AuthGate isAuthenticated={isAuthenticated} title={fr ? 'Préférences' : 'Preferences'} icon="🔔">
        <div style={{ maxWidth: 820, display: 'grid', gap: 16 }}>
          <div>
            <Text preset="h1" style={{ marginBottom: 8 }}>{fr ? 'Préférences de communication' : 'Communication preferences'}</Text>
            <Text preset="bodyMd" color={COLORS.slateGray}>
              {fr ? 'Appareils push, consentement SMS, heures silencieuses et canal de chaque notification.' : 'Push devices, SMS consent, quiet hours and channel of each notification.'}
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

          {/* ── Consentement SMS (opt-in) et heures silencieuses ── */}
          <Card tone="white">
            <div style={ligne}>
              <div>
                <Text preset="h3">{fr ? 'Recevoir des SMS' : 'Receive SMS'}</Text>
                <Text preset="caption" color={COLORS.slateGray}>
                  {telephone ? `${fr ? 'Numéro' : 'Number'} : ${telephone}` : fr ? 'Aucun numéro de téléphone sur votre profil.' : 'No phone number on your profile.'}
                </Text>
              </div>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: canAct ? 'pointer' : 'not-allowed' }}>
                <input
                  type="checkbox"
                  role="switch"
                  aria-label={fr ? 'Consentement SMS' : 'SMS consent'}
                  checked={accorde}
                  disabled={!canAct || basculerConsentement.isPending || consentements.isLoading}
                  onChange={() => basculerConsentement.mutate()}
                />
                {accorde ? (fr ? 'Activé' : 'On') : fr ? 'Désactivé' : 'Off'}
              </label>
            </div>
            {!canGrant && !accorde ? (
              <Text preset="caption" color={COLORS.warning} style={{ marginTop: 8 }}>
                {fr ? 'Un numéro au format international (+243…) est nécessaire pour activer les SMS.' : 'An international number (+243…) is required to enable SMS.'}
              </Text>
            ) : null}
            {basculerConsentement.error ? <ErrorState error={basculerConsentement.error} /> : null}
            {consentements.data?.optOutNotice ? (
              <Text preset="caption" color={COLORS.slateGray} style={{ marginTop: 8, lineHeight: 1.6 }}>{consentements.data.optOutNotice}</Text>
            ) : null}
            <Text preset="caption" color={COLORS.slateGray} style={{ marginTop: 12 }}>
              🌙{' '}
              {silence
                ? silence.enabled
                  ? `${fr ? 'Heures silencieuses' : 'Quiet hours'} : ${silence.start} – ${silence.end} (${fr ? 'votre fuseau' : 'your time zone'}). ${fr ? 'Aucune alerte SMS n’est envoyée pendant cette plage.' : 'No SMS alert is sent during this window.'}`
                  : fr ? 'Heures silencieuses désactivées sur ce serveur.' : 'Quiet hours disabled on this server.'
                : fr ? 'Heures silencieuses : chargement…' : 'Quiet hours: loading…'}
            </Text>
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
                          {canal === 'SMS' && !accorde ? (fr ? ' (consentement requis)' : ' (consent required)') : ''}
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
