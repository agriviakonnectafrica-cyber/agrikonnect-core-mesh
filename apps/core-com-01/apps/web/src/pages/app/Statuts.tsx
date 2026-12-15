import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { AuthGate, Button, Card, EmptyState, ErrorState, LoadingState, Section, Text } from '@/components/ui';
import { heureListe, initiales, teinte } from '@/features/messaging/listeConversations';
import {
  COULEURS_FOND,
  DUREE_MAX_NOTE_VOCALE_MS,
  LEGENDE_MAX,
  LIBELLES_POLICES,
  POLICES,
  TEXTE_MAX,
  contactsDepuisConversations,
  dureeAffichage,
  erreurBrouillon,
  estExpire,
  filtrerExpires,
  indexDepart,
  marquerVuLocalement,
  progression,
  tempsRestant,
  type Auteur,
  type ConfidentialiteStatut,
  type GenreStatut,
  type GroupeAuteur,
  type ListeStatuts,
  type PoliceStatut,
  type Statut,
} from '@/features/status/logiqueStatuts';
import { useI18n } from '@/i18n';
import { commProfileApi, messagingApi, statusApi } from '@/services/endpoints';
import { queryKeys } from '@/services/query';
import { selectIsAuthenticated, useAuthStore } from '@/store/auth';
import { COLORS } from '@/theme';

/** Familles CSS des styles de statut texte (mêmes styles que le Mobile). */
const FAMILLE: Record<PoliceStatut, string> = {
  SANS: 'var(--font-body, system-ui), sans-serif',
  SERIF: 'Georgia, "Times New Roman", serif',
  MONO: 'ui-monospace, Menlo, Consolas, monospace',
  MANUSCRITE: '"Segoe Script", "Snell Roundhand", cursive',
};

/**
 * Onglet STATUTS (Web) — statuts éphémères 24 h : « Mon statut »,
 * « Mises à jour récentes », « Vues » ; composition (texte stylé, photo, note
 * vocale ≤ 60 s, légende, audience) ; visionneuse plein écran avec barre de
 * progression ; spectateurs de mes statuts. Le serveur reste seul juge de
 * l'audience et de l'expiration ; l'affichage retire aussi tout expiré.
 */
