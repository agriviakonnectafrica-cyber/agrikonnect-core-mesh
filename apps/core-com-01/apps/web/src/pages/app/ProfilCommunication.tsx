import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { AuthGate, Button, Card, ErrorState, Input, LoadingState, Section, Text } from '@/components/ui';
import { initiales, teinte } from '@/features/messaging/listeConversations';
import { brouillonDepuisProfil, differencesProfil, heureValide, type BrouillonProfil, type VisibiliteVuA } from '@/features/commProfile/logiqueProfil';
import { contactsDepuisConversations } from '@/features/status/logiqueStatuts';
import { useI18n } from '@/i18n';
import { commProfileApi, messagingApi, pushDevicesApi, smsApi, type ProfilCommunication as Profil } from '@/services/endpoints';
import { queryKeys } from '@/services/query';
import { selectIsAuthenticated, useAuthStore } from '@/store/auth';
import { COLORS, COMM } from '@/theme';

const TYPES_AVATAR = ['image/jpeg', 'image/png', 'image/webp'];
const TAILLE_MAX_AVATAR = 5 * 1024 * 1024;

/**
 * Onglet PROFIL (Web) — profil de COMMUNICATION uniquement (≠ profil métier
 * V1) : nom affiché, avatar, humeur, visibilité (vu à / accusés de lecture /
 * audience des statuts), heures silencieuses, opt-in SMS, appareils Push.
 */
