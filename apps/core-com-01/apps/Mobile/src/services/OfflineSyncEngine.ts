import { AppState, type AppStateStatus, Platform } from 'react-native';
import NetInfo, { type NetInfoState } from '@react-native-community/netinfo';
import * as FileSystem from 'expo-file-system/legacy';

import { localDb } from '@/db/database';
import type { LocalMessage, MessageContentType } from '@/db/models';
import { api } from '@/services/api/http';
import { creerMoteurMessages } from '@/services/fileMessagesCoeur';
import { useAuthStore } from '@/store/auth';
import { rejouerEcritures } from '@/services/ecrituresHorsLigne';
import { traiterFileStatuts } from '@/services/statutsHorsLigne';
import { ROUTE_TIRAGE_MESSAGES, tirerToutesLesPages, type ReponseTirage } from '@/services/syncPull';

const MAX_BACKOFF_MS = 60_000;
const BASE_BACKOFF_MS = 2_000;
const LAST_PULLED_KEY = 'comms_last_pulled_at';

/**
 * Moteur UNIQUE de file des messages (@agrikonnect/offline-core), branché sur
 * la base locale. opId = localTempId ; envoi REST idempotent ; un refus
 * définitif (403/404/409/422) n'est jamais réessayé, une panne l'est.
 */
const fileMessages = creerMoteurMessages({
  persistance: {
    lire: (opId) => localDb.getSyncOperation(opId),
    ecrire: (op) => localDb.putSyncOperation(op),
    toutes: () => localDb.listSyncOperations(),
  },
  effets: {
    echecTemporaire: (localTempId, tentatives, message) =>
      localDb.markOutboxRetry(localTempId, tentatives, Date.now() + computeExponentialBackoffMs(tentatives), message),
    refusDefinitif: (localTempId, motif) => localDb.markMessageRejected(localTempId, motif),
  },
  poster: async (conversationId, corps) =>
    (await api.post<{ id: string; createdAt?: string }>('/messaging/conversations/' + conversationId + '/messages', corps)).data,
  surAccuse: (localTempId, serverId, horodatage) => localDb.markMessageSent(localTempId, serverId, horodatage),
});

/** Utilisateur courant (traçabilité de l'opération). */
const utilisateurCourant = (): string => useAuthStore.getState().user?.id ?? 'local-user';

export function computeExponentialBackoffMs(retryCount: number): number {
  const exp = Math.min(retryCount, 5);
  return Math.min(BASE_BACKOFF_MS * Math.pow(2, exp), MAX_BACKOFF_MS);
}

class OfflineSyncEngine {
  private started = false;
  private isOnline = true;
  private isSyncing = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeNetInfo: (() => void) | null = null;
  private appStateSub: { remove: () => void } | null = null;
  private statusListeners = new Set<(online: boolean, syncing: boolean) => void>();