export default function Statuts() {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const authentifie = useAuthStore(selectIsAuthenticated);
  const requete = useQuery({ queryKey: queryKeys.statuses, queryFn: () => statusApi.list().then((r) => r.data), enabled: authentifie, refetchInterval: 60_000 });
  const [composer, setComposer] = useState(false);
  const [vue, setVue] = useState<{ mine: boolean; userId?: string } | null>(null);
  const [horloge, setHorloge] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setHorloge(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const liste = requete.data ? filtrerExpires(requete.data, horloge) : null;

  return (
    <Section>
      <AuthGate isAuthenticated={authentifie} title={fr ? 'Statuts' : 'Status'} icon="◎">
        <div className="mx-auto flex max-w-[720px] flex-col gap-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <Text preset="h3" color={COLORS.forestGreen}>{fr ? 'Statuts' : 'Status'}</Text>
              <Text preset="bodySm" color={COLORS.slateGray}>{fr ? 'Visibles 24 h par vos contacts, puis supprimés automatiquement.' : 'Visible to your contacts for 24 h, then deleted.'}</Text>
            </div>
            <Button label={fr ? '+ Nouveau statut' : '+ New status'} onClick={() => setComposer(true)} />
          </div>

          <Text preset="overline" color={COLORS.slateGray}>{fr ? 'Mon statut' : 'My status'}</Text>
          <Card tone="white" style={{ padding: 0 }}>
            <LigneAuteur
              auteur={liste?.mine.author ?? { userId: 'moi', organizationId: null, displayName: fr ? 'Moi' : 'Me', avatarUrl: null, mood: null }}
              statuts={liste?.mine.statuses ?? []}
              mien
              sousTitre={liste?.mine.statuses.length
                ? `${liste.mine.statuses.length} ${fr ? 'statut(s) · expire dans' : 'status(es) · expires in'} ${tempsRestant(liste.mine.statuses[0], horloge)}`
                : fr ? 'Cliquez pour partager une mise à jour' : 'Click to share an update'}
              onClick={() => (liste?.mine.statuses.length ? setVue({ mine: true }) : setComposer(true))}
            />
          </Card>

          {requete.isLoading ? <LoadingState count={3} height={64} /> : requete.isError ? (
            <ErrorState error={requete.error} onRetry={() => void requete.refetch()} />
          ) : liste && liste.recent.length + liste.viewed.length === 0 ? (
            <EmptyState icon="◎" title={fr ? 'Aucune mise à jour' : 'No updates'} description={fr ? 'Les statuts de vos contacts de conversation apparaîtront ici pendant 24 h.' : 'Your contacts’ statuses appear here for 24 h.'} />
          ) : liste ? (
            <>
              <Groupes titre={fr ? 'Mises à jour récentes' : 'Recent updates'} groupes={liste.recent} locale={locale} ouvrir={(userId) => setVue({ mine: false, userId })} />
              <Groupes titre={fr ? 'Vues' : 'Viewed'} groupes={liste.viewed} locale={locale} ouvrir={(userId) => setVue({ mine: false, userId })} />
            </>
          ) : null}
        </div>
        {composer ? <Composer fermer={() => setComposer(false)} /> : null}
        {vue && liste ? <Visionneuse liste={liste} cible={vue} fermer={() => setVue(null)} /> : null}
      </AuthGate>
    </Section>
  );
}

function Avatar({ auteur, taille = 48 }: { auteur: Pick<Auteur, 'userId' | 'displayName' | 'avatarUrl'>; taille?: number }) {
  const t = teinte(auteur.userId);
  return auteur.avatarUrl ? (
    <img src={auteur.avatarUrl} alt="" width={taille} height={taille} style={{ width: taille, height: taille, borderRadius: '50%', objectFit: 'cover' }} />
  ) : (
    <span aria-hidden="true" style={{ width: taille, height: taille, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', background: t.fond, color: t.texte, fontWeight: 700 }}>
      {initiales(auteur.displayName)}
    </span>
  );
}

function LigneAuteur({ auteur, statuts, sousTitre, onClick, mien = false }: { auteur: Auteur; statuts: Statut[]; sousTitre: string; onClick: () => void; mien?: boolean }) {
  const nonVu = statuts.some((s) => !s.viewed);
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-[#F4F8F5]" style={{ minHeight: 64, border: 'none', background: 'transparent', cursor: 'pointer' }}>
      <span style={{ padding: 2, borderRadius: '50%', border: `2.5px ${statuts.length > 1 ? 'dashed' : 'solid'} ${statuts.length === 0 ? 'transparent' : mien || !nonVu ? '#E3EAE5' : COLORS.livingGreen}` }}>
        <Avatar auteur={auteur} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold" style={{ color: COLORS.textPrimary }}>{mien ? 'Mon statut' : auteur.displayName}</span>
        <span className="block truncate text-[13px]" style={{ color: COLORS.slateGray }}>{sousTitre}</span>
      </span>
    </button>
  );
}

function Groupes({ titre, groupes, locale, ouvrir }: { titre: string; groupes: GroupeAuteur[]; locale: string; ouvrir: (userId: string) => void }) {
  if (!groupes.length) return null;
  return (
    <div className="flex flex-col gap-2">
      <Text preset="overline" color={COLORS.slateGray}>{titre}</Text>
      <Card tone="white" style={{ padding: 0 }}>
        {groupes.map((g) => (
          <LigneAuteur key={g.author.userId} auteur={g.author} statuts={g.statuses}
            sousTitre={`${heureListe(g.lastAt, locale)}${g.author.mood ? ` · ${g.author.mood}` : ''}`} onClick={() => ouvrir(g.author.userId)} />
        ))}
      </Card>
    </div>
  );
}

/* ───────────────────────── Composition ───────────────────────── */

function Composer({ fermer }: { fermer: () => void }) {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const qc = useQueryClient();
  const [genre, setGenre] = useState<GenreStatut>('TEXT');
  const [texte, setTexte] = useState('');
  const [fond, setFond] = useState(COULEURS_FOND[0]);
  const [police, setPolice] = useState<PoliceStatut>('SANS');
  const [legende, setLegende] = useState('');
  const [fichier, setFichier] = useState<{ blob: Blob; url: string; mime: string; dureeMs?: number } | null>(null);
  const [audience, setAudience] = useState<ConfidentialiteStatut | null>(null);
  const [choisis, setChoisis] = useState<string[] | null>(null);
  const [enregistre, setEnregistre] = useState(false);
  const [duree, setDuree] = useState(0);
  const enregistreur = useRef<MediaRecorder | null>(null);
  const debut = useRef(0);

  const profil = useQuery({ queryKey: queryKeys.commProfile, queryFn: () => commProfileApi.get().then((r) => r.data) });
  const conversations = useQuery({ queryKey: queryKeys.messaging.conversations, queryFn: () => messagingApi.conversations({ limit: 80 }).then((r) => r.data) });
  const contacts = contactsDepuisConversations(((conversations.data as { items?: never[] } | undefined)?.items ?? []) as never[]);
  const confidentialite = audience ?? profil.data?.visibility.statusPrivacy ?? 'ALL_CONTACTS';
  const audienceChoisie = choisis ?? profil.data?.visibility.statusAudienceOrgIds ?? [];

  useEffect(() => () => { if (fichier) URL.revokeObjectURL(fichier.url); }, [fichier]);
  useEffect(() => {
    if (!enregistre) return undefined;
    const t = setInterval(() => {
      const d = Date.now() - debut.current;
      setDuree(d);
      if (d >= DUREE_MAX_NOTE_VOCALE_MS) enregistreur.current?.stop();
    }, 250);
    return () => clearInterval(t);
  }, [enregistre]);

  const enregistrer = async () => {
    if (enregistre) { enregistreur.current?.stop(); return; }
    try {
      const flux = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const r = new MediaRecorder(flux);
      const morceaux: Blob[] = [];
      r.ondataavailable = (e) => morceaux.push(e.data);
      r.onstop = () => {
        flux.getTracks().forEach((p) => p.stop());
        setEnregistre(false);
        const dureeMs = Math.min(Date.now() - debut.current, DUREE_MAX_NOTE_VOCALE_MS);
        const mime = (r.mimeType || 'audio/webm').split(';')[0];
        const blob = new Blob(morceaux, { type: mime });
        if (dureeMs >= 800) setFichier({ blob, url: URL.createObjectURL(blob), mime, dureeMs });
      };
      enregistreur.current = r;
      debut.current = Date.now();
      setDuree(0);
      setFichier(null);
      r.start();
      setEnregistre(true);
    } catch {
      window.alert(fr ? 'Micro indisponible ou refusé.' : 'Microphone unavailable or denied.');
    }
  };

  const brouillon = { kind: genre, text: texte, localUri: fichier?.url ?? null, durationMs: fichier?.dureeMs ?? null, caption: legende, privacy: confidentialite, audienceOrgIds: audienceChoisie };
  const erreur = erreurBrouillon(brouillon);

  const publier = useMutation({
    mutationFn: async () => {
      let media: { mediaKey: string; mediaMimeType: string } | null = null;
      if (genre !== 'TEXT' && fichier) {
        const ticket = await statusApi.uploadUrl({ mimeType: fichier.mime, sizeBytes: fichier.blob.size });
        const depot = await fetch(ticket.data.uploadUrl, { method: 'PUT', body: fichier.blob, headers: { 'Content-Type': fichier.mime } });
        if (!depot.ok) throw new Error(`Dépôt du média refusé (${depot.status})`);
        media = { mediaKey: ticket.data.media.storageKey, mediaMimeType: ticket.data.media.mimeType };
      }
      return statusApi.publish({
        kind: genre,
        ...(genre === 'TEXT' ? { text: texte.trim(), backgroundColor: fond, font: police } : { ...media!, caption: legende.trim() || undefined, ...(genre === 'AUDIO' ? { durationMs: fichier?.dureeMs } : {}) }),
        privacy: confidentialite,
        ...(confidentialite === 'SELECTED' ? { audienceOrgIds: audienceChoisie } : {}),
        localTempId: `st_${crypto.randomUUID().replaceAll('-', '')}`.slice(0, 36),
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.statuses });
      fermer();
    },
  });

  const puce = (actif: boolean) => ({
    minHeight: 40, padding: '0 14px', borderRadius: 999, cursor: 'pointer', fontSize: 13,
    border: '1px solid rgba(255,255,255,0.55)', color: '#fff', background: actif ? 'rgba(255,255,255,0.28)' : 'transparent', fontWeight: actif ? 700 : 500,
  });

  return (
    <div role="dialog" aria-modal="true" aria-label={fr ? 'Nouveau statut' : 'New status'} className="fixed inset-0 z-[60] flex flex-col" style={{ background: genre === 'TEXT' ? fond : '#0F1F17', color: '#fff' }}>
      <div className="flex items-center gap-2 p-3">
        <button type="button" onClick={fermer} aria-label={fr ? 'Fermer' : 'Close'} style={{ ...puce(false), width: 44, padding: 0 }}>✕</button>
        <div role="tablist" className="ml-auto flex gap-1">
          {([['TEXT', fr ? 'Texte' : 'Text'], ['IMAGE', 'Photo'], ['AUDIO', fr ? 'Vocal' : 'Voice']] as const).map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={genre === k} onClick={() => { setGenre(k); setFichier(null); }} style={puce(genre === k)}>{l}</button>
          ))}
        </div>
      </div>

      <div className="flex flex-1 items-center justify-center overflow-auto p-6">
        {genre === 'TEXT' ? (
          <textarea value={texte} onChange={(e) => setTexte(e.target.value)} maxLength={TEXTE_MAX} autoFocus aria-label={fr ? 'Texte du statut' : 'Status text'}
            placeholder={fr ? 'Écris ton statut…' : 'Type a status…'}
            style={{ width: '100%', maxWidth: 640, minHeight: 160, background: 'transparent', border: 'none', outline: 'none', resize: 'none', color: '#fff', fontSize: 30, lineHeight: 1.3, textAlign: 'center', fontFamily: FAMILLE[police] }} />
        ) : genre === 'IMAGE' ? (
          fichier ? <img src={fichier.url} alt="" style={{ maxWidth: '100%', maxHeight: '60vh', borderRadius: 12 }} /> : (
            <label style={{ ...puce(true), display: 'inline-flex', alignItems: 'center' }}>
              {fr ? 'Choisir une photo' : 'Choose a photo'}
              <input type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) setFichier({ blob: f, url: URL.createObjectURL(f), mime: f.type || 'image/jpeg' });
              }} />
            </label>
          )
        ) : (
          <div className="flex flex-col items-center gap-3">
            <button type="button" onClick={() => void enregistrer()} aria-label={enregistre ? 'Arrêter' : 'Enregistrer'}
              style={{ width: 96, height: 96, borderRadius: '50%', border: 'none', cursor: 'pointer', fontSize: 30, color: enregistre ? COLORS.onDanger : COLORS.onAction, background: enregistre ? COLORS.danger : COLORS.action }}>
              {enregistre ? '■' : '🎙'}
            </button>
            <span>{enregistre ? `${Math.floor(duree / 1000)} s / 60 s` : fichier ? (fr ? 'Note prête' : 'Note ready') : fr ? 'Cliquez pour enregistrer (60 s max)' : 'Click to record (60 s max)'}</span>
            {fichier && !enregistre ? <audio controls src={fichier.url} /> : null}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2 p-3" style={{ paddingBottom: 'calc(12px + env(safe-area-inset-bottom))' }}>
        {genre === 'TEXT' ? (
          <>
            <div className="flex flex-wrap gap-2">
              {COULEURS_FOND.map((c) => (
                <button key={c} type="button" aria-label={`Fond ${c}`} aria-pressed={fond === c} onClick={() => setFond(c)}
                  style={{ width: 34, height: 34, borderRadius: '50%', background: c, cursor: 'pointer', border: fond === c ? '3px solid #fff' : '2px solid rgba(255,255,255,0.4)' }} />
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              {POLICES.map((p) => <button key={p} type="button" aria-pressed={police === p} onClick={() => setPolice(p)} style={{ ...puce(police === p), fontFamily: FAMILLE[p] }}>{LIBELLES_POLICES[p]}</button>)}
            </div>
          </>
        ) : (
          <input value={legende} onChange={(e) => setLegende(e.target.value)} maxLength={LEGENDE_MAX} placeholder={fr ? 'Ajouter une légende…' : 'Add a caption…'}
            aria-label={fr ? 'Légende' : 'Caption'} style={{ minHeight: 46, borderRadius: 999, padding: '0 16px', border: 'none', background: 'rgba(255,255,255,0.14)', color: '#fff' }} />
        )}
        <div role="radiogroup" className="flex flex-wrap gap-2">
          <button type="button" role="radio" aria-checked={confidentialite === 'ALL_CONTACTS'} onClick={() => setAudience('ALL_CONTACTS')} style={puce(confidentialite === 'ALL_CONTACTS')}>{fr ? 'Tous mes contacts' : 'All contacts'}</button>
          <button type="button" role="radio" aria-checked={confidentialite === 'SELECTED'} onClick={() => setAudience('SELECTED')} style={puce(confidentialite === 'SELECTED')}>{fr ? 'Contacts choisis' : 'Selected contacts'}</button>
        </div>
        {confidentialite === 'SELECTED' ? (
          <div className="flex flex-wrap gap-2">
            {contacts.length === 0 ? <span>{fr ? 'Aucun contact de discussion directe.' : 'No direct-chat contacts.'}</span> : contacts.map((c) => {
              const pris = audienceChoisie.includes(c.organizationId);
              return <button key={c.organizationId} type="button" role="checkbox" aria-checked={pris} onClick={() => setChoisis(pris ? audienceChoisie.filter((x) => x !== c.organizationId) : [...audienceChoisie, c.organizationId])} style={puce(pris)}>{pris ? '✓ ' : ''}{c.nom}</button>;
            })}
          </div>
        ) : null}
        <div className="flex items-center gap-3">
          <span className="flex-1 text-[13px]" style={{ opacity: 0.85 }} role={publier.isError ? 'alert' : undefined}>
            {publier.isError ? (publier.error instanceof Error ? publier.error.message : 'Erreur') : erreur ?? (fr ? 'Visible 24 h, puis supprimé automatiquement.' : 'Visible for 24 h, then deleted.')}
          </span>
          <button type="button" onClick={() => publier.mutate()} disabled={Boolean(erreur) || publier.isPending} aria-label={fr ? 'Publier le statut' : 'Publish status'}
            style={{ width: 56, height: 56, borderRadius: '50%', border: 'none', cursor: 'pointer', background: '#D6A64F', color: COLORS.forestGreen, fontSize: 22, opacity: erreur || publier.isPending ? 0.4 : 1 }}>➤</button>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── Visionneuse ───────────────────────── */

const PAS_MS = 100;

function Visionneuse({ liste, cible, fermer }: { liste: ListeStatuts; cible: { mine: boolean; userId?: string }; fermer: () => void }) {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const qc = useQueryClient();
  const { statuts, auteur } = useMemo(() => {
    if (cible.mine) return { statuts: liste.mine.statuses, auteur: liste.mine.author };
    const g = [...liste.recent, ...liste.viewed].find((x) => x.author.userId === cible.userId);
    return { statuts: g?.statuses ?? [], auteur: g?.author ?? null };
    // La liste est figée à l'ouverture : une vue ne fait pas sauter le groupe d'une section à l'autre.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [index, setIndex] = useState(() => (cible.mine ? 0 : indexDepart(statuts)));
  const [ecoule, setEcoule] = useState(0);
  const [pause, setPause] = useState(false);
  const [spectateurs, setSpectateurs] = useState(false);
  const vus = useRef(new Set<string>());
  const courant = statuts[index];
  const duree = courant ? dureeAffichage(courant) : 1;

  const suivant = () => { setEcoule(0); if (index + 1 >= statuts.length) fermer(); else setIndex(index + 1); };
  const precedent = () => { setEcoule(0); if (index > 0) setIndex(index - 1); };

  useEffect(() => {
    const touche = (e: KeyboardEvent) => {
      if (e.key === 'Escape') fermer();
      if (e.key === 'ArrowRight') suivant();
      if (e.key === 'ArrowLeft') precedent();
      if (e.key === ' ') setPause((p) => !p);
    };
    window.addEventListener('keydown', touche);
    return () => window.removeEventListener('keydown', touche);
  });
  useEffect(() => {
    if (!courant || pause || spectateurs) return undefined;
    const t = setInterval(() => setEcoule((e) => e + PAS_MS), PAS_MS);
    return () => clearInterval(t);
  }, [courant, pause, spectateurs]);
  useEffect(() => {
    if (!courant) return;
    if (ecoule >= duree || estExpire(courant)) suivant();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ecoule, duree, courant]);
  useEffect(() => {
    if (!courant || cible.mine || vus.current.has(courant.id)) return;
    vus.current.add(courant.id);
    qc.setQueryData<ListeStatuts>(queryKeys.statuses, (d) => (d ? marquerVuLocalement(d, courant.id) : d));
    statusApi.view(courant.id).catch(() => undefined);
  }, [courant, cible.mine, qc]);

  const spect = useQuery({
    queryKey: ['statuses', 'viewers', courant?.id],
    queryFn: () => statusApi.viewers(courant!.id).then((r) => r.data),
    enabled: Boolean(spectateurs && courant && cible.mine),
  });
  const supprimer = useMutation({
    mutationFn: () => statusApi.remove(courant!.id),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: queryKeys.statuses }); fermer(); },
  });

  if (!courant) return null;
  return (
    <div role="dialog" aria-modal="true" aria-label={fr ? 'Visionneuse de statuts' : 'Status viewer'} className="fixed inset-0 z-[60] flex flex-col"
      style={{ background: courant.kind === 'TEXT' ? courant.backgroundColor ?? COLORS.forestGreen : '#000', color: '#fff' }}>
      <div className="flex gap-1 px-2 pt-2" role="progressbar" aria-valuemin={0} aria-valuemax={statuts.length} aria-valuenow={index + 1}>
        {statuts.map((s, i) => (
          <div key={s.id} className="h-[3px] flex-1 overflow-hidden rounded" style={{ background: 'rgba(255,255,255,0.35)' }}>
            <div className="h-full" style={{ background: '#fff', width: `${i < index ? 100 : i === index ? progression(ecoule, duree) * 100 : 0}%` }} />
          </div>
        ))}
      </div>
      <div className="flex items-center gap-3 p-3">
        {auteur ? <Avatar auteur={auteur} taille={40} /> : null}
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{cible.mine ? (fr ? 'Mon statut' : 'My status') : auteur?.displayName}</div>
          <div className="text-[13px]" style={{ opacity: 0.8 }}>{heureListe(courant.createdAt, locale)} · {fr ? 'expire dans' : 'expires in'} {tempsRestant(courant)}</div>
        </div>
        <button type="button" onClick={() => setPause((p) => !p)} aria-label={pause ? 'Lecture' : 'Pause'} style={{ minWidth: 44, minHeight: 44, background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer' }}>{pause ? '▶' : '❚❚'}</button>
        {cible.mine ? <button type="button" onClick={() => { if (window.confirm(fr ? 'Supprimer ce statut ?' : 'Delete this status?')) supprimer.mutate(); }} aria-label={fr ? 'Supprimer' : 'Delete'} style={{ minWidth: 44, minHeight: 44, background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer' }}>🗑</button> : null}
        <button type="button" onClick={fermer} aria-label={fr ? 'Fermer' : 'Close'} style={{ minWidth: 44, minHeight: 44, background: 'transparent', border: 'none', color: '#fff', cursor: 'pointer', fontSize: 20 }}>✕</button>
      </div>

      <div className="relative flex flex-1 flex-col items-center justify-center gap-4 p-6">
        {courant.kind === 'TEXT' ? (
          <p style={{ fontSize: 32, lineHeight: 1.3, textAlign: 'center', maxWidth: 720, fontFamily: FAMILLE[courant.font ?? 'SANS'], whiteSpace: 'pre-wrap' }}>{courant.text}</p>
        ) : courant.kind === 'IMAGE' ? (
          courant.mediaUrl ? <img src={courant.mediaUrl} alt={courant.caption ?? ''} style={{ maxWidth: '100%', maxHeight: '70vh' }} /> : <p>{fr ? 'Photo indisponible' : 'Photo unavailable'}</p>
        ) : (
          <div className="flex flex-col items-center gap-2">
            <span style={{ fontSize: 56 }} aria-hidden="true">🎙</span>
            {courant.mediaUrl ? <audio src={courant.mediaUrl} autoPlay controls onPause={() => setPause(true)} onPlay={() => setPause(false)} /> : null}
          </div>
        )}
        {courant.caption ? <p className="rounded-lg px-3 py-2 text-center" style={{ background: 'rgba(0,0,0,0.35)' }}>{courant.caption}</p> : null}
        <button type="button" aria-label={fr ? 'Statut précédent' : 'Previous'} onClick={precedent} className="absolute inset-y-0 left-0 w-1/3" style={{ background: 'transparent', border: 'none', cursor: 'pointer' }} />
        <button type="button" aria-label={fr ? 'Statut suivant' : 'Next'} onClick={suivant} className="absolute inset-y-0 right-0 w-1/3" style={{ background: 'transparent', border: 'none', cursor: 'pointer' }} />
      </div>

      {cible.mine ? (
        <div className="p-3 text-center" style={{ paddingBottom: 'calc(12px + env(safe-area-inset-bottom))' }}>
          <button type="button" onClick={() => setSpectateurs((v) => !v)} style={{ minHeight: 44, padding: '0 16px', borderRadius: 999, border: '1px solid rgba(255,255,255,0.5)', background: 'transparent', color: '#fff', cursor: 'pointer' }}>
            👁 {courant.viewCount ?? 0} {fr ? 'vue(s)' : 'view(s)'}
          </button>
          {spectateurs ? (
            <div className="mx-auto mt-3 max-w-[420px] rounded-xl bg-white p-4 text-left" style={{ color: COLORS.textPrimary }}>
              <strong>{fr ? 'Vu par' : 'Viewed by'} {spect.data ? `(${spect.data.viewCount})` : ''}</strong>
              <ul className="mt-2 flex max-h-[40vh] flex-col gap-2 overflow-auto">
                {(spect.data?.items ?? []).map((v) => (
                  <li key={v.viewer.userId} className="flex items-center gap-2">
                    <Avatar auteur={v.viewer} taille={32} />
                    <span className="flex-1">{v.viewer.displayName}</span>
                    <span className="text-[12px]" style={{ color: COLORS.slateGray }}>{heureListe(v.viewedAt, locale)}</span>
                  </li>
                ))}
              </ul>
              {spect.data && spect.data.items.length < spect.data.viewCount ? (
                <p className="mt-2 text-[12px]" style={{ color: COLORS.slateGray }}>{fr ? 'Certains spectateurs ont désactivé leurs accusés de lecture.' : 'Some viewers turned off read receipts.'}</p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
