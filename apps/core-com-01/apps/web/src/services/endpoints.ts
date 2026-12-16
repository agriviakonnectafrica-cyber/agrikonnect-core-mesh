import { api, cleanQuery } from './http';
import type {
  Conversation,
  ConversationListResult,
  ConversationSubject,
  ConversationThreadResult,
  MessageItem,
  NotificationChannel,
  NotificationItem,
  NotificationListResult,
  NotificationPreference,
  NotificationPreferencesResult,
  SessionContext,
} from './types';

/**
 * Endpoints consommés par l'application « message-appel-ofline, push ».
 *
 * Périmètre STRICT (backend/src/routes/index.js) : contexte utilisateur
 * (`GET /me`), Messagerie & pièces jointes, blocages, Notifications. Les
 * Appels audio ont leur client dédié (`features/calls/callsApi.ts`). Aucun
 * endpoint des anciens modules métier V1 ni d'authentification (connexion,
 * inscription, mot de passe) n'est déclaré ici.
 */

// ─── Contexte utilisateur (lecture seule) ─────────────────────

/** Personne joignable (GET /messaging/contacts → users) : la conversation s'ouvre avec son organisation. */
export interface ContactUser {
  id: string;
  userId: string;
  displayName: string;
  avatarUrl?: string | null;
  roles: string[];
  /** `null` : personne indépendante (MSG-01 levée). */
  organizationId: string | null;
  organizationName: string | null;
  organizationType?: string | null;
  countryCode: string;
  personalSpaceId?: string;
  independent?: boolean;
}

export const sessionApi = {
  /** GET /me → identité V1 résolue par le serveur + permissions de communication. */
  me: () => api.get<SessionContext>('/comm/me'),
};

// ─── Messagerie ───────────────────────────────────────────────

export interface CallHistoryItem {
  id: string;
  status: string;
  startedAt: string;
  endedAt?: string | null;
  conversationId: string;
  initiator?: { firstName?: string; lastName?: string };
}

export interface AttachmentUploadTicket {
  media: { id: string; storageKey: string; mimeType: string; sizeBytes: number };
  uploadUrl: string;
}

export const messagingApi = {
  contacts: () =>
    api.get<{ items: { id: string; name: string; type: string; countryCode: string; avatarUrl?: string | null }[]; users?: ContactUser[] }>('/messaging/contacts'),
  createGroup: (payload: { name: string; description?: string; participantOrgIds: string[] }) =>
    api.post<{ id: string }>('/messaging/groups', payload, { idempotent: true }),
  addMember: (conversationId: string, organizationId: string) =>
    api.post(`/messaging/conversations/${conversationId}/members`, { organizationId }),
  removeMember: (conversationId: string, organizationId: string) =>
    api.delete(`/messaging/conversations/${conversationId}/members/${organizationId}`),
  /** Historique des appels AUDIO (GET /calls). */
  callsHistory: () => api.get<{ items: CallHistoryItem[] }>('/calls'),
  /** Conversation DIRECTE ou GROUPE (seuls sujets acceptés par le serveur). */
  /** `targetUserId` (MSG-01 levée) : conversation directe avec une PERSONNE, quelle que soit son organisation. */
  start: (payload: { subjectType: ConversationSubject; subjectId: string; participantOrgIds: string[]; targetUserId?: string; firstMessage?: string }) =>
    api.post<{ id: string }>('/messaging/conversations', payload, { idempotent: true }),
  /** GET /messaging/conversations → { items, total, page, limit, totalUnread }. */
  conversations: (params: { page?: number; limit?: number } = {}) =>
    api.get<ConversationListResult>('/messaging/conversations', { params: cleanQuery(params) }),
  createConversation: (payload: {
    subjectType: ConversationSubject;
    subjectId: string;
    participantOrgIds: string[];
    firstMessage?: string;
  }) => api.post<Conversation>('/messaging/conversations', payload, { idempotent: true }),
  /** Fil paginé par curseur : `before` = ISO du plus ancien message reçu. */
  messages: (conversationId: string, params: { limit?: number; before?: string } = {}) =>
    api.get<ConversationThreadResult>(`/messaging/conversations/${conversationId}/messages`, {
      params: cleanQuery(params),
    }),
  /** `localTempId` : identifiant local, rejeu idempotent sans doublon côté serveur. */
  send: (conversationId: string, payload: { body: string; attachments?: string[]; localTempId?: string }) =>
    api.post<MessageItem>(`/messaging/conversations/${conversationId}/messages`, payload, { idempotent: true }),
  archive: (conversationId: string) =>
    api.post<Conversation>(`/messaging/conversations/${conversationId}/archive`, {}, { idempotent: true }),
  /** Modération : blocage d'une conversation abusive (permission `messages.moderate`). */
  block: (conversationId: string, payload: { reason: string }) =>
    api.post<Conversation>(`/messaging/conversations/${conversationId}/block`, payload, { idempotent: true }),
  /** Pièce jointe : URL de dépôt signée ; la clé renvoyée va dans `attachments`. */
  attachmentUploadUrl: (payload: { filename?: string; mimeType: string; sizeBytes: number; kind?: 'IMAGE' | 'AUDIO' | 'DOCUMENT'; conversationId?: string }) =>
    api.post<AttachmentUploadTicket>('/messaging/attachments/upload-url', payload),
};