  subscribeStatus(listener: (online: boolean, syncing: boolean) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.isOnline, this.isSyncing);
    return () => { this.statusListeners.delete(listener); };
  }

  private emitStatus(): void {
    this.statusListeners.forEach((fn) => {
      try { fn(this.isOnline, this.isSyncing); } catch { /* noop */ }
    });
  }

  getNetworkState(): { isOnline: boolean; isSyncing: boolean } {
    return { isOnline: this.isOnline, isSyncing: this.isSyncing };
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    void localDb.ensureInitialized();

    this.unsubscribeNetInfo = NetInfo.addEventListener((state: NetInfoState) => {
      const reachable = Boolean(state.isConnected) && state.isInternetReachable !== false;
      const becameOnline = !this.isOnline && reachable;
      this.isOnline = reachable;
      this.emitStatus();
      if (becameOnline || reachable) {
        void this.triggerSync();
      }
    });

    this.appStateSub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (nextState === 'active') {
        void this.triggerSync();
      }
    });

    void this.triggerSync();
  }

  stop(): void {
    this.started = false;
    this.unsubscribeNetInfo?.();
    this.unsubscribeNetInfo = null;
    this.appStateSub?.remove();
    this.appStateSub = null;
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  /**
   * Copie un fichier temporaire (audio, photo, PDF) dans le stockage persistant
   * du téléphone (FileSystem.documentDirectory) pour résister aux coupures réseau.
   */
  async persistMediaLocally(tempUri: string, filename: string): Promise<string> {
    if (Platform.OS === 'web' || !FileSystem.documentDirectory) {
      return tempUri;
    }
    const dir = FileSystem.documentDirectory + 'offline_media/';
    const info = await FileSystem.getInfoAsync(dir);
    if (!info.exists) {
      await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
    }
    const safeName = Date.now() + '_' + filename.replace(/[^A-Za-z0-9._-]/g, '_');
    const destUri = dir + safeName;
    await FileSystem.copyAsync({ from: tempUri, to: destUri });
    return destUri;
  }

  /**
   * Optimistic UI : écrit immédiatement en base locale (statut PENDING/UPLOADING)
   * et déclenche le worker de synchronisation si le réseau est disponible.
   */
  async sendMessageOptimistic(input: {
    roomId: string;
    content: string;
    type?: MessageContentType;
    localMediaUri?: string | null;
    mediaMeta?: { filename: string; mimeType: string; kind: 'AUDIO' | 'IMAGE' | 'DOCUMENT'; sizeBytes: number };
  }): Promise<LocalMessage> {
    const userId = useAuthStore.getState().user?.id ?? 'local-user';
    let persistedUri = input.localMediaUri ?? null;
    if (persistedUri && input.mediaMeta) {
      persistedUri = await this.persistMediaLocally(persistedUri, input.mediaMeta.filename);
    }

    const msg = await localDb.enqueueOptimisticMessage({
      roomId: input.roomId,
      senderId: userId,
      type: input.type ?? (input.mediaMeta?.kind ?? 'TEXT'),
      content: input.content,
      localMediaUri: persistedUri,
      mediaMeta: input.mediaMeta,
    });

    // Sans média : l'opération part tout de suite dans la file partagée.
    // Avec média : elle est créée après le dépôt du fichier (processMediaUploadQueue).
    if (!persistedUri || !input.mediaMeta) {
      await fileMessages.enfiler({ localTempId: msg.local_temp_id, conversationId: input.roomId, body: input.content, attachments: [], userId });
    }

    if (this.isOnline) {
      void this.triggerSync();
    }
    return msg;
  }

  async triggerSync(): Promise<void> {
    if (this.isSyncing || !this.isOnline) return;
    if (useAuthStore.getState().status !== 'authenticated') return;

    this.isSyncing = true;
    this.emitStatus();
    try {
      await this.processMediaUploadQueue();
      await this.reprendreFileHistorique();
      await fileMessages.envoyer();
      // Écritures métier faites hors ligne (exploitations, parcelles, récoltes…).
      await rejouerEcritures();
      // Statuts 24 h publiés hors ligne : média déposé, puis POST idempotent (localTempId).
      await traiterFileStatuts().catch((e) => console.warn('[sync] statuts :', e instanceof Error ? e.message : e));
      await this.pullServerDelta();
    } catch (err) {
      // Un échec de tirage (réseau, serveur) ne doit pas devenir un rejet non géré :
      // il sera retenté au prochain déclenchement (réseau, premier plan, minuterie).
      console.warn('[sync] tirage différé en échec :', err instanceof Error ? err.message : err);
    } finally {
      this.isSyncing = false;
      this.emitStatus();
      this.scheduleNextRetryIfNeeded();
    }
  }

  /**
   * Pipeline Médias : upload vers URL pré-signée R2/S3 avant émission du message,
   * puis suppression du fichier temporaire local une fois confirmé.
   */
  private async processMediaUploadQueue(): Promise<void> {
    const pendingMedia = await localDb.getPendingMediaUploads();
    for (const item of pendingMedia) {
      if (!this.isOnline) break;
      try {
        // POST /messaging/attachments/upload-url : URL signée d'envoi au
        // stockage (type MIME et taille contrôlés par le serveur). L'ancienne
        // route V1 /media/upload-url (+ /confirm) n'existe pas ici.
        const presign = await api.post<{ media: { id: string; storageKey: string }; uploadUrl: string }>(
          '/messaging/attachments/upload-url',
          // MSG-01 levée : `conversationId` range la clé dans l'espace d'envoi de CE fil (organisation ou espace personnel).
          { filename: item.filename, mimeType: item.mime_type, sizeBytes: item.size_bytes, kind: item.kind, ...(item.room_id ? { conversationId: item.room_id } : {}) },
        );

        const fileResp = await fetch(item.local_uri);
        const blob = await fileResp.blob();
        const putRes = await fetch(presign.data.uploadUrl, {
          method: 'PUT',
          body: blob,
          headers: { 'Content-Type': item.mime_type },
        });
        if (!putRes.ok) throw new Error('Échec upload média R2 (' + putRes.status + ')');

        // A3 : le serveur n'accepte QUE la clé de stockage (une URL, même
        // publique, est refusée « external_url_refused »).
        const remoteUrl = presign.data.media.storageKey;

        await localDb.markMediaUploaded(item.local_temp_id, remoteUrl);
        // Média déposé : le message entre dans la file partagée avec sa clé.
        const msg = await localDb.getMessageByTempId(item.local_temp_id);
        if (msg) {
          await fileMessages.enfiler({ localTempId: msg.local_temp_id, conversationId: msg.room_id, body: msg.content, attachments: [remoteUrl], userId: msg.sender_id });
        }
        // Le fichier local est CONSERVÉ : photo et note vocale restent
        // lisibles hors ligne sur l'appareil de l'expéditeur.
      } catch (err) {
        const nextRetry = item.retry_count + 1;
        const backoff = computeExponentialBackoffMs(nextRetry);
        await localDb.markOutboxRetry(item.local_temp_id, nextRetry, Date.now() + backoff, err instanceof Error ? err.message : 'Erreur média');
      }
    }
  }

  /**
   * Reprise des messages mis en file par une version précédente de
   * l'application (outbox_queue sans opération) : ils entrent dans le moteur
   * partagé avec le MÊME identifiant (localTempId), donc sans risque de doublon
   * côté serveur. Les messages dont le média n'est pas encore déposé attendent.
   */
  private async reprendreFileHistorique(): Promise<void> {
    const anciens = await localDb.getReadyOutboxItems(Number.MAX_SAFE_INTEGER);
    for (const item of anciens) {
      const msg = await localDb.getMessageByTempId(item.local_temp_id);
      if (!msg || (msg.local_media_uri && !msg.remote_media_url)) continue;
      await fileMessages.enfiler({
        localTempId: msg.local_temp_id,
        conversationId: msg.room_id,
        body: msg.content,
        attachments: msg.remote_media_url ? [msg.remote_media_url] : [],
        userId: msg.sender_id || utilisateurCourant(),
      });
    }
  }

  /**
   * Delta Sync : ne télécharge que les créations, mises à jour et suppressions
   * survenues depuis lastPulledAt. OFF-1 : route `/messaging/sync` ;
   * OFF-6 : toutes les pages (`hasMore`), curseur enregistré après chaque page.
   */
  async pullServerDelta(): Promise<void> {
    if (!this.isOnline) return;
    const rooms = await localDb.getRooms();
    const roomIds = rooms.map((r) => r.id);
    await tirerToutesLesPages({
      tirer: async (lastPulledAt) =>
        (await api.post<ReponseTirage>(ROUTE_TIRAGE_MESSAGES, { lastPulledAt, roomIds })).data,
      appliquer: (page) => localDb.applyServerDelta(page),
      lireCurseur: async () => {
        const brut = await localDb.getMeta(LAST_PULLED_KEY);
        return brut ? Number(brut) : 0;
      },
      ecrireCurseur: (curseur) => localDb.setMeta(LAST_PULLED_KEY, String(curseur)),
    });
  }

  private scheduleNextRetryIfNeeded(): void {
if (this.retryTimer) {
clearTimeout(this.retryTimer);
this.retryTimer = null;
}
void localDb.getReadyOutboxItems(Date.now() + MAX_BACKOFF_MS).then((items) => {
if (items.length === 0 || !this.isOnline) return;
const earliest = Math.min(...items.map((i) => i.next_retry_at));
const delay = Math.max(1000, earliest - Date.now());
this.retryTimer = setTimeout(() => { void this.triggerSync(); }, delay);
});
}

  async syncNow(): Promise<void> {
    await this.triggerSync();
  }
  async sendTextMessage(input: { roomId: string; senderId: string; senderOrgId?: string | null; content: string }) {
    const msg = await localDb.enqueueOptimisticMessage({ ...input, type: 'TEXT' });
    await fileMessages.enfiler({ localTempId: msg.local_temp_id, conversationId: input.roomId, body: input.content, attachments: [], userId: input.senderId });
    void this.triggerSync();
    return msg;
  }
}
export const offlineSyncEngine = new OfflineSyncEngine();
