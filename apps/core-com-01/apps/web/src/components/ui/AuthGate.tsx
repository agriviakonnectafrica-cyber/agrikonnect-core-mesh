import type { ReactNode } from 'react';

import { Button, Card, LoadingState, Section, Text } from './index';
import { COLORS } from '@/theme';
import { useAuthStore } from '@/store/auth';

/**
 * Garde d'affichage — ACCÈS OUVERT, SANS ÉCRAN DE CONNEXION.
 *
 * Ce composant ne redirige jamais vers `/auth/login` et ne propose ni
 * connexion ni inscription (modules V1 retirés). Il distingue seulement :
 *   - contexte utilisateur en cours de résolution (`GET /me`) → chargement ;
 *   - contexte indisponible → explication et bouton « Réessayer » ;
 *   - contexte disponible → contenu.
 * Le contrôle d'accès réel reste côté serveur (authentifier + RBAC V1).
 */
export interface AuthGateProps {
  isAuthenticated: boolean;
  title: string;
  description?: string;
  icon?: string;
  children: ReactNode;
}

export function AuthGate({ isAuthenticated, title, description, icon, children }: AuthGateProps) {
  const status = useAuthStore((state) => state.status);
  const error = useAuthStore((state) => state.error);
  const init = useAuthStore((state) => state.init);
  if (isAuthenticated) return <>{children}</>;

  if (status === 'booting') {
    return (
      <Section style={{ padding: 48 }}>
        <LoadingState count={2} height={120} />
      </Section>
    );
  }

  return (
    <Section style={{ minHeight: 'calc(100vh - 200px)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <Card tone="white" style={{ textAlign: 'center', padding: 48, maxWidth: 560 }}>
        {icon ? <div style={{ fontSize: 48, marginBottom: 16 }}>{icon}</div> : null}
        <Text preset="h2" style={{ marginBottom: 12 }}>
          {title}
        </Text>
        {description ? (
          <Text preset="bodyMd" color={COLORS.slateGray} style={{ marginBottom: 16 }}>
            {description}
          </Text>
        ) : null}
        <Text preset="bodyMd" color={COLORS.slateGray} style={{ marginBottom: 24 }}>
          Contexte utilisateur indisponible{error ? ` : ${error}` : ''}. En local, démarre l’API avec DEV_OPEN_ACCESS=true et
          DEV_USER_ID, ou renseigne VITE_DEV_USER_ID.
        </Text>
        <Button label="Réessayer" variant="primary" onClick={() => void init()} />
      </Card>
    </Section>
  );
}
