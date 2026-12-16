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
 * Endpoints de l'application de COMMUNICATION (Push · Messagerie & SMS ·
 * Appels audio · Synchronisation hors ligne).
 *
 * Chaque chemin est recopié du routeur Express (`backend/src/routes/index.js`
 * et `modules/<module>/<module>.routes.js`). Les API des modules V1 retirés
 * (authentification, exploitations, parcelles, coopératives, administration,
 * site public, signalements, médias génériques…) ont été supprimées : leurs
 * routes ne sont pas montées par ce serveur.
 *
 * Les appels audio (`/calls`) vivent dans `features/calls/callsApi.ts` ; la
 * synchronisation hors ligne dans `services/OfflineSyncEngine.ts`.
 */

// ─── Contexte utilisateur (sans écran de connexion) ───────────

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
  /** GET /me → utilisateur V1 résolu par le serveur, organisation active, permissions de communication. */
  me: () => api.get<SessionContext>('/comm/me'),
};

// ─── Messagerie ───────────────────────────────────────────────

export interface AttachmentUploadTicket {
  media: { id: string; storageKey: string; mimeType: string; sizeBytes: number };
  uploadUrl: string;
}

export const messagingApi = {
  contacts: () => api.get<{ items: { id: string; name: string; type: string; countryCode: string; avatarUrl?: string | null }[]; users?: ContactUser[] }>('/messaging/contacts'),
  createGroup: (payload: { name: string; description?: string; participantOrgIds: string[] }) =>
    api.post<{ id: string }>('/messaging/groups', payload, { idempotent: true }),
  addMember: (conversationId: string, organizationId: string) =>
    api.post('/messaging/conversations/' + conversationId + '/members', { organizationId }),
  removeMember: (conversationId: string, organizationId: string) =>
    api.delete('/messaging/conversations/' + conversationId + '/members/' + organizationId),
  callsHistory: () => api.get<{ items: Array<{ id: string; status: string; direction?: string; startedAt: string; endedAt?: string | null; conversationId: string; initiator?: { firstName?: string; lastName?: string } }> }>('/calls'),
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
  send: (conversationId: string, payload: { body: string; attachments?: string[]; localTempId?: string }) =>
    api.post<MessageItem>(`/messaging/conversations/${conversationId}/messages`, payload, { idempotent: true }),
  archive: (conversationId: string) =>
    api.post<Conversation>(`/messaging/conversations/${conversationId}/archive`, {}, { idempotent: true }),
  /**
   * POST /messaging/attachments/upload-url — URL signée d'envoi au stockage
   * (type MIME et taille contrôlés par le serveur). La clé `media.storageKey`
   * est ensuite jointe au message ; aucune étape de confirmation.
   */
  attachmentUploadUrl: (payload: { filename?: string; mimeType: string; sizeBytes: number; kind?: string; conversationId?: string }) =>
    api.post<AttachmentUploadTicket>('/messaging/attachments/upload-url', payload),
};

// ─── P-02 : blocage individuel (DN-4.1, DN-4.2) ───────────────

export interface BlocageItem {
  userId: string;
  firstName: string | null;
  lastName: string | null;
  blockedAt: string;
}

export const blocksApi = {
  /** Liste personnelle : jamais d'en-tête d'organisation (ARB-01). */
  list: (params: { page?: number; limit?: number } = {}) =>
    api.get<{ items: BlocageItem[] }>('/messaging/blocks', { params: cleanQuery(params), sansOrganisation: true }),
  block: (userId: string) =>
    api.post<{ userId: string; blocked: true; replayed: boolean }>('/messaging/blocks', { userId }, { idempotent: true }),
  unblock: (userId: string) =>
    api.delete<{ userId: string; blocked: false; replayed: boolean }>(`/messaging/blocks/${userId}`),
};

// ─── Notifications (in-app, Push) ────────────────────────

export const notificationApi = {
  /** GET /notifications → { items, unreadCount } (canal IN_APP uniquement). */
  list: (params: { unread?: boolean; page?: number; limit?: number } = {}) =>
    api.get<NotificationListResult>('/notifications', { params: cleanQuery(params) }),
  readAll: () => api.post<{ updated: number }>('/notifications/read-all', {}, { idempotent: true }),
  read: (id: string) => api.post<NotificationItem>(`/notifications/${id}/read`, {}, { idempotent: true }),
  /** NOTIF-03 — préférences par type × canal. */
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
