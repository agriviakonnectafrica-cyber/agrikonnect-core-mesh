import { Platform } from 'react-native';
import type * as SQLiteTypes from 'expo-sqlite';
import { CREATE_TABLES_SQL, DB_NAME } from './schema';
import { newOpId, type Operation } from '@agrikonnect/offline-core';
import type { LocalMessage, LocalRoom, MediaUploadQueueItem, MessageContentType, MessageSyncStatus, OutboxQueueItem, StatusOutboxItem } from './models';
import { appliquerMessageServeur, cleLocaleExistante, type ExecuteurSql } from './deltaPlan';

export function generateUuidV4(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

type DbListener = () => void;

declare const require: (id: string) => any;

/**
 * expo-sqlite chargé À LA DEMANDE : un `import` en tête évaluait le module natif
 * au chargement de l'écran, et un binaire où `ExpoSQLite` n'est pas enregistré
 * faisait planter toute l'application (« Cannot find native module
 * 'ExpoSQLite' »). Sans SQLite, la base passe en mémoire (aucune persistance
 * entre deux lancements) au lieu de bloquer l'application.
 */
function chargerSqlite(): typeof SQLiteTypes | null {
  try {
    return require('expo-sqlite') as typeof SQLiteTypes;
  } catch (erreur) {
    console.warn('[db] SQLite indisponible, base locale en mémoire :', erreur instanceof Error ? erreur.message : erreur);
    return null;
  }
}

class LocalCommsDatabase {
  private sqliteDb: SQLiteTypes.SQLiteDatabase | null = null;
  private initPromise: Promise<void> | null = null;
  private listeners = new Set<DbListener>();

  private memRooms = new Map<string, LocalRoom>();
  private memMessages = new Map<string, LocalMessage>();
  private memOutbox = new Map<string, OutboxQueueItem>();
  private memMedia = new Map<string, MediaUploadQueueItem>();
  private memMeta = new Map<string, string>();
  private memDelivered = new Map<string, number>();
  private memStatusSnapshot: string | null = null;
  private memStatusOutbox = new Map<string, StatusOutboxItem>();
  /** Opérations du moteur partagé (repli mémoire / web). */
  private memOperations = new Map<string, Operation>();

  subscribe(listener: DbListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  notify(): void {
    this.listeners.forEach((fn) => {
      try { fn(); } catch { /* noop */ }
    });
  }

  async ensureInitialized(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      if (Platform.OS === 'web') {
        this.hydrateWebStorage();
        return;
      }
      const SQLite = chargerSqlite();
      if (!SQLite) return; // repli mémoire : les chemins `!this.sqliteDb` prennent le relais
      try {
        this.sqliteDb = await SQLite.openDatabaseAsync(DB_NAME);
      } catch (erreur) {
        console.warn('[db] ouverture SQLite impossible, base locale en mémoire :', erreur instanceof Error ? erreur.message : erreur);
        this.sqliteDb = null;
        return;
      }
      await this.sqliteDb.execAsync('PRAGMA journal_mode = WAL;');
      for (const sql of CREATE_TABLES_SQL) {
        await this.sqliteDb.execAsync(sql);
      }
    })();
    return this.initPromise;
  }

  private hydrateWebStorage(): void {
    try {
      const raw = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage.getItem('ak_offline_db_v1') : null;
      if (!raw) return;
      const parsed = JSON.parse(raw) as { rooms?: LocalRoom[]; messages?: LocalMessage[]; outbox?: OutboxQueueItem[]; media?: MediaUploadQueueItem[]; meta?: Record<string, string>; operations?: Operation[] };
      parsed.operations?.forEach((op) => this.memOperations.set(op.opId, op));
      parsed.rooms?.forEach((r) => this.memRooms.set(r.id, r));
      parsed.messages?.forEach((m) => this.memMessages.set(m.local_temp_id, m));
      parsed.outbox?.forEach((o) => this.memOutbox.set(o.local_temp_id, o));
      parsed.media?.forEach((mq) => this.memMedia.set(mq.local_temp_id, mq));
      if (parsed.meta) Object.entries(parsed.meta).forEach(([k, v]) => this.memMeta.set(k, v));
    } catch { /* noop */ }
  }

  private persistWebStorage(): void {
    if (Platform.OS !== 'web' || typeof globalThis.localStorage === 'undefined') return;
    try {
      globalThis.localStorage.setItem('ak_offline_db_v1', JSON.stringify({
        rooms: [...this.memRooms.values()],
        messages: [...this.memMessages.values()],
        outbox: [...this.memOutbox.values()],
        media: [...this.memMedia.values()],
        meta: Object.fromEntries(this.memMeta.entries()),
        operations: [...this.memOperations.values()],
      }));
    } catch { /* noop */ }
  }

  async getMeta(key: string): Promise<string | null> {
    await this.ensureInitialized();
    if (!this.sqliteDb) return this.memMeta.get(key) ?? null;
    const row = await this.sqliteDb.getFirstAsync<{ value: string }>('SELECT value FROM sync_meta WHERE key = ?', [key]);
    return row?.value ?? null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      this.memMeta.set(key, value);
      this.persistWebStorage();
      return;
    }
    await this.sqliteDb.runAsync('INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)', [key, value]);
  }

  async upsertRooms(rooms: LocalRoom[]): Promise<void> {
    if (rooms.length === 0) return;
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      rooms.forEach((r) => this.memRooms.set(r.id, r));
      this.persistWebStorage();
      this.notify();
      return;
    }
    for (const r of rooms) {
      await this.sqliteDb.runAsync(
        `INSERT OR REPLACE INTO rooms (id, subject_type, subject_id, title, subtitle, avatar_url, admin_org_id, participant_org_ids, unread_count, last_message_body, last_message_at, status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [r.id, r.subject_type, r.subject_id, r.title, r.subtitle, r.avatar_url, r.admin_org_id, JSON.stringify(r.participant_org_ids), r.unread_count, r.last_message_body, r.last_message_at, r.status, r.updated_at],
      );
    }
    this.notify();
  }

  async getRooms(): Promise<LocalRoom[]> {
    await this.ensureInitialized();
    if (!this.sqliteDb) return [...this.memRooms.values()].sort((a, b) => b.updated_at - a.updated_at);
    const rows = await this.sqliteDb.getAllAsync<Omit<LocalRoom, 'participant_org_ids'> & { participant_org_ids: string }>(
      'SELECT * FROM rooms ORDER BY updated_at DESC',
    );
    return rows.map((r) => ({ ...r, participant_org_ids: JSON.parse(r.participant_org_ids || '[]') as string[] }));
  }

  async getMessagesByRoom(roomId: string): Promise<LocalMessage[]> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      return [...this.memMessages.values()].filter((m) => m.room_id === roomId && m.deleted_at === null).sort((a, b) => a.created_at - b.created_at);
    }
    const rows = await this.sqliteDb.getAllAsync<Omit<LocalMessage, 'attachments' | 'read_by'> & { attachments: string; read_by: string }>(
      'SELECT * FROM messages WHERE room_id = ? AND deleted_at IS NULL ORDER BY created_at ASC',
      [roomId],
    );
    return rows.map((m) => ({ ...m, attachments: JSON.parse(m.attachments || '[]') as string[], read_by: JSON.parse(m.read_by || '[]') as string[] }));
  }

  async enqueueOptimisticMessage(input: {
    roomId: string;
    senderId: string;
    senderOrgId?: string | null;
    type: MessageContentType;
    content: string;
    localMediaUri?: string | null;
    mediaMeta?: { filename: string; mimeType: string; kind: 'AUDIO' | 'IMAGE' | 'DOCUMENT'; sizeBytes: number };
  }): Promise<LocalMessage> {
    await this.ensureInitialized();
    const now = Date.now();
    // localTempId = clientOpId : identifiant d'opération du moteur partagé
    // (UUID ; crypto.randomUUID quand l'environnement le fournit).
    const localTempId = newOpId();
    const hasMedia = Boolean(input.localMediaUri && input.mediaMeta);
    const initialStatus: MessageSyncStatus = hasMedia ? 'UPLOADING' : 'PENDING';

    const msg: LocalMessage = {
      id: localTempId,
      server_id: null,
      local_temp_id: localTempId,
      room_id: input.roomId,
      sender_id: input.senderId,
      sender_org_id: input.senderOrgId ?? null,
      type: input.type,
      content: input.content,
      local_media_uri: input.localMediaUri ?? null,
      remote_media_url: null,
      attachments: input.localMediaUri ? [input.localMediaUri] : [],
      read_by: [input.senderId],
      sync_status: initialStatus,
      retry_count: 0,
      error_message: null,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    };

    const outboxItem: OutboxQueueItem = {
      id: generateUuidV4(),
      local_temp_id: localTempId,
      room_id: input.roomId,
      action_type: 'SEND_MESSAGE',
      payload_json: JSON.stringify({ roomId: input.roomId, content: input.content, type: input.type, localTempId }),
      status: initialStatus,
      retry_count: 0,
      next_retry_at: now,
      created_at: now,
    };

    if (!this.sqliteDb) {
      this.memMessages.set(localTempId, msg);
      this.memOutbox.set(localTempId, outboxItem);
      if (hasMedia && input.localMediaUri && input.mediaMeta) {
        this.memMedia.set(localTempId, {
          id: generateUuidV4(),
          local_temp_id: localTempId,
          room_id: input.roomId,
          local_uri: input.localMediaUri,
          filename: input.mediaMeta.filename,
          mime_type: input.mediaMeta.mimeType,
          kind: input.mediaMeta.kind,
          size_bytes: input.mediaMeta.sizeBytes,
          remote_url: null,
          status: 'PENDING',
          retry_count: 0,
          created_at: now,
        });
      }
      const existingRoom = this.memRooms.get(input.roomId);
      if (existingRoom) {
        this.memRooms.set(input.roomId, { ...existingRoom, last_message_body: input.content, last_message_at: now, updated_at: now });
      }
      this.persistWebStorage();
      this.notify();
      return msg;
    }

    await this.sqliteDb.runAsync(
      `INSERT INTO messages (id, server_id, local_temp_id, room_id, sender_id, sender_org_id, type, content, local_media_uri, remote_media_url, attachments, read_by, sync_status, retry_count, error_message, created_at, updated_at, deleted_at)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 0, NULL, ?, ?, NULL)`,
      [msg.id, msg.local_temp_id, msg.room_id, msg.sender_id, msg.sender_org_id, msg.type, msg.content, msg.local_media_uri, JSON.stringify(msg.attachments), JSON.stringify(msg.read_by), msg.sync_status, now, now],
    );

    await this.sqliteDb.runAsync(
      `INSERT INTO outbox_queue (id, local_temp_id, room_id, action_type, payload_json, status, retry_count, next_retry_at, created_at)
       VALUES (?, ?, ?, 'SEND_MESSAGE', ?, ?, 0, ?, ?)`,
      [outboxItem.id, outboxItem.local_temp_id, outboxItem.room_id, outboxItem.payload_json, outboxItem.status, now, now],
    );

    if (hasMedia && input.localMediaUri && input.mediaMeta) {
      await this.sqliteDb.runAsync(
        `INSERT INTO media_upload_queue (id, local_temp_id, room_id, local_uri, filename, mime_type, kind, size_bytes, remote_url, status, retry_count, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'PENDING', 0, ?)`,
        [generateUuidV4(), localTempId, input.roomId, input.localMediaUri, input.mediaMeta.filename, input.mediaMeta.mimeType, input.mediaMeta.kind, input.mediaMeta.sizeBytes, now],
      );
    }

    await this.sqliteDb.runAsync('UPDATE rooms SET last_message_body = ?, last_message_at = ?, updated_at = ? WHERE id = ?', [input.content, now, now, input.roomId]);
    this.notify();
    return msg;
  }

  async getPendingMediaUploads(): Promise<MediaUploadQueueItem[]> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      return [...this.memMedia.values()].filter((m) => m.status === 'PENDING' || m.status === 'FAILED').sort((a, b) => a.created_at - b.created_at);
    }
    return this.sqliteDb.getAllAsync<MediaUploadQueueItem>("SELECT * FROM media_upload_queue WHERE status IN ('PENDING', 'FAILED') ORDER BY created_at ASC");
  }

  async markMediaUploaded(localTempId: string, remoteUrl: string): Promise<void> {
    await this.ensureInitialized();
    const now = Date.now();
    if (!this.sqliteDb) {
      this.memMedia.delete(localTempId);
      const m = this.memMessages.get(localTempId);
      if (m) this.memMessages.set(localTempId, { ...m, remote_media_url: remoteUrl, attachments: [remoteUrl], sync_status: 'PENDING', updated_at: now });
      const o = this.memOutbox.get(localTempId);
      if (o) this.memOutbox.set(localTempId, { ...o, status: 'PENDING', next_retry_at: now });
      this.persistWebStorage();
      this.notify();
      return;
    }
    await this.sqliteDb.runAsync('DELETE FROM media_upload_queue WHERE local_temp_id = ?', [localTempId]);
    await this.sqliteDb.runAsync("UPDATE messages SET remote_media_url = ?, attachments = ?, sync_status = 'PENDING', updated_at = ? WHERE local_temp_id = ?", [remoteUrl, JSON.stringify([remoteUrl]), now, localTempId]);
    await this.sqliteDb.runAsync("UPDATE outbox_queue SET status = 'PENDING', next_retry_at = ? WHERE local_temp_id = ?", [now, localTempId]);
    this.notify();
  }

  async getReadyOutboxItems(now = Date.now()): Promise<OutboxQueueItem[]> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      return [...this.memOutbox.values()].filter((o) => (o.status === 'PENDING' || o.status === 'FAILED') && o.next_retry_at <= now).sort((a, b) => a.created_at - b.created_at);
    }
    return this.sqliteDb.getAllAsync<OutboxQueueItem>("SELECT * FROM outbox_queue WHERE status IN ('PENDING', 'FAILED') AND next_retry_at <= ? ORDER BY created_at ASC", [now]);
  }

  async getMessageByTempId(localTempId: string): Promise<LocalMessage | null> {
    await this.ensureInitialized();
    if (!this.sqliteDb) return this.memMessages.get(localTempId) ?? null;
    const row = await this.sqliteDb.getFirstAsync<Omit<LocalMessage, 'attachments' | 'read_by'> & { attachments: string; read_by: string }>(
      'SELECT * FROM messages WHERE local_temp_id = ?',
      [localTempId],
    );
    if (!row) return null;
    return { ...row, attachments: JSON.parse(row.attachments || '[]') as string[], read_by: JSON.parse(row.read_by || '[]') as string[] };
  }

  async markMessageSent(localTempId: string, serverId: string, serverTimestamp: number): Promise<void> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      this.memOutbox.delete(localTempId);
      const m = this.memMessages.get(localTempId);
      if (m) this.memMessages.set(localTempId, { ...m, server_id: serverId, sync_status: 'SENT', error_message: null, updated_at: serverTimestamp });
      this.persistWebStorage();
      this.notify();
      return;
    }
    await this.sqliteDb.runAsync('DELETE FROM outbox_queue WHERE local_temp_id = ?', [localTempId]);
    await this.sqliteDb.runAsync("UPDATE messages SET server_id = ?, sync_status = 'SENT', error_message = NULL, updated_at = ? WHERE local_temp_id = ?", [serverId, serverTimestamp, localTempId]);
    this.notify();
  }

  async markOutboxRetry(localTempId: string, retryCount: number, nextRetryAt: number, errorMessage: string): Promise<void> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      const o = this.memOutbox.get(localTempId);
      if (o) this.memOutbox.set(localTempId, { ...o, status: 'FAILED', retry_count: retryCount, next_retry_at: nextRetryAt });
      const m = this.memMessages.get(localTempId);
      if (m) this.memMessages.set(localTempId, { ...m, sync_status: 'FAILED', retry_count: retryCount, error_message: errorMessage });
      this.persistWebStorage();
      this.notify();
      return;
    }
    await this.sqliteDb.runAsync("UPDATE outbox_queue SET status = 'FAILED', retry_count = ?, next_retry_at = ? WHERE local_temp_id = ?", [retryCount, nextRetryAt, localTempId]);
    await this.sqliteDb.runAsync("UPDATE messages SET sync_status = 'FAILED', retry_count = ?, error_message = ? WHERE local_temp_id = ?", [retryCount, errorMessage, localTempId]);
    this.notify();
  }

  async applyServerDelta(payload: { created?: LocalMessage[]; updated?: LocalMessage[]; deleted?: string[] }): Promise<void> {
    await this.ensureInitialized();
    const incoming = [...(payload.created ?? []), ...(payload.updated ?? [])];
    const deletedIds = payload.deleted ?? [];

    if (!this.sqliteDb) {
      for (const m of incoming) {
        // OFF-4b : fusion sur la ligne existante (server_id OU local_temp_id), jamais de doublon.
        const key = cleLocaleExistante(this.memMessages.values(), m) ?? (m.local_temp_id || m.server_id || m.id);
        const precedent = this.memMessages.get(key);
        this.memMessages.set(key, { ...precedent, ...m, local_temp_id: key, server_id: m.server_id ?? m.id, sync_status: 'SENT' });
      }
      for (const delId of deletedIds) {
        for (const [k, msg] of this.memMessages.entries()) {
          if (msg.id === delId || msg.server_id === delId) this.memMessages.set(k, { ...msg, deleted_at: Date.now() });
        }
      }
      this.persistWebStorage();
      this.notify();
      return;
    }

    const sqlite = this.sqliteDb;
    const executeur: ExecuteurSql = {
      premier: <T,>(sql: string, params: unknown[]) => sqlite.getFirstAsync<T>(sql, params as never[]),
      executer: (sql: string, params: unknown[]) => sqlite.runAsync(sql, params as never[]),
    };
    for (const m of incoming) {
      // OFF-4b : logique partagée et testée (db/deltaPlan.ts).
      await appliquerMessageServeur(executeur, m);
    }
    for (const delId of deletedIds) {
      await sqlite.runAsync('UPDATE messages SET deleted_at = ? WHERE id = ? OR server_id = ?', [Date.now(), delId, delId]);
    }
    this.notify();
  }

  /* ───────── Écran de discussion ───────── */

  private static lireLigne(m: Omit<LocalMessage, 'attachments' | 'read_by'> & { attachments: string; read_by: string }): LocalMessage {
    return { ...m, attachments: JSON.parse(m.attachments || '[]') as string[], read_by: JSON.parse(m.read_by || '[]') as string[] };
  }

  /** Les `limit` messages les plus récents d'un fil, du plus récent au plus ancien (FlatList inversée). */
  async getLatestMessages(roomId: string, limit: number): Promise<LocalMessage[]> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      return [...this.memMessages.values()]
        .filter((m) => m.room_id === roomId && m.deleted_at === null)
        .sort((a, b) => b.created_at - a.created_at || (a.local_temp_id < b.local_temp_id ? 1 : -1))
        .slice(0, limit);
    }
    const rows = await this.sqliteDb.getAllAsync<Omit<LocalMessage, 'attachments' | 'read_by'> & { attachments: string; read_by: string }>(
      'SELECT * FROM messages WHERE room_id = ? AND deleted_at IS NULL ORDER BY created_at DESC, local_temp_id DESC LIMIT ?',
      [roomId, limit],
    );
    return rows.map(LocalCommsDatabase.lireLigne);
  }

  /** Messages pas encore acceptés par le serveur (en attente, envoi du média, échec), tous fils confondus. */
  async getUnsentMessages(): Promise<LocalMessage[]> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      return [...this.memMessages.values()].filter((m) => m.sync_status !== 'SENT' && m.deleted_at === null).sort((a, b) => a.created_at - b.created_at);
    }
    const rows = await this.sqliteDb.getAllAsync<Omit<LocalMessage, 'attachments' | 'read_by'> & { attachments: string; read_by: string }>(
      "SELECT * FROM messages WHERE sync_status <> 'SENT' AND deleted_at IS NULL ORDER BY created_at ASC",
    );
    return rows.map((m) => ({ ...m, attachments: JSON.parse(m.attachments || '[]') as string[], read_by: JSON.parse(m.read_by || '[]') as string[] }));
  }

  /** Renvoi immédiat d'un message en échec (toucher « Renvoyer »). */
  async retryNow(localTempId: string): Promise<void> {
    await this.ensureInitialized();
    const now = Date.now();
    if (!this.sqliteDb) {
      const o = this.memOutbox.get(localTempId);
      if (o) this.memOutbox.set(localTempId, { ...o, status: 'PENDING', next_retry_at: now });
      const m = this.memMessages.get(localTempId);
      if (m) this.memMessages.set(localTempId, { ...m, sync_status: m.local_media_uri && !m.remote_media_url ? 'UPLOADING' : 'PENDING', error_message: null });
      this.persistWebStorage();
      this.notify();
      return;
    }
    await this.sqliteDb.runAsync("UPDATE outbox_queue SET status = 'PENDING', next_retry_at = ? WHERE local_temp_id = ?", [now, localTempId]);
    await this.sqliteDb.runAsync("UPDATE media_upload_queue SET status = 'PENDING' WHERE local_temp_id = ?", [localTempId]);
    await this.sqliteDb.runAsync(
      "UPDATE messages SET sync_status = CASE WHEN local_media_uri IS NOT NULL AND remote_media_url IS NULL THEN 'UPLOADING' ELSE 'PENDING' END, error_message = NULL WHERE local_temp_id = ?",
      [localTempId],
    );
    this.notify();
  }

  /** `message:read` reçu : mes messages du fil sont lus par `lecteur` (coches vertes). */
  async markReadByPeer(roomId: string, lecteur: string, moi: string): Promise<void> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      let change = false;
      for (const [k, m] of this.memMessages.entries()) {
        if (m.room_id === roomId && m.sender_id === moi && m.sync_status === 'SENT' && !m.read_by.includes(lecteur)) {
          this.memMessages.set(k, { ...m, read_by: [...m.read_by, lecteur] });
          change = true;
        }
      }
      if (change) { this.persistWebStorage(); this.notify(); }
      return;
    }
    const rows = await this.sqliteDb.getAllAsync<{ local_temp_id: string; read_by: string }>(
      "SELECT local_temp_id, read_by FROM messages WHERE room_id = ? AND sender_id = ? AND sync_status = 'SENT'",
      [roomId, moi],
    );
    let change = false;
    for (const r of rows) {
      const lus = JSON.parse(r.read_by || '[]') as string[];
      if (lus.includes(lecteur)) continue;
      await this.sqliteDb.runAsync('UPDATE messages SET read_by = ? WHERE local_temp_id = ?', [JSON.stringify([...lus, lecteur]), r.local_temp_id]);
      change = true;
    }
    if (change) this.notify();
  }

  /** Accusés « reçu » (identifiants serveur). */
  async markDelivered(messageIds: string[]): Promise<void> {
    if (messageIds.length === 0) return;
    await this.ensureInitialized();
    const now = Date.now();
    if (!this.sqliteDb) {
      messageIds.forEach((id) => this.memDelivered.set(id, now));
      this.notify();
      return;
    }
    for (const id of messageIds) {
      await this.sqliteDb.runAsync('INSERT OR IGNORE INTO message_delivery (message_id, delivered_at) VALUES (?, ?)', [id, now]);
    }
    this.notify();
  }

  async getDeliveredIds(messageIds: string[]): Promise<Set<string>> {
    await this.ensureInitialized();
    if (messageIds.length === 0) return new Set();
    if (!this.sqliteDb) return new Set(messageIds.filter((id) => this.memDelivered.has(id)));
    const marques = messageIds.map(() => '?').join(',');
    const rows = await this.sqliteDb.getAllAsync<{ message_id: string }>(
      `SELECT message_id FROM message_delivery WHERE message_id IN (${marques})`,
      messageIds,
    );
    return new Set(rows.map((r) => r.message_id));
  }

  /* ───────────── Statuts éphémères : cache et file hors ligne ───────────── */

  /** Dernier instantané `GET /statuses` (JSON) — l'appelant retire les expirés. */
  async getStatusSnapshot(): Promise<string | null> {
    await this.ensureInitialized();
    if (!this.sqliteDb) return this.memStatusSnapshot;
    const row = await this.sqliteDb.getFirstAsync<{ snapshot_json: string }>("SELECT snapshot_json FROM status_cache WHERE id = 'latest'");
    return row?.snapshot_json ?? null;
  }

  async saveStatusSnapshot(json: string, minExpiresAt: number): Promise<void> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      this.memStatusSnapshot = json;
      this.notify();
      return;
    }
    await this.sqliteDb.runAsync(
      "INSERT OR REPLACE INTO status_cache (id, snapshot_json, min_expires_at, cached_at) VALUES ('latest', ?, ?, ?)",
      [json, minExpiresAt, Date.now()],
    );
    this.notify();
  }

  async enqueueStatus(item: StatusOutboxItem): Promise<void> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      this.memStatusOutbox.set(item.local_temp_id, item);
      this.notify();
      return;
    }
    await this.sqliteDb.runAsync(
      `INSERT OR IGNORE INTO status_outbox (local_temp_id, payload_json, local_media_uri, media_mime_type, media_size_bytes, status, retry_count, next_retry_at, error_message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [item.local_temp_id, item.payload_json, item.local_media_uri, item.media_mime_type, item.media_size_bytes, item.status, item.retry_count, item.next_retry_at, item.error_message, item.created_at],
    );
    this.notify();
  }

  /** Tous les statuts en file (affichage « en attente »), du plus ancien au plus récent. */
  async listStatusOutbox(): Promise<StatusOutboxItem[]> {
    await this.ensureInitialized();
    if (!this.sqliteDb) return [...this.memStatusOutbox.values()].sort((a, b) => a.created_at - b.created_at);
    return this.sqliteDb.getAllAsync<StatusOutboxItem>('SELECT * FROM status_outbox ORDER BY created_at ASC');
  }

  async updateStatusOutbox(localTempId: string, patch: Partial<Pick<StatusOutboxItem, 'payload_json' | 'status' | 'retry_count' | 'next_retry_at' | 'error_message'>>): Promise<void> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      const avant = this.memStatusOutbox.get(localTempId);
      if (avant) this.memStatusOutbox.set(localTempId, { ...avant, ...patch });
      this.notify();
      return;
    }
    const cles = Object.keys(patch) as (keyof typeof patch)[];
    if (!cles.length) return;
    await this.sqliteDb.runAsync(
      `UPDATE status_outbox SET ${cles.map((k) => `${k} = ?`).join(', ')} WHERE local_temp_id = ?`,
      [...cles.map((k) => patch[k] as string | number | null), localTempId],
    );
    this.notify();
  }

  /* ───── Opérations du moteur partagé offline-core (file des messages) ───── */

  /** Lit une opération par son identifiant (= local_temp_id du message). */
  async getSyncOperation(opId: string): Promise<Operation | null> {
    await this.ensureInitialized();
    if (!this.sqliteDb) return this.memOperations.get(opId) ?? null;
    const ligne = await this.sqliteDb.getFirstAsync<{ json: string }>('SELECT json FROM sync_operations WHERE op_id = ?', [opId]);
    return ligne ? (JSON.parse(ligne.json) as Operation) : null;
  }

  /** Écrit (ou remplace) une opération : état et compteur toujours à jour. */
  async putSyncOperation(op: Operation): Promise<void> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      this.memOperations.set(op.opId, op);
      this.persistWebStorage();
      return;
    }
    await this.sqliteDb.runAsync(
      'INSERT OR REPLACE INTO sync_operations (op_id, state, json, created_at) VALUES (?, ?, ?, ?)',
      [op.opId, op.state, JSON.stringify(op), op.createdAt],
    );
  }

  /** Toutes les opérations, dans l'ordre de création (FIFO). */
  async listSyncOperations(): Promise<Operation[]> {
    await this.ensureInitialized();
    if (!this.sqliteDb) return [...this.memOperations.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const lignes = await this.sqliteDb.getAllAsync<{ json: string }>('SELECT json FROM sync_operations ORDER BY created_at ASC');
    return lignes.map((l) => JSON.parse(l.json) as Operation);
  }

  /** Refus définitif du serveur : plus de réessai, le message reste visible en échec. */
  async markMessageRejected(localTempId: string, motif: string): Promise<void> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      this.memOutbox.delete(localTempId);
      const m = this.memMessages.get(localTempId);
      if (m) this.memMessages.set(localTempId, { ...m, sync_status: 'FAILED', error_message: motif });
      this.persistWebStorage();
      this.notify();
      return;
    }
    await this.sqliteDb.runAsync('DELETE FROM outbox_queue WHERE local_temp_id = ?', [localTempId]);
    await this.sqliteDb.runAsync("UPDATE messages SET sync_status = 'FAILED', error_message = ? WHERE local_temp_id = ?", [motif, localTempId]);
    this.notify();
  }

  async deleteStatusOutbox(localTempId: string): Promise<void> {
    await this.ensureInitialized();
    if (!this.sqliteDb) {
      this.memStatusOutbox.delete(localTempId);
      this.notify();
      return;
    }
    await this.sqliteDb.runAsync('DELETE FROM status_outbox WHERE local_temp_id = ?', [localTempId]);
    this.notify();
  }
}
export const localDb = new LocalCommsDatabase();
