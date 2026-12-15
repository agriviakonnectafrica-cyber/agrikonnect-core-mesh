import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { IconeCloche } from '@/components/Icons';
import { LanguageSwitcher } from '@/components/ui/LanguageSwitcher';
import { Puce } from '@/design-system';
import { URL_RETOUR_ESPACE } from '@/lib/config';
import type { GroupeEspace } from '@/lib/space-nav';
import { COMM } from '@/theme';
import { useI18n } from '@/i18n';
import { useAuthStore } from '@/store/auth';

/**
 * Barre supérieure de l'application de communication.
 *
 * Aucun lien de connexion, d'inscription, de profil ni de site public : ces
 * écrans appartiennent aux modules V1 retirés. On y trouve le titre de la
 * page, la langue, l'organisation active (si le compte en a plusieurs),
 * l'accès aux notifications et l'icône ⚙ Paramètres. Plus de barre latérale :
 * la navigation principale est la barre d'onglets basse, et les Paramètres
 * reprennent toutes les fonctions de l'ancien menu (lib/space-nav.ts).
 */
export interface HeaderProps {
  titre: string;
  sousTitre?: string | null;
  /** Fonctions proposées dans le panneau Paramètres (déjà filtrées par permissions). */
  groupes: GroupeEspace[];
  orgActive: string;
  onChangerOrganisation: (organisationId: string) => void;
}

const ID_PANNEAU_PARAMETRES = 'ak-parametres';

