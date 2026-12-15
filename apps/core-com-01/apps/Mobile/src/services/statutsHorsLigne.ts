import { useEffect, useState } from 'react';
import { onlineManager } from '@tanstack/react-query';

import { localDb } from '@/db/database';
import type { StatusOutboxItem } from '@/db/models';
import { ulid } from '@/lib/ulid';
import { statusApi, type NouveauStatut } from '@/services/api/endpoints';
import { RequestError } from '@/services/api/types';
import { queryClient, queryKeys } from '@/services/query';
import { useAuthStore } from '@/store/auth';
import {
  delaiNouvelEssai,
  filtrerExpires,
  refusDefinitif,
  type ListeStatuts,
  type Statut,
} from '@/features/status/logiqueStatuts';

/**
 * Statuts HORS LIGNE (CORE-MESH : le client garde son cache et sa file ; le
 * serveur reste seul juge de l'expiration et de l'audience).
 *
 *  - lecture : chaque réponse `GET /statuses` est gardée dans SQLite
 *    (`status_cache`) ; sans réseau, ce cache est servi APRÈS retrait des
 *    statuts expirés (`filtrerExpires`) : un statut de plus de 24 h ne
 *    s'affiche jamais, même hors ligne ;
 *  - écriture : un statut créé sans réseau est mis en file (`status_outbox`)
 *    avec son `localTempId` et son fichier local ; OfflineSyncEngine le rejoue
 *    (dépôt du média, puis `POST /statuses`). Le serveur reconnaît le
 *    `localTempId` : un rejeu après réponse perdue ne crée jamais de doublon.
 */

/** Lecture : réseau d'abord, cache SQLite (filtré) si le réseau manque. */
export async function chargerStatuts(): Promise<ListeStatuts & { horsLigne?: boolean }> {
  try {
    const { data } = await statusApi.list();
    const tous = [...data.mine.statuses, ...data.recent.flatMap((g) => g.statuses), ...data.viewed.flatMap((g) => g.statuses)];
    const premiere = tous.reduce((min, s) => Math.min(min, new Date(s.expiresAt).getTime()), Number.MAX_SAFE_INTEGER);
    await localDb.saveStatusSnapshot(JSON.stringify(data), premiere === Number.MAX_SAFE_INTEGER ? 0 : premiere).catch(() => undefined);
    return data;
  } catch (erreur) {
    if (erreur instanceof RequestError && erreur.status !== 0) throw erreur;
    const brut = await localDb.getStatusSnapshot();
    if (!brut) throw erreur;
    return { ...filtrerExpires(JSON.parse(brut) as ListeStatuts), horsLigne: true };
  }
}

export interface BrouillonStatut extends Omit<NouveauStatut, 'mediaKey' | 'localTempId'> {
  localUri?: string | null;
  sizeBytes?: number;
}

/** Statut en file → forme affichable (« en attente d'envoi »). */
export function statutEnAttente(item: StatusOutboxItem, userId: string): Statut {
  const corps = JSON.parse(item.payload_json) as NouveauStatut;
  const cree = new Date(item.created_at);
  return {
    id: item.local_temp_id,
    userId,
    organizationId: '',
    kind: corps.kind,
    text: corps.text ?? null,
    backgroundColor: corps.backgroundColor ?? null,
    font: corps.font ?? null,
    mediaMimeType: item.media_mime_type,
    mediaUrl: null,
    localUri: item.local_media_uri,
    durationMs: corps.durationMs ?? null,
    caption: corps.caption ?? null,
    privacy: corps.privacy ?? 'ALL_CONTACTS',
    createdAt: cree.toISOString(),
    expiresAt: new Date(cree.getTime() + 24 * 3600 * 1000).toISOString(),
    viewed: true,
    viewCount: 0,
    pending: true,
  };
}

/**
 * Publie : mise en file locale PUIS déclenchement de la synchronisation.
 * En ligne, l'envoi part aussitôt ; hors ligne, il partira au retour du réseau.
 */
