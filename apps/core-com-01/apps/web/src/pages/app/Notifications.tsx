import { useState } from 'react';
import { motion } from 'framer-motion';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { AuthGate, Button, Card, Chip, EmptyState, ErrorState, LoadingState, Section, Text } from '@/components/ui';
import { notificationApi } from '@/services/endpoints';
import { queryKeys } from '@/services/query';
import { useAuthStore } from '@/store/auth';
import { formatRelative } from '@/lib/format';
import { useI18n } from '@/i18n';
import { COLORS, DURATION, EASE } from '@/theme';

/** Lien d'action interne d'une notification (`payload.link`) — même règle que le Mobile (`lienInterne`). */
const lienInterne = (lien: unknown): string | null =>
  typeof lien === 'string' && /^\/(?!\/)[A-Za-z0-9/_-]*$/.test(lien) ? lien : null;

export default function Notifications() {
  const { t } = useI18n();
  const { locale } = useI18n();
  const queryClient = useQueryClient();
  const isAuthenticated = useAuthStore((state) => state.status === 'authenticated');
  const [filtre, setFiltre] = useState<'all' | 'unread'>('all');

  const notifications = useQuery({
    queryKey: queryKeys.notifications.list({ filtre }),
    queryFn: () => notificationApi.list({ limit: 50, unread: filtre === 'unread' || undefined }).then((result) => result.data),
    enabled: isAuthenticated,
  });

  // Toutes les listes (filtres) et la pastille sont invalidées ensemble.
  const invalider = () => void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });

  const readAll = useMutation({
    mutationFn: () => notificationApi.readAll(),
    onSuccess: invalider,
  });

  const read = useMutation({
    mutationFn: (id: string) => notificationApi.read(id),
    onSuccess: invalider,
  });

  const items = notifications.data?.items ?? [];
  const unreadCount = notifications.data?.unreadCount ?? 0;

  return (
    <Section>
      <AuthGate
        isAuthenticated={isAuthenticated}
        title={t('ui.notifications')}
        description={t('ui.connectezVousPourConsulterVosAlertes')}
        icon="🔔"
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, marginBottom: 32, flexWrap: 'wrap' }}>
          <div>
            <Text preset="h1" style={{ marginBottom: 8 }}>{t('ui.notifications')}</Text>
            <Text preset="bodyMd" color={COLORS.slateGray}>
              {unreadCount > 0 ? t(unreadCount > 1 ? 'ui.unreadCountOther' : 'ui.unreadCountOne', { unreadCount }) : t('ui.toutEstAJour')}
            </Text>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <div role="tablist" aria-label={locale === 'en' ? 'Filter' : 'Filtrer'} style={{ display: 'flex', gap: 4 }}>
              {(['all', 'unread'] as const).map((cle) => (
                <Button
                  key={cle}
                  role="tab"
                  aria-selected={filtre === cle}
                  label={cle === 'all' ? (locale === 'en' ? 'All' : 'Toutes') : locale === 'en' ? 'Unread' : 'Non lues'}
                  variant={filtre === cle ? 'primary' : 'ghost'}
                  size="sm"
                  onClick={() => setFiltre(cle)}
                />
              ))}
            </div>
            <Link to="/notifications/preferences" style={{ textDecoration: 'none' }}>
              <Button label={locale === 'en' ? 'Preferences' : 'Préférences'} variant="outline" size="sm" type="button" />
            </Link>
            {unreadCount > 0 ? (
              <Button label={t('ui.toutMarquerCommeLu')} onClick={() => readAll.mutate()} variant="outline" size="sm" loading={readAll.isPending} />
            ) : null}
          </div>
        </div>

        {notifications.isLoading ? (
          <LoadingState count={3} height={80} />
        ) : notifications.isError ? (
          <ErrorState error={notifications.error} onRetry={() => void notifications.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState title={t('ui.aucuneNotification')} description={t('ui.vosAlertesApparaitrontIci')} icon="🔔" />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {items.map((item, index) => (
              <motion.div
                key={item.id}
                initial={{ opacity: 0, y: 12 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ duration: DURATION.base / 1000, delay: index * 0.03, ease: EASE.out }}
              >
                <Card tone={item.readAt ? 'white' : 'pale'} style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
                      <Text preset="bodyMd" color={COLORS.textPrimary} style={{ fontWeight: item.readAt ? 400 : 600 }}>
                        {item.title}
                      </Text>
                      {!item.readAt ? <Chip label={t('ui.nouveau_cafe5')} tone="forest" size="sm" /> : null}
                      <Chip label={item.type} tone="neutral" size="sm" />
                    </div>
                    {item.body ? (
                      <Text preset="caption" color={COLORS.slateGray} style={{ lineHeight: 1.6, marginBottom: 6, whiteSpace: 'pre-line' }}>
                        {item.body}
                      </Text>
                    ) : null}
                    <Text preset="caption" color={COLORS.slateGray}>
                      {formatRelative(item.createdAt, locale)}
                    </Text>
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    {lienInterne(item.payload?.link) ? (
                      <Link to={lienInterne(item.payload?.link)!} onClick={() => { if (!item.readAt) read.mutate(item.id); }} style={{ textDecoration: 'none' }}>
                        <Button label={`${t('ui.ouvrir')} →`} variant="outline" size="sm" type="button" />
                      </Link>
                    ) : null}
                    {!item.readAt ? (
                      <Button label={t('ui.marquerLu')} onClick={() => read.mutate(item.id)} variant="ghost" size="sm" loading={read.isPending && read.variables === item.id} />
                    ) : null}
                  </div>
                </Card>
              </motion.div>
            ))}
          </div>
        )}
      </AuthGate>
    </Section>
  );
}
