import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { AuthGate, Button, Card, Chip, EmptyState, ErrorState, Input, LoadingState, Section, Text } from '@/components/ui';
import { blocksApi, messagingApi } from '@/services/endpoints';
import { queryKeys } from '@/services/query';
import { useAuthStore } from '@/store/auth';
import { apercuMessage, construireFilWeb, filtrerAppels, filtrerConversations, heureListe, horodatageListe, initiales, libelleSousTitre, PICTO_APERCU, teinte, trierConversations } from '@/features/messaging/listeConversations';
import { useI18n } from '@/i18n';
import { COLORS, COMM } from '@/theme';
import { CallButton } from '@/features/calls/CallButton';
import { useBreakpoint } from '@/design-system';
import { discussionOuverte, libelleDiscussionFermee, nomBloque, peutBloquer } from '@/features/messaging/moderation';

type TabKey = 'DIRECT' | 'GROUP' | 'CALLS';

interface EnrichedConv {
  id: string;
  subjectType?: string | null;
  title?: string;
  subtitle?: string;
  unread?: number;
  status: string;
  updatedAt: string;
  adminOrgId?: string | null;
  participants?: Array<{ id: string; name: string; type: string; countryCode: string }>;
  lastMessage?: { body?: string; createdAt?: string } | null;
}

/**
 * Liste ⇄ discussion : `/app/messages` et `/app/messages/:id` sont deux routes,
 * donc la page est remontée à chaque ouverture / retour. Sur Mobile, l'écran
 * liste reste monté sous la discussion : au retour, l'onglet et la recherche
 * sont conservés. On reproduit ce comportement pour ce seul aller-retour
 * (mémoire de session en RAM, consommée au montage suivant).
 */
const memoireListe: { onglet: TabKey; recherche: string; aReprendre: boolean } = { onglet: 'DIRECT', recherche: '', aReprendre: false };