export default function ProfilCommunication() {
  const { locale } = useI18n();
  const fr = locale !== 'en';
  const authentifie = useAuthStore(selectIsAuthenticated);
  const qc = useQueryClient();
  const profil = useQuery({ queryKey: queryKeys.commProfile, queryFn: () => commProfileApi.get().then((r) => r.data), enabled: authentifie });
  const conversations = useQuery({
    queryKey: queryKeys.messaging.conversations,
    queryFn: () => messagingApi.conversations({ limit: 80 }).then((r) => r.data),
    enabled: authentifie,
  });
  const contacts = contactsDepuisConversations(((conversations.data as { items?: never[] } | undefined)?.items ?? []) as never[]);
  const [brouillon, setBrouillon] = useState<BrouillonProfil | null>(null);
  useEffect(() => {
    if (profil.data) setBrouillon(brouillonDepuisProfil(profil.data));
  }, [profil.data]);
  const maj = (p: Partial<BrouillonProfil>) => setBrouillon((b) => (b ? { ...b, ...p } : b));
  const corps = useMemo(() => (profil.data && brouillon ? differencesProfil(profil.data, brouillon) : {}), [profil.data, brouillon]);
  const heuresInvalides = Boolean(brouillon?.quietEnabled && (!heureValide(brouillon.quietStart) || !heureValide(brouillon.quietEnd)));
  const audienceVide = brouillon?.statusPrivacy === 'SELECTED' && brouillon.statusAudienceOrgIds.length === 0;
  const modifie = Object.keys(corps).length > 0;

  const rafraichir = (p: Profil) => qc.setQueryData(queryKeys.commProfile, p);
  const enregistrer = useMutation({ mutationFn: () => commProfileApi.update(corps).then((r) => r.data), onSuccess: rafraichir });
  const avatar = useMutation({
    mutationFn: async (f: File) => {
      if (!TYPES_AVATAR.includes(f.type)) throw new Error(fr ? 'Format accepté : JPEG, PNG ou WebP.' : 'Accepted: JPEG, PNG or WebP.');
      if (f.size > TAILLE_MAX_AVATAR) throw new Error(fr ? 'Image trop lourde (5 Mo max).' : 'Image too large (5 MB max).');
      const ticket = await commProfileApi.avatarUploadUrl({ mimeType: f.type, sizeBytes: f.size });
      const depot = await fetch(ticket.data.uploadUrl, { method: 'PUT', body: f, headers: { 'Content-Type': f.type } });
      if (!depot.ok) throw new Error(`Dépôt refusé (${depot.status})`);
      return commProfileApi.update({ avatarKey: ticket.data.media.storageKey }).then((r) => r.data);
    },
    onSuccess: rafraichir,
  });
  const retirerAvatar = useMutation({ mutationFn: () => commProfileApi.update({ avatarKey: null }).then((r) => r.data), onSuccess: rafraichir });
  const sms = useMutation({
    mutationFn: (activer: boolean) => (activer ? smsApi.grant(profil.data?.sms.purpose) : smsApi.withdraw(profil.data?.sms.purpose)),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.commProfile }),
  });
  const retirerAppareil = useMutation({
    mutationFn: (id: string) => pushDevicesApi.remove(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: queryKeys.commProfile }),
  });

  const p = profil.data;
  return (
    <Section>
      <AuthGate isAuthenticated={authentifie} title={fr ? 'Profil de communication' : 'Communication profile'} icon="◉">
        <div className="mx-auto flex max-w-[720px] flex-col gap-4 pb-6">
          <div>
            <Text preset="h3" color={COLORS.forestGreen}>{fr ? 'Profil de communication' : 'Communication profile'}</Text>
            <Text preset="bodySm" color={COLORS.slateGray}>
              {fr ? 'Ce que vos contacts voient dans Discussions, Statuts et Appels. Votre compte métier n’est pas modifié ici.' : 'What your contacts see in Chats, Status and Calls. Your business account is not changed here.'}
            </Text>
          </div>

          {profil.isLoading || !brouillon ? (profil.isError ? <ErrorState error={profil.error} onRetry={() => void profil.refetch()} /> : <LoadingState count={4} height={80} />) : p ? (
            <>
              <Bloc titre={fr ? 'Identité affichée' : 'Displayed identity'}>
                <div className="flex items-center gap-4">
                  {p.avatarUrl ? (
                    <img src={p.avatarUrl} alt="" width={72} height={72} style={{ width: 72, height: 72, borderRadius: '50%', objectFit: 'cover' }} />
                  ) : (
                    <span aria-hidden="true" style={{ width: 72, height: 72, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 24, fontWeight: 700, background: teinte(p.userId).fond, color: teinte(p.userId).texte }}>
                      {initiales(p.effectiveDisplayName)}
                    </span>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <label className="inline-flex min-h-[44px] cursor-pointer items-center rounded-full border px-4 text-[14px] font-semibold" style={{ borderColor: COLORS.livingGreen, color: COLORS.forestGreen }}>
                      {avatar.isPending ? '…' : fr ? 'Changer la photo' : 'Change photo'}
                      <input type="file" accept={TYPES_AVATAR.join(',')} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) avatar.mutate(f); e.target.value = ''; }} />
                    </label>
                    {p.avatarKey ? <Button variant="ghost" label={fr ? 'Retirer' : 'Remove'} onClick={() => retirerAvatar.mutate()} loading={retirerAvatar.isPending} /> : null}
                  </div>
                </div>
                {avatar.isError ? <Text preset="bodySm" color={COLORS.error}>{avatar.error instanceof Error ? avatar.error.message : 'Erreur'}</Text> : null}
                <Input label={fr ? 'Nom affiché' : 'Display name'} value={brouillon.displayName} maxLength={60}
                  onChange={(e) => maj({ displayName: e.target.value })}
                  hint={fr ? `Vide = nom du compte (${p.accountName ?? '—'})` : `Empty = account name (${p.accountName ?? '—'})`} />
                <Input label={fr ? 'Humeur' : 'Mood'} value={brouillon.mood} maxLength={80} onChange={(e) => maj({ mood: e.target.value })} />
                <div className="flex flex-wrap gap-2">
                  {p.moodSuggestions.map((h) => <Puce key={h} actif={brouillon.mood === h} onClick={() => maj({ mood: brouillon.mood === h ? '' : h })}>{h}</Puce>)}
                </div>
              </Bloc>

              <Bloc titre={fr ? 'Visibilité' : 'Visibility'}>
                <Text preset="bodyMd">{fr ? 'Qui voit ma dernière connexion' : 'Who sees my last seen'}</Text>
                <div role="radiogroup" className="flex flex-wrap gap-2">
                  {([['EVERYONE', fr ? 'Tout le monde' : 'Everyone'], ['CONTACTS', fr ? 'Mes contacts' : 'My contacts'], ['NOBODY', fr ? 'Personne' : 'Nobody']] as [VisibiliteVuA, string][]).map(([v, l]) => (
                    <Puce key={v} role="radio" actif={brouillon.lastSeen === v} onClick={() => maj({ lastSeen: v })}>{l}</Puce>
                  ))}
                </div>
                <Bascule actif={brouillon.readReceipts} onChange={(v) => maj({ readReceipts: v })} libelle={fr ? 'Accusés de lecture' : 'Read receipts'}
                  aide={fr ? 'Désactivés : vos contacts ne voient pas vos lectures, et vous ne voyez pas les leurs.' : 'Off: contacts don’t see your reads and you don’t see theirs.'} />
                <Text preset="bodyMd">{fr ? 'Qui voit mes statuts (par défaut)' : 'Who sees my status (default)'}</Text>
                <div role="radiogroup" className="flex flex-wrap gap-2">
                  <Puce role="radio" actif={brouillon.statusPrivacy === 'ALL_CONTACTS'} onClick={() => maj({ statusPrivacy: 'ALL_CONTACTS' })}>{fr ? 'Tous mes contacts' : 'All contacts'}</Puce>
                  <Puce role="radio" actif={brouillon.statusPrivacy === 'SELECTED'} onClick={() => maj({ statusPrivacy: 'SELECTED' })}>{fr ? 'Contacts choisis' : 'Selected contacts'}</Puce>
                </div>
                {brouillon.statusPrivacy === 'SELECTED' ? (
                  <div className="flex flex-wrap gap-2">
                    {contacts.length === 0 ? <Text preset="bodySm" color={COLORS.slateGray}>{fr ? 'Aucun contact de discussion directe.' : 'No direct-chat contacts.'}</Text> : contacts.map((c) => {
                      const pris = brouillon.statusAudienceOrgIds.includes(c.organizationId);
                      return (
                        <Puce key={c.organizationId} role="checkbox" actif={pris}
                          onClick={() => maj({ statusAudienceOrgIds: pris ? brouillon.statusAudienceOrgIds.filter((x) => x !== c.organizationId) : [...brouillon.statusAudienceOrgIds, c.organizationId] })}>
                          {pris ? '✓ ' : ''}{c.nom}
                        </Puce>
                      );
                    })}
                  </div>
                ) : null}
              </Bloc>

              <Bloc titre={fr ? 'Heures silencieuses' : 'Quiet hours'}>
                <Bascule actif={brouillon.quietEnabled} onChange={(v) => maj({ quietEnabled: v })} libelle={fr ? 'Activer' : 'Enable'}
                  aide={fr ? 'Pas de notification Push ni SMS pendant la plage. Les appels entrants et codes OTP passent toujours.' : 'No Push/SMS notifications during the window. Incoming calls and OTP still go through.'} />
                {brouillon.quietEnabled ? (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <Input label={fr ? 'Début' : 'Start'} type="time" value={brouillon.quietStart} onChange={(e) => maj({ quietStart: e.target.value })} error={heureValide(brouillon.quietStart) ? undefined : 'HH:MM'} />
                    <Input label={fr ? 'Fin' : 'End'} type="time" value={brouillon.quietEnd} onChange={(e) => maj({ quietEnd: e.target.value })} error={heureValide(brouillon.quietEnd) ? undefined : 'HH:MM'} />
                    <Input label={fr ? 'Fuseau' : 'Time zone'} value={brouillon.timezone} onChange={(e) => maj({ timezone: e.target.value })} hint="Africa/Abidjan" />
                  </div>
                ) : null}
                {p.quietHours.activeNow ? <Text preset="bodySm" color={COLORS.forestGreen}>{fr ? 'Silence actif en ce moment.' : 'Quiet hours active now.'}</Text> : null}
              </Bloc>

              <div className="flex items-center gap-3">
                <Button label={fr ? 'Enregistrer' : 'Save'} onClick={() => enregistrer.mutate()} disabled={!modifie || heuresInvalides || audienceVide} loading={enregistrer.isPending} />
                <span role={enregistrer.isError ? 'alert' : 'status'} className="text-[13px]" style={{ color: enregistrer.isError ? COLORS.error : COLORS.slateGray }}>
                  {enregistrer.isError ? (enregistrer.error instanceof Error ? enregistrer.error.message : 'Erreur')
                    : audienceVide ? (fr ? 'Choisissez au moins un contact.' : 'Pick at least one contact.')
                    : enregistrer.isSuccess && !modifie ? (fr ? 'Enregistré.' : 'Saved.') : modifie ? (fr ? 'Modifications non enregistrées' : 'Unsaved changes') : ''}
                </span>
              </div>

              <Bloc titre="SMS">
                <Bascule actif={p.sms.optedIn} onChange={(v) => sms.mutate(v)} libelle={fr ? 'Recevoir les notifications par SMS' : 'Receive SMS notifications'}
                  aide={fr ? 'Consentement explicite, retirable à tout moment (réponse STOP).' : 'Explicit consent, withdraw any time (reply STOP).'} desactive={sms.isPending} />
                {sms.isError ? <Text preset="bodySm" color={COLORS.error}>{sms.error instanceof Error ? sms.error.message : 'Erreur'}</Text> : null}
              </Bloc>

              <Bloc titre={fr ? 'Appareils Push' : 'Push devices'}>
                {!p.push.available ? <Text preset="bodySm" color={COLORS.slateGray}>{fr ? 'Push non configuré sur ce serveur.' : 'Push not configured on this server.'}</Text> : null}
                {p.push.devices.length === 0 ? (
                  <Text preset="bodySm" color={COLORS.slateGray}>{fr ? 'Aucun appareil enregistré. Ouvrez l’application mobile pour en ajouter un.' : 'No device yet. Open the mobile app to register one.'}</Text>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {p.push.devices.map((d) => (
                      <li key={d.id} className="flex items-center gap-3">
                        <span className="flex-1">
                          <strong>{d.platform === 'IOS' ? 'iPhone' : 'Android'}</strong> · {d.provider} · …{d.tokenSuffix}
                          {d.lastSeenAt ? <span style={{ color: COLORS.slateGray }}> · {new Date(d.lastSeenAt).toLocaleDateString(locale)}</span> : null}
                        </span>
                        <Button variant="ghost" size="sm" label={fr ? 'Retirer' : 'Remove'} onClick={() => retirerAppareil.mutate(d.id)} loading={retirerAppareil.isPending && retirerAppareil.variables === d.id} />
                      </li>
                    ))}
                  </ul>
                )}
                <Link to="/notifications/preferences" className="text-[14px] font-semibold" style={{ color: COMM.accent }}>
                  {fr ? 'Préférences de notification →' : 'Notification preferences →'}
                </Link>
              </Bloc>
            </>
          ) : null}
        </div>
      </AuthGate>
    </Section>
  );
}