// ─── Blocage individuel (P-02) ────────────────────────────────

export interface BlocageItem {
  userId: string;
  firstName: string | null;
  lastName: string | null;
  blockedAt: string;
}

/**
 * Client DÉDIÉ au blocage individuel (distinct de `messagingApi.block`, qui est
 * le blocage global de modération d'une conversation).
 */
export const blocksApi = {
  /** Liste personnelle : jamais d'en-tête d'organisation (ARB-01). */
  list: (params: { page?: number; limit?: number } = {}) =>
    api.get<{ items: BlocageItem[] }>('/messaging/blocks', { params: cleanQuery(params), sansOrganisation: true }),
  block: (userId: string) =>
    api.post<{ userId: string; blocked: true; replayed: boolean }>('/messaging/blocks', { userId }, { idempotent: true }),
  unblock: (userId: string) =>
    api.delete<{ userId: string; blocked: false; replayed: boolean }>(`/messaging/blocks/${userId}`),
};

// ─── Notifications ────────────────────────────────────────────

export const notificationApi = {
  /** GET /notifications → { items, unreadCount } (canal IN_APP uniquement). */
  list: (params: { unread?: boolean; page?: number; limit?: number } = {}) =>
    api.get<NotificationListResult>('/notifications', { params: cleanQuery(params) }),
  readAll: () => api.post<{ updated: number }>('/notifications/read-all', {}, { idempotent: true }),
  read: (id: string) => api.post<NotificationItem>(`/notifications/${id}/read`, {}, { idempotent: true }),
  /** NOTIF-03 — préférences par type × canal (IN_APP, EMAIL, PUSH). */
  preferences: () => api.get<NotificationPreferencesResult>('/notifications/preferences'),
  setPreferences: (preferences: Array<{ type: string; channel: NotificationChannel; enabled: boolean }>) =>
    api.put<{ preferences: NotificationPreference[] }>('/notifications/preferences', { preferences }),
};

/* ───────────── Appareils Push (le SMS sortant relève de COMP-06) ───────────── */

export interface AppareilPush {
  id: string;
  provider: 'FCM' | 'APNS' | 'APNS_VOIP';
  platform: 'ANDROID' | 'IOS';
  tokenSuffix: string;
  installationId: string;
  appVersion: string | null;
  lastSeenAt: string | null;
  createdAt: string;
}

export const pushDevicesApi = {
  /** GET /me/push-devices — appareils actifs de l'utilisateur courant uniquement. */
  list: () => api.get<AppareilPush[]>('/comm/me/push-devices'),
  remove: (id: string) => api.delete<unknown>(`/comm/me/push-devices/${id}`),
};

// ─── Profil de COMMUNICATION (`/comm-profile`, ≠ profil métier V1) ───────────
export type VisibiliteVuA = 'EVERYONE' | 'CONTACTS' | 'NOBODY';

export interface ProfilCommunication {
  userId: string;
  persisted: boolean;
  displayName: string | null;
  accountName: string | null;
  effectiveDisplayName: string;
  avatarKey: string | null;
  avatarUrl: string | null;
  mood: string | null;
  moodSuggestions: string[];
  visibility: { lastSeen: VisibiliteVuA; readReceipts: boolean };
  quietHours: { enabled: boolean; start: string; end: string; timezone: string; activeNow: boolean; appliesTo: string[]; exceptions: string[] };
  push: { devices: AppareilPush[]; available: boolean; manageAt: string };
  updatedAt: string | null;
}

export interface ModificationProfil {
  displayName?: string | null;
  avatarKey?: string | null;
  mood?: string | null;
  visibility?: Partial<ProfilCommunication['visibility']>;
  quietHours?: Partial<Pick<ProfilCommunication['quietHours'], 'enabled' | 'start' | 'end' | 'timezone'>>;
}

export const commProfileApi = {
  get: () => api.get<ProfilCommunication>('/comm-profile'),
  update: (corps: ModificationProfil) => api.put<ProfilCommunication>('/comm-profile', corps),
  avatarUploadUrl: (corps: { mimeType: string; sizeBytes: number }) =>
    api.post<{ media: { storageKey: string }; uploadUrl: string }>('/comm-profile/avatar/upload-url', corps),
};