export default function AppMessages({ initialTab = 'DIRECT' }: { initialTab?: TabKey }) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const { id: routeConvId } = useParams<{ id?: string }>();
  const qc = useQueryClient();
  const isAuthenticated = useAuthStore((s) => s.status === 'authenticated');
  const userId = useAuthStore((s) => s.user?.id);
  const myOrgId = useAuthStore((s) => (s as { activeOrganizationId?: string; tenantId?: string }).activeOrganizationId ?? (s as { tenantId?: string }).tenantId);
  const permissions = useAuthStore((s) => s.permissions);
  const canWrite = permissions.includes('messages.write') || permissions.includes('*');

  // Responsive : ordinateur (≥ 1024 px) inchangé ; tablette (768–1023 px) resserrée ;
  // téléphone (< 768 px) : une seule colonne, liste OU discussion, avec retour.
  const estTablette = useBreakpoint('md');
  const estOrdinateur = useBreakpoint('lg');
  const estTelephone = !estTablette;

  // Initialiseur pur (StrictMode peut l'appeler deux fois) ; la reprise est consommée après le montage.
  const [reprise] = useState(() => (memoireListe.aReprendre ? { onglet: memoireListe.onglet, recherche: memoireListe.recherche } : null));
  useEffect(() => {
    memoireListe.aReprendre = false;
  }, []);
  // Appels et Discussions sont deux onglets de la barre : la reprise ne fait pas passer de l'un à l'autre.
  const [tab, setTab] = useState<TabKey>(
    initialTab === 'CALLS' ? 'CALLS' : reprise?.onglet && reprise.onglet !== 'CALLS' ? reprise.onglet : initialTab,
  );
  const ongletInitialPrecedent = useRef(initialTab);
  useEffect(() => {
    // Changement de route (/app/messages ⇄ /app/calls) sans remontage : l'onglet suit la route.
    if (ongletInitialPrecedent.current === initialTab) return;
    ongletInitialPrecedent.current = initialTab;
    setTab(initialTab);
  }, [initialTab]);
  const [selectedId, setSelectedId] = useState<string>(routeConvId ?? '');
  const activeId = routeConvId || selectedId;

  const [showComposer, setShowComposer] = useState(false);
  const [composerMode, setComposerMode] = useState<'DIRECT' | 'GROUP'>('DIRECT');
  const [search, setSearch] = useState('');
  // Filtre d'affichage local de la liste (aucun appel serveur), comme sur Mobile.
  const [listSearch, setListSearch] = useState(reprise?.recherche ?? '');
  const [groupName, setGroupName] = useState('');
  const [groupDesc, setGroupDesc] = useState('');
  const [pickedOrgs, setPickedOrgs] = useState<string[]>([]);

  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState<{ id: string; body: string } | null>(null);
  const [memberToAdd, setMemberToAdd] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [recording, setRecording] = useState(false);
  const [uploading, setUploading] = useState(false);
  // Archivage de la discussion (route serveur existante). Le signalement de
  // message (route V1 inexistante ici) a été retiré.
  const [avis, setAvis] = useState<string | null>(null);
  const [confirmerArchivage, setConfirmerArchivage] = useState(false);
  // P-02 — blocage individuel (DN-4.1) : confirmation puis liste personnelle (DN-9).
  const [aBloquer, setABloquer] = useState<string | null>(null);
  const [voirBloques, setVoirBloques] = useState(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const titre = tab === 'CALLS' ? (locale === 'en' ? 'Calls' : 'Appels') : t('ui.messagerie');

  const convsQuery = useQuery({
    queryKey: queryKeys.messaging.conversations,
    queryFn: () => messagingApi.conversations({ limit: 80 }).then((r) => r.data),
    enabled: isAuthenticated,
    refetchInterval: 6000,
  });

  const contactsQuery = useQuery({
    queryKey: ['messaging', 'contacts'],
    queryFn: () => messagingApi.contacts().then((r) => ({ items: r.data.items ?? [], users: r.data.users ?? [] })),
    enabled: isAuthenticated,
  });

  const callsQuery = useQuery({
    queryKey: ['calls', 'history'],
    queryFn: () => messagingApi.callsHistory().then((r) => r.data.items ?? []),
    enabled: isAuthenticated && tab === 'CALLS',
    refetchInterval: 10000,
  });

  const threadQuery = useQuery({
    queryKey: queryKeys.messaging.messages(activeId),
    queryFn: () => messagingApi.messages(activeId, { limit: 100 }).then((r) => r.data),
    enabled: isAuthenticated && Boolean(activeId),
    refetchInterval: 4000,
  });

  const memoriserListe = () => {
    memoireListe.onglet = tab;
    memoireListe.recherche = listSearch;
    memoireListe.aReprendre = true;
  };

  const selectConv = (cid: string) => {
    memoriserListe();
    setSelectedId(cid);
    setReplyTo(null);
    navigate('/app/messages/' + cid);
  };

  // Téléphone : retour de la discussion vers la liste.
  const revenirALaListe = () => {
    memoriserListe();
    setSelectedId('');
    setReplyTo(null);
    navigate('/app/messages');
  };

  // Petites actions des bulles : cible tactile agrandie sur téléphone et tablette.
  const styleActionBulle = (couleur: string) => ({
    border: 'none',
    background: 'transparent',
    color: couleur,
    fontSize: estOrdinateur ? 11 : 12,
    cursor: 'pointer',
    ...(estOrdinateur ? {} : { padding: '6px 8px', minHeight: 32 }),
  });

  const startDirect = useMutation({
    // MSG-01 levée : une personne → conversation directe avec ELLE (targetUserId) ; une organisation seule → contrat historique.
    mutationFn: (cible: { userId?: string; orgId: string | null }) =>
      messagingApi.start(cible.userId
        ? { subjectType: 'DIRECT', subjectId: cible.userId, participantOrgIds: [], targetUserId: cible.userId }
        : { subjectType: 'DIRECT', subjectId: cible.orgId ?? '', participantOrgIds: [cible.orgId ?? ''] }),
    onSuccess: (res) => {
      setShowComposer(false);
      void qc.invalidateQueries({ queryKey: queryKeys.messaging.conversations });
      const cid = (res.data as { id?: string })?.id;
      if (cid) selectConv(cid);
    },
    onError: (err) => setError(err),
  });

  const createGroup = useMutation({
    mutationFn: () => messagingApi.createGroup({ name: groupName.trim(), description: groupDesc.trim() || undefined, participantOrgIds: pickedOrgs }),
    onSuccess: (res) => {
      setShowComposer(false);
      setGroupName('');
      setGroupDesc('');
      setPickedOrgs([]);
      setTab('GROUP');
      void qc.invalidateQueries({ queryKey: queryKeys.messaging.conversations });
      const cid = (res.data as { id?: string })?.id;
      if (cid) selectConv(cid);
    },
    onError: (err) => setError(err),
  });

  const sendMsg = useMutation({
    mutationFn: (payload?: { body: string; attachments?: string[] }) => {
      const prefix = replyTo ? `↪ « ${replyTo.body.slice(0, 60)} »\n` : '';
      const finalBody = payload?.body ?? `${prefix}${draft.trim()}`;
      return messagingApi.send(activeId, { body: finalBody, attachments: payload?.attachments ?? [] });
    },
    onSuccess: () => {
      setError(null);
      setDraft('');
      setReplyTo(null);
      void qc.invalidateQueries({ queryKey: queryKeys.messaging.messages(activeId) });
      void qc.invalidateQueries({ queryKey: queryKeys.messaging.conversations });
    },
    onError: (err) => setError(err),
  });

  const blocagesQuery = useQuery({
    queryKey: ['messaging', 'blocks'],
    queryFn: () => blocksApi.list({ limit: 100 }).then((r) => r.data),
    enabled: isAuthenticated && voirBloques,
  });

  // Après blocage ou déblocage, les fils sont relus : le serveur applique la visibilité (PV).
  const rafraichirApresBlocage = () => {
    void qc.invalidateQueries({ queryKey: ['messaging'] });
  };

  const bloquer = useMutation({
    mutationFn: (cible: string) => blocksApi.block(cible),
    onSuccess: () => {
      setError(null);
      setABloquer(null);
      setAvis(t('ui.messagerieBlocageEffectue'));
      rafraichirApresBlocage();
    },
    onError: (err) => setError(err),
  });

  const debloquer = useMutation({
    mutationFn: (cible: string) => blocksApi.unblock(cible),
    onSuccess: () => {
      setError(null);
      setAvis(t('ui.messagerieDeblocageEffectue'));
      rafraichirApresBlocage();
    },
    onError: (err) => setError(err),
  });

  const archiver = useMutation({
    mutationFn: () => messagingApi.archive(activeId),
    onSuccess: () => {
      setError(null);
      setConfirmerArchivage(false);
      void qc.invalidateQueries({ queryKey: queryKeys.messaging.conversations });
    },
    onError: (err) => setError(err),
  });

  // Changement de discussion : on ne garde ni confirmation, ni avis.
  useEffect(() => {
    setConfirmerArchivage(false);
    setABloquer(null);
    setAvis(null);
  }, [activeId]);

  const addMember = useMutation({
    mutationFn: (orgId: string) => messagingApi.addMember(activeId, orgId),
    onSuccess: () => {
      setMemberToAdd('');
      void qc.invalidateQueries({ queryKey: queryKeys.messaging.conversations });
      void qc.invalidateQueries({ queryKey: queryKeys.messaging.messages(activeId) });
    },
    onError: (err) => setError(err),
  });

  const removeMember = useMutation({
    mutationFn: (orgId: string) => messagingApi.removeMember(activeId, orgId),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.messaging.conversations });
    },
    onError: (err) => setError(err),
  });

  const uploadBlobAndSend = async (blob: Blob, filename: string, mimeType: string, kind: 'AUDIO' | 'DOCUMENT' | 'IMAGE', label: string) => {
    setUploading(true);
    try {
      // POST /messaging/attachments/upload-url : URL signée d'envoi au stockage
      // (type MIME et taille contrôlés par le serveur). L'ancienne route V1
      // /media/upload-url (+ /confirm) n'existe pas dans cette application.
      const presign = await messagingApi.attachmentUploadUrl({ filename, mimeType, sizeBytes: blob.size, kind, ...(activeId ? { conversationId: activeId } : {}) });
      // Audit WM-F5 — l'envoi au stockage est VÉRIFIÉ avant publication du
      // message : sinon une pièce jointe vide était publiée.
      const envoi = await fetch(presign.data.uploadUrl, { method: 'PUT', body: blob, headers: { 'Content-Type': mimeType } });
      if (!envoi.ok) throw new Error(`Échec de l'envoi du fichier (${envoi.status}).`);
      // Le serveur n'accepte QUE la clé de stockage de la plateforme (toute URL est
      // refusée : external_url_refused) ; il la signe à la lecture du fil.
      sendMsg.mutate({ body: label, attachments: [presign.data.media.storageKey] });
    } catch (err) {
      setError(err);
    } finally {
      setUploading(false);
    }
  };

  const toggleRecording = async () => {
    if (recording) {
      recorderRef.current?.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chunksRef.current.push(e.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach((tr) => tr.stop());
        const blob = new Blob(chunksRef.current, { type: 'audio/webm' });
        if (blob.size > 0) void uploadBlobAndSend(blob, `note-vocale-${Date.now()}.webm`, 'audio/webm', 'AUDIO', 'Note vocale');
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
    } catch (err) {
      setError(err);
    }
  };

  const allConvs = trierConversations((convsQuery.data as { items?: EnrichedConv[] } | undefined)?.items ?? []);
  const directConvs = allConvs.filter((c) => c.subjectType !== 'GROUP');
  const groupConvs = allConvs.filter((c) => c.subjectType === 'GROUP');
  const activeConv = allConvs.find((c) => c.id === activeId);
  const ouverte = discussionOuverte(activeConv?.status);
  const bandeauFermee = libelleDiscussionFermee(activeConv?.status, locale !== 'en');
  // Nouvelle conversation : on choisit des PERSONNES (MSG-01 levée : conversation directe avec la personne,
  // indépendante ou non). Une organisation sans membre connu de l'annuaire reste proposée telle quelle.
  const personnes = contactsQuery.data?.users ?? [];
  const orgsAvecMembres = new Set(personnes.map((u) => u.organizationId).filter(Boolean));
  const contacts: Array<{ cle: string; userId?: string; orgId: string | null; name: string; detail: string }> = [
    ...personnes.map((u) => ({
      cle: u.userId,
      userId: u.userId,
      orgId: u.organizationId,
      name: u.displayName,
      detail: [u.organizationName ?? 'Indépendant', u.countryCode].filter(Boolean).join(' · '),
    })),
    ...(contactsQuery.data?.items ?? [])
      .filter((o) => !orgsAvecMembres.has(o.id))
      .map((o) => ({ cle: o.id, orgId: o.id, name: o.name, detail: `${o.type} · ${o.countryCode}` })),
  ].filter((c) => `${c.name} ${c.detail}`.toLowerCase().includes(search.toLowerCase()));
  const calls = callsQuery.data ?? [];
  const fr = locale !== 'en';
  const unreadTotal = directConvs.reduce((n, c) => n + (c.unread ?? 0), 0);
  const unreadGroups = groupConvs.reduce((n, c) => n + (c.unread ?? 0), 0);
  const visibleConvs = filtrerConversations(tab === 'DIRECT' ? directConvs : groupConvs, listSearch);
  const visibleCalls = filtrerAppels(calls, listSearch);
  // Le serveur renvoie le fil sous `messages` (comme le lit Mobile), pas `items`.
  const messages = threadQuery.data?.messages ?? [];

  return (
    <Section style={estTelephone ? { padding: '16px 10px' } : !estOrdinateur ? { padding: '32px 16px' } : undefined}>
      <AuthGate isAuthenticated={isAuthenticated} title={titre} description={t('ui.filDeDiscussion')} icon="💬">
        <div
          data-testid="messagerie-grille"
          style={{
            display: 'grid',
            gridTemplateColumns: estOrdinateur ? 'minmax(300px, 360px) minmax(0, 1fr)' : estTablette ? 'minmax(240px, 300px) minmax(0, 1fr)' : 'minmax(0, 1fr)',
            gap: estOrdinateur ? 16 : 12,
            minHeight: estTelephone ? undefined : 580,
            alignItems: 'stretch',
          }}
        >
          {/* Panneau Gauche : Discussions · Groupes · Appels + Bouton + (téléphone : masqué pendant une discussion) */}
          <Card tone="white" style={{ display: estTelephone && activeId ? 'none' : 'flex', flexDirection: 'column', gap: 12, padding: estTelephone ? 12 : 14, minWidth: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <Text preset="h3" color={COLORS.forestGreen}>{titre}</Text>
              {canWrite && tab !== 'CALLS' ? (
                <Button label="+ Nouveau" onClick={() => { setComposerMode(tab === 'GROUP' ? 'GROUP' : 'DIRECT'); setShowComposer((v) => !v); }} />
              ) : null}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: COMM.surfaceDouce, borderRadius: 12, padding: '0 12px', minHeight: estOrdinateur ? 38 : 44 }}>
              <span aria-hidden="true" style={{ color: COLORS.slateGray, fontSize: 14 }}>🔍</span>
              <input
                type="search"
                value={listSearch}
                onChange={(e) => setListSearch(e.target.value)}
                placeholder={tab === 'CALLS' ? (fr ? 'Rechercher un appel' : 'Search calls') : fr ? 'Rechercher une discussion' : 'Search conversations'}
                aria-label={tab === 'CALLS' ? (fr ? 'Rechercher un appel' : 'Search calls') : fr ? 'Rechercher une discussion' : 'Search conversations'}
                autoComplete="off"
                style={{ flex: 1, minWidth: 0, border: 'none', outline: 'none', background: 'transparent', fontSize: estTelephone ? 16 : 14, color: COLORS.textPrimary, padding: '8px 0' }}
              />
              {listSearch.length > 0 ? (
                <button type="button" onClick={() => setListSearch('')} aria-label="Effacer" style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: COLORS.slateGray, fontSize: 14, minWidth: 32, minHeight: 32 }}>✕</button>
              ) : null}
            </div>

            {/* Onglet « Appels » de la barre de navigation : écran dédié (historique audio), sans Directes/Groupes. */}
            <div role="tablist" hidden={initialTab === 'CALLS'} style={{ display: initialTab === 'CALLS' ? 'none' : 'flex', gap: 4, background: COMM.surfaceDouce, padding: 4, borderRadius: 999 }}>
              {([
                { key: 'DIRECT', label: fr ? 'Directes' : 'Direct', compteur: unreadTotal },
                { key: 'GROUP', label: fr ? 'Groupes' : 'Groups', compteur: unreadGroups },
              ] as const).map((item) => (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.key}
                  onClick={() => setTab(item.key)}
                  style={{
                    // Libellé et compteur de non-lus sur une ligne (comme les onglets Mobile).
                    flex: '1 1 auto',
                    whiteSpace: 'nowrap',
                    // Téléphone et tablette : troncature plutôt que débordement.
                    ...(estOrdinateur ? {} : { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }),
                    border: 'none',
                    borderRadius: 999,
                    padding: estTelephone ? '9px 6px' : '6px 8px',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                    background: tab === item.key ? COMM.action : 'transparent',
                    color: tab === item.key ? COMM.surAction : COMM.accent,
                  }}
                >
                  {item.label}
                  {item.compteur ? (
                    <span style={{ marginLeft: 4, display: 'inline-block', minWidth: 18, padding: '0 5px', borderRadius: 9, fontSize: 11, fontWeight: 700, lineHeight: '18px', textAlign: 'center', background: tab === item.key ? COMM.surface : COMM.bordure, color: COMM.accent }}>
                      {item.compteur > 99 ? '99+' : String(item.compteur)}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>

            {showComposer ? (
              <Card tone="pale" style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: 10 }}>
                <div style={{ display: 'flex', gap: 6 }}>
                  <Button type="button" variant={composerMode === 'DIRECT' ? 'primary' : 'outline'} label="1-à-1" onClick={() => setComposerMode('DIRECT')} />
                  <Button type="button" variant={composerMode === 'GROUP' ? 'primary' : 'outline'} label="Groupe" onClick={() => setComposerMode('GROUP')} />
                </div>
                {composerMode === 'GROUP' ? (
                  <>
                    <Input label="Nom du groupe" value={groupName} onChange={(e) => setGroupName(e.target.value)} placeholder="Ex: Équipe Logistique" />
                    <Input label="Objectif" value={groupDesc} onChange={(e) => setGroupDesc(e.target.value)} placeholder="Optionnel" />
                  </>
                ) : null}
                <Input label="Rechercher un utilisateur" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Nom, organisation, pays..." />
                <div style={{ maxHeight: 180, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {contacts.map((c) => {
                    const orgId = c.orgId;
                    const checked = Boolean(orgId) && pickedOrgs.includes(orgId ?? '');
                    // Groupes : entre organisations (inchangé) — un indépendant n'y est pas ajoutable.
                    if (composerMode !== 'DIRECT' && !orgId) return null;
                    return (
                      <button
                        key={c.cle}
                        type="button"
                        onClick={() => (composerMode === 'DIRECT' ? startDirect.mutate(c) : orgId && setPickedOrgs((p) => (p.includes(orgId) ? p.filter((x) => x !== orgId) : [...p, orgId])))}
                        style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 8px', borderRadius: 6, border: `1px solid ${COMM.bordure}`, background: checked ? COMM.selection : COMM.surface, cursor: 'pointer', textAlign: 'left' }}
                      >
                        <span style={{ fontSize: 12, fontWeight: 600, color: COLORS.forestGreen }}>{c.name}</span>
                        <span style={{ fontSize: 11, color: COLORS.slateGray }}>{c.detail}</span>
                      </button>
                    );
                  })}
                </div>
                {composerMode === 'GROUP' ? (
                  <Button label={`Créer le groupe (${pickedOrgs.length})`} disabled={groupName.trim().length < 2 || pickedOrgs.length === 0} loading={createGroup.isPending} onClick={() => createGroup.mutate()} />
                ) : null}
              </Card>
            ) : null}

            <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {tab === 'CALLS' ? (
                callsQuery.isLoading ? <LoadingState count={3} height={54} /> : callsQuery.isError ? (
                  <ErrorState error={callsQuery.error} onRetry={() => void callsQuery.refetch()} />
                ) : calls.length === 0 ? (
                  <EmptyState title="Aucun appel enregistré" description="Vos appels entrants, sortants et manqués apparaîtront ici." icon="📞" />
                ) : (
                  visibleCalls.map((c) => {
                    const sec = c.startedAt && c.endedAt ? Math.max(1, Math.round((new Date(c.endedAt).getTime() - new Date(c.startedAt).getTime()) / 1000)) : null;
                    const missed = c.status === 'MISSED' || c.status === 'DECLINED';
                    const who = c.initiator ? `${c.initiator.firstName ?? ''} ${c.initiator.lastName ?? ''}`.trim() : '';
                    const name = who || (fr ? 'Appel audio' : 'Audio call');
                    const statut =
                      c.status === 'MISSED' ? (fr ? 'Manqué' : 'Missed')
                        : c.status === 'DECLINED' ? (fr ? 'Refusé' : 'Declined')
                          : c.status === 'ACTIVE' ? (fr ? 'En cours' : 'Ongoing')
                            : c.status === 'RINGING' ? (fr ? 'Sonnerie' : 'Ringing')
                              : fr ? 'Terminé' : 'Ended';
                    const tc = teinte(c.conversationId);
                    return (
                      <div key={c.id} role="button" tabIndex={0} onClick={() => selectConv(c.conversationId)} onKeyDown={(e) => { if (e.key === 'Enter') selectConv(c.conversationId); }} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 10, borderRadius: 10, border: `1px solid ${COMM.bordure}`, background: COMM.fond, cursor: 'pointer', minWidth: 0 }}>
                        <div aria-hidden="true" style={{ width: 40, height: 40, flexShrink: 0, borderRadius: 20, background: tc.fond, color: tc.texte, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 14 }}>{initiales(name)}</div>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <Text preset="bodySm" color={missed ? COLORS.error : COLORS.textPrimary} style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</Text>
                          <Text preset="caption" color={COLORS.slateGray} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {missed ? '↓ ' : '📞 '}{statut}{sec !== null ? ` · ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : ''}
                          </Text>
                        </div>
                        <Text preset="caption" color={COLORS.slateGray} style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>{heureListe(c.startedAt, locale)}</Text>
                      </div>
                    );
                  })
                )
              ) : convsQuery.isLoading ? (
                <LoadingState count={4} height={62} />
              ) : convsQuery.isError ? (
                <ErrorState error={convsQuery.error} onRetry={() => void convsQuery.refetch()} />
              ) : (tab === 'DIRECT' ? directConvs : groupConvs).length === 0 ? (
                <EmptyState
                  title={tab === 'GROUP' ? 'Aucun groupe professionnel' : t('ui.aucuneConversation')}
                  description="Cliquez sur « + Nouveau » pour démarrer un échange."
                  icon={tab === 'GROUP' ? '👥' : '💬'}
                />
              ) : visibleConvs.length === 0 ? (
                <EmptyState
                  title={fr ? 'Aucun résultat' : 'No results'}
                  description={fr ? `Aucune discussion ne correspond à « ${listSearch} ».` : `No conversation matches “${listSearch}”.`}
                  icon="🔍"
                />
              ) : (
                visibleConvs.map((conv) => {
                  const selected = conv.id === activeId;
                  const titreConv = conv.title ?? conv.subjectType ?? 'Discussion';
                  const unread = conv.unread ?? 0;
                  const apercu = apercuMessage(conv.lastMessage?.body);
                  const meta = libelleSousTitre(conv.subtitle, locale);
                  const tc = teinte(conv.id);
                  return (
                    <div
                      key={conv.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`${titreConv}${unread > 0 ? `, ${unread} non lus` : ''}`}
                      data-testid="ligne-discussion"
                      onClick={() => selectConv(conv.id)}
                      onKeyDown={(e) => { if (e.key === 'Enter') selectConv(conv.id); }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: 10,
                        borderRadius: 10,
                        cursor: 'pointer',
                        background: selected ? COLORS.paleGreen : COMM.fond,
                        border: selected ? `1px solid ${COMM.action}` : `1px solid ${COMM.bordure}`,
                      }}
                    >
                      <div aria-hidden="true" style={{ width: 44, height: 44, flexShrink: 0, borderRadius: 22, background: tc.fond, color: tc.texte, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 15 }}>
                        {conv.subjectType === 'GROUP' ? '👥' : initiales(titreConv)}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 6 }}>
                          <Text preset="bodySm" color={COLORS.textPrimary} style={{ fontWeight: unread > 0 ? 700 : 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>{titreConv}</Text>
                          <Text preset="caption" color={unread > 0 ? COMM.accent : COLORS.slateGray} style={{ flexShrink: 0, whiteSpace: 'nowrap', fontWeight: unread > 0 ? 700 : undefined }} data-testid="heure-liste">{heureListe(horodatageListe(conv), locale)}</Text>
                        </div>
                        {meta ? (
                          <Text preset="caption" color={COLORS.slateGray} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{meta}</Text>
                        ) : null}
                        {!discussionOuverte(conv.status) ? (
                          <Chip label={conv.status === 'BLOCKED' ? t('ui.messagerieStatutBloquee') : t('ui.messagerieStatutArchivee')} tone="warning" size="sm" />
                        ) : null}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 2 }}>
                          <Text preset="caption" color={unread > 0 ? COLORS.textPrimary : COLORS.slateGray} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
                            {apercu.icone ? `${PICTO_APERCU[apercu.icone]} ` : ''}{apercu.texte || (fr ? 'Nouvelle conversation' : 'New conversation')}
                          </Text>
                          {unread > 0 ? (
                            <span aria-label={`${unread} non lu${unread > 1 ? 's' : ''}`} style={{ flexShrink: 0, minWidth: 20, textAlign: 'center', background: COMM.action, color: COMM.surAction, borderRadius: 999, padding: '1px 6px', fontSize: 11, fontWeight: 700 }}>{unread > 99 ? '99+' : unread}</span>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </Card>

          {/* Panneau Droit : Fil de discussion actif, Groupes & Appels */}
          <Card tone="white" style={{ display: estTelephone && !activeId ? "none" : "flex", flexDirection: "column", minHeight: estTelephone ? "70vh" : 580, padding: estTelephone ? 12 : 16, minWidth: 0 }}>
            {!activeId ? (
              <EmptyState title="Sélectionnez une discussion" description="Choisissez une conversation à gauche ou cliquez sur « + Nouveau » pour démarrer un échange ou créer un groupe." icon="💬" />
            ) : (
              <>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", paddingBottom: 12, borderBottom: `1px solid ${COMM.bordure}`, gap: estTelephone ? 8 : 12 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: estTelephone ? "1 1 100%" : "0 1 auto" }}>
                    {estTelephone ? (
                      <button type="button" onClick={revenirALaListe} aria-label={locale === "en" ? "Back to conversations" : "Retour aux discussions"} style={{ flexShrink: 0, minWidth: 40, minHeight: 40, border: `1px solid ${COMM.bordure}`, borderRadius: 999, background: COMM.surface, color: COLORS.forestGreen, fontSize: 18, cursor: "pointer" }}>←</button>
                    ) : null}
                    <div style={{ minWidth: 0 }}>
                      <Text preset="h3" color={COLORS.forestGreen} style={{ overflowWrap: "anywhere" }}>{activeConv?.title ?? "Conversation"}</Text>
                      <Text preset="caption" color={COLORS.slateGray} style={{ overflowWrap: "anywhere" }}>{activeConv?.subtitle ?? ""}</Text>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                    {canWrite && ouverte && activeConv ? (
                      <Button type="button" variant="outline" size={estOrdinateur ? "md" : "sm"} label={t("ui.messagerieArchiver")} onClick={() => setConfirmerArchivage(true)} />
                    ) : null}
                    <Button type="button" variant="outline" size={estOrdinateur ? "md" : "sm"} label={t("ui.messagerieBloques")} onClick={() => setVoirBloques((v) => !v)} />
                    <CallButton conversationId={activeId} />
                  </div>
                </div>

                {confirmerArchivage ? (
                  <div role="alertdialog" aria-label={t("ui.messagerieArchiver")} style={{ marginTop: 8, padding: "10px 12px", borderRadius: 8, background: COMM.surfaceDouce, border: `1px solid ${COMM.bordure}`, display: "flex", flexDirection: "column", gap: 8 }}>
                    <Text preset="bodySm" color={COLORS.textPrimary}>{t("ui.messagerieArchiverConfirmation")}</Text>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      <Button type="button" label={t("ui.messagerieConfirmerArchivage")} loading={archiver.isPending} onClick={() => archiver.mutate()} />
                      <Button type="button" variant="outline" label={t("ui.messagerieAnnuler")} onClick={() => setConfirmerArchivage(false)} />
                    </div>
                  </div>
                ) : null}

                {aBloquer ? (
                  <div role="alertdialog" aria-label={t("ui.messagerieBloquer")} style={{ marginTop: 8, padding: "10px 12px", borderRadius: 8, background: COMM.danger, border: `1px solid ${COMM.dangerBordure}`, display: "flex", flexDirection: "column", gap: 8 }}>
                    <Text preset="bodySm" color={COLORS.textPrimary}>{t("ui.messagerieBloquerConfirmation")}</Text>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      <Button type="button" label={t("ui.messagerieConfirmerBlocage")} loading={bloquer.isPending} onClick={() => bloquer.mutate(aBloquer)} />
                      <Button type="button" variant="outline" label={t("ui.messagerieAnnuler")} onClick={() => setABloquer(null)} />
                    </div>
                  </div>
                ) : null}

                {voirBloques ? (
                  <div aria-label={t("ui.messagerieBloques")} style={{ marginTop: 8, padding: "10px 12px", borderRadius: 8, background: COMM.fond, border: `1px solid ${COMM.bordure}`, display: "flex", flexDirection: "column", gap: 6 }}>
                    <Text preset="bodySm" color={COLORS.textPrimary} style={{ fontWeight: 600 }}>{t("ui.messagerieBloques")}</Text>
                    {blocagesQuery.isLoading ? <LoadingState count={1} height={30} /> : null}
                    {blocagesQuery.error ? <ErrorState error={blocagesQuery.error} /> : null}
                    {blocagesQuery.data && (blocagesQuery.data.items ?? []).length === 0 ? (
                      <Text preset="caption" color={COLORS.slateGray}>{t("ui.messagerieAucunBloque")}</Text>
                    ) : null}
                    {(blocagesQuery.data?.items ?? []).map((b) => (
                      <div key={b.userId} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                        <Text preset="caption" color={COLORS.textPrimary} style={{ minWidth: 0, overflowWrap: "anywhere" }}>{nomBloque(b, t("ui.messagerieUtilisateurBloque"))}</Text>
                        <Button type="button" variant="outline" label={t("ui.messagerieDebloquer")} loading={debloquer.isPending && debloquer.variables === b.userId} onClick={() => debloquer.mutate(b.userId)} />
                      </div>
                    ))}
                  </div>
                ) : null}

                {activeConv?.subjectType === "GROUP" && activeConv.participants ? (
                  <div style={{ padding: "8px 10px", background: COMM.fond, borderRadius: 8, marginTop: 8, display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
                    {activeConv.participants.map((p) => (
                      <span key={p.id} style={{ display: "inline-flex", alignItems: "center", gap: 4, background: COMM.bordure, borderRadius: 999, padding: "2px 8px", fontSize: 11 }}>
                        {p.name}{p.id === activeConv.adminOrgId ? " (Admin)" : ""}
                        {activeConv.adminOrgId === myOrgId && p.id !== myOrgId ? (
                          <button type="button" onClick={() => removeMember.mutate(p.id)} style={{ border: "none", background: "transparent", cursor: "pointer", color: COMM.surDanger, fontWeight: 700 }}>×</button>
                        ) : null}
                      </span>
                    ))}
                    {activeConv.adminOrgId === myOrgId ? (
                      <select value={memberToAdd} onChange={(e) => { if (e.target.value) addMember.mutate(e.target.value); }} style={{ fontSize: 11, padding: "2px 6px", borderRadius: 6 }}>
                        <option value="">+ Ajouter un membre...</option>
                        {(contactsQuery.data?.items ?? []).filter((c) => !activeConv.participants?.some((p) => p.id === c.id)).map((c) => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                      </select>
                    ) : null}
                  </div>
                ) : null}

                <div style={{ flex: 1, overflowY: "auto", overflowX: "hidden", display: "flex", flexDirection: "column", gap: 10, padding: estTelephone ? "12px 2px" : "14px 4px", maxHeight: estTelephone ? "60vh" : 420 }}>
                  {threadQuery.isLoading ? <LoadingState count={3} height={50} /> : construireFilWeb(messages, { maintenant: Date.now(), locale: fr ? 'fr' : 'en' }).map((el) => {
                    if (el.kind === 'jour') {
                      return (
                        <div key={el.key} role="heading" aria-level={3} data-testid="separateur-jour" style={{ alignSelf: "center", margin: "6px 0" }}>
                          <span style={{ display: "inline-block", background: COMM.surface, border: `1px solid ${COMM.bordure}`, borderRadius: 999, padding: "4px 12px", fontSize: 12, color: COLORS.slateGray }}>{el.libelle}</span>
                        </div>
                      );
                    }
                    const m = el.message;
                    const isMine = m.senderId === userId;
                    return (
                      <div key={m.id} style={{ alignSelf: isMine ? "flex-end" : "flex-start", maxWidth: estTelephone ? "88%" : "78%", minWidth: 0, padding: estTelephone ? "8px 12px" : "10px 14px", borderRadius: 12, background: isMine ? COLORS.paleGreen : COMM.surfaceDouce }}>
                        <Text preset="bodySm" color={COLORS.textPrimary} style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{m.body}</Text>
                        {m.attachments.map((att, idx) => (
                          <div key={idx} style={{ marginTop: 6 }}>
                            {m.body === "Note vocale" || /\.(webm|m4a|mp3|ogg|wav)$/i.test(att) ? (
                              <audio controls src={m.attachmentUrls?.[idx] ?? att} style={{ maxWidth: "100%", height: 34 }} />
                            ) : (
                              <a href={m.attachmentUrls?.[idx] ?? att} target="_blank" rel="noreferrer" style={{ fontSize: 12, color: COLORS.forestGreen, overflowWrap: "anywhere", display: "inline-block", ...(estTelephone ? { padding: "6px 0" } : {}) }}>Ouvrir la pièce jointe {idx + 1}</a>
                            )}
                          </div>
                        ))}
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: estTelephone ? 4 : 10, marginTop: 4 }}>
                          <Text preset="caption" color={COLORS.slateGray} style={{ whiteSpace: "nowrap" }}>{el.heure}</Text>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: estTelephone ? 2 : 8 }}>
                            {ouverte ? (
                              <button type="button" onClick={() => setReplyTo({ id: m.id, body: m.body })} style={styleActionBulle(COLORS.forestGreen)}>Répondre</button>
                            ) : null}
                            {canWrite && peutBloquer(m.senderId, userId) ? (
                              <button type="button" onClick={() => { setAvis(null); setABloquer(m.senderId); }} style={styleActionBulle(COMM.surDanger)}>{t("ui.messagerieBloquer")}</button>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {replyTo ? (
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, background: COLORS.paleGreen, padding: "6px 10px", borderRadius: 8, marginBottom: 8 }}>
                    <Text preset="caption" color={COLORS.forestGreen} style={{ minWidth: 0, overflowWrap: "anywhere" }}>Réponse à : « {replyTo.body.slice(0, 70)} »</Text>
                    <button type="button" onClick={() => setReplyTo(null)} style={{ border: "none", background: "transparent", cursor: "pointer", flexShrink: 0, ...(estTelephone ? { minWidth: 36, minHeight: 36 } : {}) }}>✕</button>
                  </div>
                ) : null}

                {avis ? (
                  <div role="status" style={{ marginBottom: 8, padding: "8px 10px", borderRadius: 8, background: COLORS.paleGreen }}>
                    <Text preset="caption" color={COLORS.forestGreen}>{avis}</Text>
                  </div>
                ) : null}

                {error ? <div style={{ marginBottom: 8 }}><ErrorState error={error} /></div> : null}

                {bandeauFermee ? (
                  <div role="status" style={{ padding: "10px 12px", borderRadius: 8, background: COMM.surfaceDouce, border: `1px solid ${COMM.bordure}` }}>
                    <Text preset="bodySm" color={COLORS.slateGray}>{bandeauFermee}</Text>
                  </div>
                ) : (
                <form onSubmit={(e) => { e.preventDefault(); if (draft.trim()) sendMsg.mutate(undefined); }} style={{ display: "flex", gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                  <div style={{ flex: estTelephone ? "1 1 100%" : 1, minWidth: estTelephone ? 0 : 200 }}>
                    <Input label={t("ui.message")} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={t("ui.ecrivezVotreMessage")} maxLength={3000} />
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,application/pdf,audio/*"
                    style={{ display: "none" }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void uploadBlobAndSend(file, file.name, file.type || "application/octet-stream", file.type.startsWith("image/") ? "IMAGE" : "DOCUMENT", "Fichier : " + file.name);
                    }}
                  />
                  <Button type="button" variant="outline" label="Fichier" loading={uploading} onClick={() => fileInputRef.current?.click()} />
                  <Button type="button" variant={recording ? "primary" : "outline"} label={recording ? "Stop" : "Vocal"} loading={uploading} onClick={() => void toggleRecording()} />
                  <Button type="submit" label={t("ui.envoyer")} loading={sendMsg.isPending} disabled={!draft.trim()} />
                </form>
                )}
              </>
            )}
          </Card>
        </div>
      </AuthGate>
    </Section>
  );
}