function Bloc({ titre, children }: { titre: string; children: ReactNode }) {
  return (
    <Card tone="white">
      <div className="flex flex-col gap-3">
        <Text preset="overline" color={COLORS.slateGray}>{titre}</Text>
        {children}
      </div>
    </Card>
  );
}

function Puce({ actif, onClick, children, role = 'button' }: { actif: boolean; onClick: () => void; children: ReactNode; role?: 'button' | 'radio' | 'checkbox' }) {
  return (
    <button type="button" role={role === 'button' ? undefined : role} aria-checked={role === 'button' ? undefined : actif} aria-pressed={role === 'button' ? actif : undefined} onClick={onClick}
      className="min-h-[40px] rounded-full border px-4 text-[13px]"
      style={{ borderColor: actif ? COMM.action : COMM.bordure, background: actif ? COMM.selection : COMM.surface, color: COMM.accent, fontWeight: actif ? 700 : 500, cursor: 'pointer' }}>
      {children}
    </button>
  );
}

function Bascule({ actif, onChange, libelle, aide, desactive = false }: { actif: boolean; onChange: (v: boolean) => void; libelle: string; aide?: string; desactive?: boolean }) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <input type="checkbox" role="switch" checked={actif} disabled={desactive} onChange={(e) => onChange(e.target.checked)} className="mt-1 h-5 w-5" style={{ accentColor: COLORS.livingGreen }} />
      <span>
        <span className="block font-semibold" style={{ color: COLORS.textPrimary }}>{libelle}</span>
        {aide ? <span className="block text-[13px]" style={{ color: COLORS.slateGray }}>{aide}</span> : null}
      </span>
    </label>
  );
}
