import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

import { CallOverlay } from '@/features/calls/CallOverlay';
import { BandeauHorsLigne } from '@/components/layout/BandeauHorsLigne';
import { BarreOnglets } from '@/components/layout/BarreOnglets';
import { barreMasquee, HAUTEUR_BARRE } from '@/lib/barreOnglets';
import { useI18n } from '@/i18n';
import { ESPACE_COMMUNICATION, filtrerCommunication, type GroupeEspace } from '@/lib/space-nav';
import { changerOrganisationActive, organisationActiveValide } from '@/services/organisationActive';
import { useAuthStore } from '@/store/auth';
import { Header } from './Header';

/**
 * Coquille de l'application de communication — ACCÈS OUVERT.
 *
 * Aucune garde de connexion, aucune redirection vers `/auth/login` : les
 * écrans Messages, Appels audio, Notifications et Préférences s'ouvrent
 * directement. Si le serveur ne fournit pas de contexte utilisateur (`GET /me`
 * en échec), un bandeau l'explique et les écrans affichent leur propre état.
 *
 * `CallOverlay` est rendu ici pour TOUTES les pages : sans lui, un appel
 * audio entrant sonnait côté serveur sans jamais s'afficher (il était importé
 * mais jamais monté).
 *
 * Navigation (directive UI/UX) : plus de barre latérale ni de tiroir. La barre
 * d'onglets basse (BarreOnglets) sert sur tous les écrans ; l'icône ⚙ de
 * l'en-tête ouvre les Paramètres, qui reprennent les fonctions de l'ancien menu.
 */
interface AppLayoutProps {
  children: ReactNode;
}

function trouverLibelleActif(groupes: GroupeEspace[], pathname: string): string | null {
  let meilleur: { to: string; label: string } | null = null;
  for (const groupe of groupes) {
    for (const item of groupe.items) {
      if (pathname === item.to || pathname.startsWith(`${item.to}/`)) {
        if (!meilleur || item.to.length > meilleur.to.length) meilleur = { to: item.to, label: item.label };
      }
    }
  }
  return meilleur?.label ?? null;
}

function BandeauIdentite() {
  const status = useAuthStore((state) => state.status);
  const error = useAuthStore((state) => state.error);
  const init = useAuthStore((state) => state.init);
  if (status !== 'anonymous') return null;
  return (
    <div role="status" className="border-b border-bordure bg-fond px-4 py-3 text-[13px] text-texte lg:px-6">
      <strong>Contexte utilisateur indisponible.</strong>{' '}
      L’API n’a pas pu identifier l’utilisateur ({error ?? 'raison inconnue'}). En développement local, démarre l’API avec
      {' '}<code>DEV_OPEN_ACCESS=true</code> et <code>DEV_USER_ID</code> (ou renseigne <code>VITE_DEV_USER_ID</code>).
      {' '}
      <button type="button" className="font-semibold text-secondaire underline" onClick={() => void init()}>
        Réessayer
      </button>
    </div>
  );
}

export function AppLayout({ children }: AppLayoutProps) {
  const { t } = useI18n();
  const location = useLocation();
  const permissions = useAuthStore((state) => state.permissions);
  const user = useAuthStore((state) => state.user);

  // Audit W-H2 — une organisation mémorisée qui n'appartient pas au compte est ignorée (et effacée).
  const [orgActive, setOrgActive] = useState<string>(
    () => organisationActiveValide(user?.organizations) ?? user?.organizations?.[0]?.id ?? '',
  );
  useEffect(() => {
    const memorisee = organisationActiveValide(user?.organizations);
    if (memorisee) setOrgActive(memorisee);
    else if (user?.organizations?.[0]?.id) setOrgActive(user.organizations[0].id);
  }, [user]);

  const changerOrganisation = (orgId: string) => {
    setOrgActive(orgId);
    changerOrganisationActive(orgId || null);
  };

  // `t` : les libellés (getters) sont relus après une bascule de langue.
  const groupes: GroupeEspace[] = useMemo(
    () => filtrerCommunication(ESPACE_COMMUNICATION.groupes, permissions),
    [permissions, t],
  );
  const libellePage = useMemo(() => trouverLibelleActif(groupes, location.pathname), [groupes, location.pathname]);

  const barreVisible = !barreMasquee(location.pathname);

  return (
    <div className="flex min-h-screen bg-fond">
      <div className="flex min-w-0 flex-1 flex-col bg-fond">
        <Header
          titre={ESPACE_COMMUNICATION.titre}
          sousTitre={libellePage}
          groupes={groupes}
          orgActive={orgActive}
          onChangerOrganisation={changerOrganisation}
        />
        <BandeauIdentite />
        <BandeauHorsLigne />
        {/* Réserve la hauteur de la barre d'onglets basse (4 onglets) sur tous les écrans. */}
        <main className="flex-1 pb-8" style={barreVisible ? { paddingBottom: `calc(${HAUTEUR_BARRE + 24}px + env(safe-area-inset-bottom))` } : undefined}>
          <div key={location.pathname} className="page-enter">{children}</div>
        </main>
      </div>

      <BarreOnglets />

      {/* Appel audio entrant / en cours : visible sur toutes les pages. */}
      <CallOverlay />
    </div>
  );
}