/** Panneau Paramètres : liste des fonctions, fermé par Échap, clic extérieur ou navigation. */
function BoutonParametres({ groupes }: { groupes: GroupeEspace[] }) {
  const { t } = useI18n();
  const { pathname } = useLocation();
  const [ouvert, setOuvert] = useState(false);
  const zone = useRef<HTMLDivElement | null>(null);

  useEffect(() => setOuvert(false), [pathname]);
  useEffect(() => {
    if (!ouvert) return undefined;
    const surTouche = (e: KeyboardEvent) => { if (e.key === 'Escape') setOuvert(false); };
    const surClic = (e: MouseEvent) => { if (zone.current && !zone.current.contains(e.target as Node)) setOuvert(false); };
    window.addEventListener('keydown', surTouche);
    window.addEventListener('mousedown', surClic);
    return () => {
      window.removeEventListener('keydown', surTouche);
      window.removeEventListener('mousedown', surClic);
    };
  }, [ouvert]);

  const libelle = t('ui.parametres_ef8f0');
  return (
    <div ref={zone} className="relative">
      <button
        type="button"
        aria-label={libelle}
        title={libelle}
        aria-haspopup="menu"
        aria-expanded={ouvert}
        aria-controls={ID_PANNEAU_PARAMETRES}
        onClick={() => setOuvert((v) => !v)}
        className="flex h-[36px] w-[36px] items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--comm-sauge)]"
        style={{ background: ouvert ? COMM.action : COMM.surfaceDouce, color: ouvert ? COMM.surAction : COMM.accent }}
      >
        <Puce nom="reglages" taille={19} />
      </button>
      {ouvert ? (
        <div
          id={ID_PANNEAU_PARAMETRES}
          role="menu"
          aria-label={libelle}
          className="absolute right-0 top-[calc(100%+8px)] z-50 w-[min(300px,calc(100vw-24px))] overflow-hidden rounded-[18px] border"
          style={{ background: COMM.fond, borderColor: COMM.bordure, boxShadow: `0 16px 40px ${COMM.ombre}` }}
        >
          <div className="flex items-center gap-2 px-4 pb-2 pt-3.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-full" style={{ background: COMM.surfaceDouce, color: COMM.accent }}>
              <Puce nom="reglages" taille={16} />
            </span>
            <span className="text-[15px] font-bold" style={{ color: COMM.texte }}>{libelle}</span>
          </div>
          <div className="mx-3 mb-3 overflow-hidden rounded-[14px] border" style={{ background: COMM.surface, borderColor: COMM.bordure }}>
            {groupes.flatMap((g) => g.items).map((item, index) => {
              const actif = pathname === item.to || pathname.startsWith(`${item.to}/`);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  role="menuitem"
                  aria-current={actif ? 'page' : undefined}
                  onClick={() => setOuvert(false)}
                  className="flex min-h-[52px] items-center gap-3 px-3.5 text-[14px] font-medium transition-colors hover:bg-[var(--comm-sauge-claire)] focus-visible:bg-[var(--comm-sauge-claire)] focus-visible:outline-none"
                  style={{
                    color: COMM.texte,
                    textDecoration: 'none',
                    background: actif ? COMM.selection : undefined,
                    borderTop: index > 0 ? `1px solid ${COMM.separateur}` : undefined,
                  }}
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full" style={{ background: COMM.surfaceDouce, color: COMM.accent }}>
                    <Puce nom={item.icone} taille={17} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  <span aria-hidden="true" style={{ color: COMM.texteSecondaire }}>›</span>
                </Link>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function Header({
  titre,
  sousTitre,
  groupes,
  orgActive,
  onChangerOrganisation,
}: HeaderProps) {
  const { t } = useI18n();
  const user = useAuthStore((state) => state.user);
  const devOpenAccess = useAuthStore((state) => state.devOpenAccess);
  const organisations = user?.organizations ?? [];
  const initiales = `${user?.firstName?.[0] ?? ''}${user?.lastName?.[0] ?? ''}`.toUpperCase() || 'AK';

  return (
    <header
      className="sticky top-0 z-40 flex items-center gap-2 border-b border-bordure bg-surface/95 px-3 backdrop-blur-sm sm:gap-3 sm:px-4 lg:px-6"
      style={{ height: 60 }}
    >
      <div className="flex min-w-0 items-center gap-2">
        {/* « ← Espace » : retour vers l'espace métier (affiché seulement si configuré). */}
        {URL_RETOUR_ESPACE ? (
          <a
            href={URL_RETOUR_ESPACE}
            className="shrink-0 rounded-[9px] px-2 py-1 text-[13px] font-semibold text-marque hover:bg-fond focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--comm-sauge)]"
            style={{ textDecoration: 'none' }}
          >
            {t('ui.retourEspace')}
          </a>
        ) : null}
        {sousTitre && sousTitre !== titre ? (
          <>
            <span className="hidden truncate text-[13px] font-medium text-texte-doux sm:inline">{titre}</span>
            <span className="hidden text-xs text-texte-doux sm:inline" aria-hidden="true">/</span>
            <h1 className="truncate text-[16px] font-bold tracking-tight text-texte">{sousTitre}</h1>
          </>
        ) : (
          <h1 className="truncate text-[16px] font-bold tracking-tight text-texte">{titre}</h1>
        )}
      </div>

      <div className="ml-auto flex items-center gap-2">
        <LanguageSwitcher />

        {organisations.length > 1 ? (
          <select
            aria-label={t('ui.organisationActive')}
            value={orgActive}
            onChange={(e) => onChangerOrganisation(e.target.value)}
            className="hidden h-[34px] rounded-[9px] border border-bordure bg-surface px-3 text-xs font-semibold text-texte shadow-2xs md:inline-block"
          >
            {organisations.map((org) => (
              <option key={org.id} value={org.id}>{org.name}</option>
            ))}
          </select>
        ) : null}

        <Link
          to="/app/notifications"
          aria-label={t('ui.notifications')}
          className="relative flex h-[36px] w-[36px] items-center justify-center rounded-full transition-colors hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--comm-sauge)]"
          style={{ textDecoration: 'none', background: COMM.surfaceDouce, color: COMM.accent }}
        >
          <IconeCloche />
        </Link>

        <BoutonParametres groupes={groupes} />

        {user ? (
          <span
            title={`${user.firstName} ${user.lastName}`.trim() || user.email || user.id}
            className="flex h-[34px] items-center gap-2 rounded-[9px] border border-bordure bg-surface px-2.5 text-xs font-semibold text-texte shadow-2xs"
          >
            <span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-marque-clair text-[10.5px] font-bold text-marque">
              {initiales}
            </span>
            <span className="hidden md:inline">{user.firstName || user.email || 'Utilisateur'}</span>
            {devOpenAccess ? (
              <span className="rounded-[5px] bg-fond px-1.5 py-0.5 text-[10px] font-bold uppercase text-texte-doux">dev</span>
            ) : null}
          </span>
        ) : null}
      </div>
    </header>
  );
}