export async function publierStatut(brouillon: BrouillonStatut): Promise<string> {
  const localTempId = `st_${ulid()}`;
  let uri = brouillon.localUri ?? null;
  const { offlineSyncEngine } = await import('./OfflineSyncEngine');
  if (uri) {
    const extension = brouillon.kind === 'AUDIO' ? 'm4a' : 'jpg';
    uri = await offlineSyncEngine.persistMediaLocally(uri, `statut_${localTempId}.${extension}`).catch(() => uri);
  }
  const { localUri: _l, sizeBytes, ...corps } = brouillon;
  await localDb.enqueueStatus({
    local_temp_id: localTempId,
    payload_json: JSON.stringify({ ...corps, localTempId }),
    local_media_uri: uri,
    media_mime_type: brouillon.mediaMimeType ?? null,
    media_size_bytes: sizeBytes ?? 0,
    status: 'PENDING',
    retry_count: 0,
    next_retry_at: 0,
    error_message: null,
    created_at: Date.now(),
  });
  void queryClient.invalidateQueries({ queryKey: queryKeys.statuses });
  void offlineSyncEngine.triggerSync();
  return localTempId;
}

async function deposerMedia(item: StatusOutboxItem, corps: NouveauStatut): Promise<NouveauStatut> {
  if (corps.mediaKey || !item.local_media_uri) return corps;
  const fichier = await fetch(item.local_media_uri);
  const blob = await fichier.blob();
  const ticket = await statusApi.uploadUrl({ mimeType: item.media_mime_type ?? blob.type, sizeBytes: item.media_size_bytes || blob.size });
  const depot = await fetch(ticket.data.uploadUrl, { method: 'PUT', body: blob, headers: { 'Content-Type': item.media_mime_type ?? blob.type } });
  if (!depot.ok) throw new Error(`Dépôt du média refusé (${depot.status})`);
  const avecCle = { ...corps, mediaKey: ticket.data.media.storageKey, mediaMimeType: ticket.data.media.mimeType };
  // Clé gardée : un nouvel essai ne redépose pas le fichier.
  await localDb.updateStatusOutbox(item.local_temp_id, { payload_json: JSON.stringify(avecCle), status: 'UPLOADED' });
  return avecCle;
}

/** Rejoue la file (appelé par OfflineSyncEngine.triggerSync). Jamais bloquant. */
export async function traiterFileStatuts(maintenant = Date.now()): Promise<{ envoyes: number; echecs: number }> {
  let envoyes = 0;
  let echecs = 0;
  const file = await localDb.listStatusOutbox();
  for (const item of file) {
    if (item.status === 'FAILED' || item.next_retry_at > maintenant) continue;
    if (!onlineManager.isOnline()) break;
    try {
      const corps = await deposerMedia(item, JSON.parse(item.payload_json) as NouveauStatut);
      await statusApi.publish(corps);
      await localDb.deleteStatusOutbox(item.local_temp_id);
      envoyes += 1;
    } catch (erreur) {
      echecs += 1;
      const statut = erreur instanceof RequestError ? erreur.status : 0;
      const message = erreur instanceof Error ? erreur.message : 'Échec réseau';
      if (refusDefinitif(statut)) {
        await localDb.updateStatusOutbox(item.local_temp_id, { status: 'FAILED', error_message: message });
      } else {
        const tentatives = item.retry_count + 1;
        await localDb.updateStatusOutbox(item.local_temp_id, {
          retry_count: tentatives,
          next_retry_at: Date.now() + delaiNouvelEssai(tentatives),
          error_message: message,
        });
      }
    }
  }
  if (envoyes) void queryClient.invalidateQueries({ queryKey: queryKeys.statuses });
  return { envoyes, echecs };
}

/** Abandonne un statut refusé ou en attente (choix de l'utilisateur). */
export const abandonnerStatut = (localTempId: string) => localDb.deleteStatusOutbox(localTempId);

/** Relance immédiate d'un statut en attente. */
export async function renvoyerStatut(localTempId: string): Promise<void> {
  await localDb.updateStatusOutbox(localTempId, { status: 'PENDING', next_retry_at: 0, error_message: null });
  const { offlineSyncEngine } = await import('./OfflineSyncEngine');
  void offlineSyncEngine.triggerSync();
}

/** Statuts en file, rafraîchis à chaque changement de la base locale. */
export function useStatutsEnAttente(): { items: Statut[]; bruts: StatusOutboxItem[] } {
  const userId = useAuthStore((s) => s.user?.id ?? 'moi');
  const [bruts, setBruts] = useState<StatusOutboxItem[]>([]);
  useEffect(() => {
    let actif = true;
    const relire = () => {
      void localDb.listStatusOutbox().then((l) => {
        if (actif) setBruts(l);
      }).catch(() => undefined);
    };
    relire();
    const fin = localDb.subscribe(relire);
    return () => {
      actif = false;
      fin();
    };
  }, []);
  return { items: bruts.map((b) => statutEnAttente(b, userId)), bruts };
}
