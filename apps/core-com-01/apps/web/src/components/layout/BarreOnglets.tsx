import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';

import { Puce } from '@/design-system';
import { useI18n } from '@/i18n';
import { HAUTEUR_BARRE, ONGLETS_BARRE, barreMasquee, ongletActif, texteBadge, type CleOnglet } from '@/lib/barreOnglets';
import { messagingApi, statusApi } from '@/services/endpoints';
import { queryKeys } from '@/services/query';
import { selectIsAuthenticated, useAuthStore } from '@/store/auth';
import { COMM } from '@/theme';

/**
 * Barre basse Web — 4 onglets : Discussions, Statuts,
 * Appels audio, Profil de communication — sur TOUS les écrans (plus de barre
 * latérale ; les autres fonctions sont dans les Paramètres ⚙ de l'en-tête). Fixée en bas, avec zone de sécurité iOS ; le
 * contenu réserve sa hauteur (AppLayout) pour ne jamais passer dessous.
 */
export function BarreOnglets() {
  const { pathname } = useLocation();
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const authentifie = useAuthStore(selectIsAuthenticated);
  const conversations = useQuery({
    queryKey: queryKeys.messaging.conversations,
    queryFn: () => messagingApi.conversations({ limit: 80 }).then((r) => r.data),
    enabled: authentifie,
    refetchInterval: 15_000,
  });
  const statuts = useQuery({
    queryKey: queryKeys.statuses,
    queryFn: () => statusApi.list().then((r) => r.data),
    enabled: authentifie,
    refetchInterval: 60_000,
  });
  if (barreMasquee(pathname)) return null;

  const donnees = conversations.data as { totalUnread?: number } | undefined;
  const badges: Partial<Record<CleOnglet, number>> = { discussions: donnees?.totalUnread ?? 0, statuts: statuts.data?.recent.length ?? 0 };
  const actif = ongletActif(pathname);

  return (
    <nav
      aria-label={fr ? 'Navigation principale' : 'Main navigation'}
      className="fixed inset-x-0 bottom-0 z-40 border-t"
      style={{ background: COMM.surface, borderColor: COMM.separateur, paddingBottom: 'env(safe-area-inset-bottom)', boxShadow: `0 -1px 10px ${COMM.ombre}` }}
    >
      <ul className="mx-auto flex max-w-[560px] pt-1.5" style={{ height: HAUTEUR_BARRE }}>
        {ONGLETS_BARRE.map((o) => {
          const selectionne = actif === o.cle;
          const badge = texteBadge(badges[o.cle]);
          const libelle = fr ? o.libelle.fr : o.libelle.en;
          // Statuts : simple point ; Discussions : compteur de non-lus.
          const point = o.cle === 'statuts' && Boolean(badge);
          return (
            <li key={o.cle} className="flex-1">
              <Link
                to={o.route}
                aria-current={selectionne ? 'page' : undefined}
                aria-label={badge ? `${libelle}, ${badge}` : libelle}
                className="group flex h-full flex-col items-center justify-start gap-[3px] text-[12px] leading-[15px] focus-visible:outline-none"
                style={{ color: selectionne ? COMM.texte : COMM.texteSecondaire, fontWeight: selectionne ? 700 : 500, textDecoration: 'none' }}
              >
                {/* Pastille arrondie derrière l'icône active (style messagerie moderne). */}
                <span
                  className="relative flex h-8 w-[60px] items-center justify-center rounded-full transition-colors duration-200 group-hover:bg-[var(--comm-blanc-naturel)] group-focus-visible:ring-2 group-focus-visible:ring-[var(--comm-sauge)] motion-reduce:transition-none"
                  style={selectionne ? { background: COMM.surfaceDouce, border: '1px solid #CFE0CE', color: COMM.accent } : undefined}
                >
                  <Puce nom={o.icone} taille={22} />
                  {badge && !point ? (
                    <span
                      className="absolute -top-[3px] right-[6px] min-w-[19px] rounded-full px-[5px] text-center text-[10px] font-bold leading-[15px]"
                      style={{ background: COMM.action, color: COMM.surAction, border: `2px solid ${COMM.surface}` }}
                    >
                      {badge}
                    </span>
                  ) : null}
                  {point ? (
                    <span className="absolute right-[14px] top-[3px] h-[9px] w-[9px] rounded-full" style={{ background: COMM.action, border: `1.5px solid ${COMM.surface}` }} />
                  ) : null}
                </span>
                {libelle}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
