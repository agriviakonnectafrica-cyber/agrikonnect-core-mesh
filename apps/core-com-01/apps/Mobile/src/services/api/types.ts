/**
 * Types miroirs du contrat backend (CDC §13.1 / A.5).
 *
 * Les formes ci-dessous sont recopiées des projections réelles de
 * `backend/src/modules/*` : `public.service.js` (projectFarm, map, soilStats),
 * `auth.service.js` (publicUser, session), `prices.service.js`,
 * `weather.service.js`, `traceability.service.js` (publicView).
 * Aucune projection n'est inventée côté client : si un champ n'existe pas côté
 * serveur, il n'existe pas ici.
 */

// ─── Enveloppe ────────────────────────────────────────────────

export interface ApiMeta {
  page?: number;
  limit?: number;
  total?: number;
  totalPages?: number;
  nextCursor?: string | null;
  hasMore?: boolean;
  /** Messages de contact non traités (GET /admin/contact-messages). */
  unread?: number;
}

export interface ApiEnvelope<T> {
  success: true;
  message?: string;
  data: T;
  meta?: ApiMeta;
}

export interface ApiFieldError {
  field: string;
  code?: string;
  message?: string;
}

export interface ApiErrorBody {
  success: false;
  message: string;
  requestId?: string | null;
  errors?: ApiFieldError[];
  details?: Record<string, unknown>;
  /** Code machine du serveur (VALIDATION_ERROR, CONFLICT, IDEMPOTENCY_REQUEST_IN_PROGRESS…), null s'il n'y en a pas. */
  code?: string | null;
  stack?: string;
}

/** Erreur normalisée côté client : un seul type à intercepter dans l'UI. */
export class RequestError extends Error {
  readonly status: number;
  readonly fields: ApiFieldError[];
  readonly details: Record<string, unknown>;
  readonly requestId?: string | null;
  /** Code machine du serveur (ajout au contrat d'erreur), null s'il est absent. */
  readonly code: string | null;
  /** true quand le serveur réclame le second facteur (NFR-01). */
  readonly mfaRequired: boolean;

  constructor(status: number, message: string, body?: Partial<ApiErrorBody>) {
    super(message);
    this.name = 'RequestError';
    this.status = status;
    this.fields = body?.errors ?? [];
    this.details = body?.details ?? {};
    this.requestId = body?.requestId ?? null;
    this.code = body?.code ?? null;
    this.mfaRequired = Boolean(this.details.mfaRequired);
  }

  get kind(): ErrorKind {
    if (this.status === 0) return 'network';
    if (this.status === 401) return 'unauthorized';
    if (this.status === 403) return 'forbidden';
    if (this.status === 404) return 'notFound';
    if (this.status === 409) return 'conflict';
    if (this.status === 422) return 'validation';
    if (this.status === 429) return 'rateLimit';
    if (this.status >= 500) return 'server';
    return 'unknown';
  }
}

export type ErrorKind =
  | 'network'
  | 'unauthorized'
  | 'forbidden'
  | 'notFound'
  | 'conflict'
  | 'validation'
  | 'rateLimit'
  | 'server'
  | 'unknown';

/** Clé i18n associée à chaque famille d'erreur (`errors.*`). */
export const ERROR_KIND_I18N: Record<ErrorKind, string> = {
  network: 'errors.network',
  unauthorized: 'errors.unauthorized',
  forbidden: 'errors.forbidden',
  notFound: 'errors.notFound',
  conflict: 'errors.conflict',
  validation: 'errors.validation',
  rateLimit: 'errors.rateLimit',
  server: 'errors.server',
  unknown: 'errors.unknown',
};

// ─── Auth ─────────────────────────────────────────────────────

export interface Session {
  accessToken: string;
  refreshToken: string;
  /** Secondes. */
  expiresIn: number;
  tokenType?: string;
  /** Audit C-03 — preuve de second facteur liée à la session, renvoyée en `X-MFA-Proof`. */
  mfaProof?: string;
}

export interface OrganizationRef {
  id: string;
  type: string;
  name: string;
  slug?: string;
  roles?: string[];
}

export interface Farm {
  id: string;
  name: string;
  slug: string;
  farmType: string;
  description: string | null;
  countryCode: string;
  province: string | null;
  territory?: string | null;
  sector?: string | null;
  village?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  managerName?: string | null;
  photos?: string[];
  totalAreaHa: number | null;
  isPublic: boolean;
  verificationStatus: string | null;
  source: string;
  updatedAt: string;
}

export type GeometryType = 'POINT' | 'POLYGON' | 'MULTIPOLYGON';

export interface Plot {
  id: string;
  /** Code traçable stable (PLT-<pays>-…), imprimable en QR (V2/V9). */
  code?: string;
  countryCode?: string | null;
  province?: string | null;
  farmId: string;
  name: string;
  soilType?: string | null;
  description?: string | null;
  areaHa: number | null;
  geometryType: GeometryType;
  geometry: unknown;
  latitude: number | null;
  longitude: number | null;
  currentCropId: string | null;
  plantingDate: string | null;
  status: string;
  version?: number;
  source: string;
  updatedAt: string;
}

export interface Production {
  id: string;
  /** Code de lot stable (LOT-<pays>-<année>-…) : référence de la récolte en V2/V5/V9. */
  lotCode?: string;
  countryCode?: string | null;
  farmId: string;
  plotId: string | null;
  cropId: string;
  harvestedAt: string;
  season: string;
  quantity: number;
  unit: string;
  quantityKg: number | null;
  quality: string | null;
  lossesQuantity?: number | null;
  observations?: string | null;
  yieldPerHa?: number | null;
  destination: string | null;
  /** `declared` = déclarée, toute autre valeur = mesurée/vérifiée. */
  source: string;
  canEdit?: boolean;
  createdAt: string;
  updatedAt: string;
  /** Relations incluses par GET /productions et GET /productions/:id. */
  crop?: { id: string; slug: string; names: Partial<Record<'fr' | 'en', string>> };
  plot?: { id: string; name: string; areaHa?: number | null };
  farm?: { id: string; name: string };
}

/** POST /productions : PROD-02 renvoie la conversion d'unité appliquée. */
export interface Crop {
  id: string;
  slug: string;
  names: Record<string, string> | null;
  commonName?: string;
  scientificName?: string | null;
  botanicalFamily?: string | null;
  category?: string;
  cycleDurationDays?: number | null;
  waterNeeds?: string | null;
  soilPreferences?: string | null;
  referenceYield?: number | null;
  scientificSource?: string | null;
  seasonMonths?: number[];
}

/** Un paramètre de sol, tel que renvoyé par le backend (SOIL-01 → SOIL-03). */
export interface Listing {
  id: string;
  organizationId: string;
  type: string;
  cropId: string | null;
  title: string;
  description: string | null;
  quantity: number;
  unit: string;
  quality: string | null;
  indicativePrice: number | null;
  currency: string;
  countryCode: string;
  province: string | null;
  latitude: number | null;
  longitude: number | null;
  availableFrom: string | null;
  availableTo: string | null;
  certifications: string[];
  conditions: string | null;
  status: string;
  source: string;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  crop?: { id: string; slug: string; names: Partial<Record<'fr' | 'en', string>> } | null;
  organization?: { id: string; name: string; type: string } | null;
}

export interface Offer {
  id: string;
  requestId: string | null;
  listingId: string | null;
  sellerOrgId: string;
  price: number;
  currency: string;
  quantity: number;
  unit: string;
  conditions: string | null;
  status: string;
  validUntil: string | null;
  createdAt: string;
  updatedAt: string;
  seller?: { id: string; name: string } | null;
}

export interface Order {
  id: string;
  number: string;
  buyerOrgId: string;
  sellerOrgId: string;
  listingId: string | null;
  requestId: string | null;
  offerId: string | null;
  /** Instantané figé à la commande : prix et quantités ne varient plus. */
  snapshot: Record<string, unknown>;
  status: string;
  paymentStatus: string;
  delivery: Record<string, unknown> | null;
  totalAmount: number | null;
  currency: string;
  placedBy: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface Dispute {
  id: string;
  orderId: string;
  openedByOrgId: string;
  reason: string;
  evidence: unknown;
  status: string;
  moderatorId: string | null;
  decision: string | null;
  decidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Review {
  id: string;
  orderId: string;
  authorOrgId: string;
  targetOrgId: string;
  rating: number;
  comment: string | null;
  response: string | null;
  status: string;
  createdAt: string;
}

export type ConversationSubject = 'DIRECT' | 'GROUP';

export interface MessageItem {
  id: string;
  conversationId: string;
  senderId: string;
  senderOrgId: string;
  body: string;
  attachments: string[];
  readBy: string[];
  createdAt: string;
}

export interface Conversation {
  id: string;
  subjectType: ConversationSubject | null;
  subjectId: string | null;
  participantOrgIds: string[];
  status: string;
  createdAt: string;
  updatedAt: string;
  unread: number;
  lastMessage: MessageItem | null;
  otherParticipants: string[];
}

export interface ConversationListResult {
  items: Conversation[];
  total: number;
  page: number;
  limit: number;
  totalUnread: number;
}

/**
 * Réponse RÉELLE de `GET /messaging/conversations/:id/messages` : `data` porte
 * `{ conversation, messages }` ; `hasMore` / `nextCursor` sont dans `meta`.
 * (L'ancien type annonçait `items`, absent de la réponse.)
 */
export interface ConversationThreadResult {
  conversation: { id: string; subjectType: string | null; subjectId: string | null; status: string; participants: string[] };
  messages: Array<MessageItem & { attachmentUrls?: (string | null)[] }>;
}

// ─── Coopératives & organisations ─────────────────────────────

export interface Cooperative {
  id: string;
  organizationId: string;
  legalStatus: string | null;
  foundedYear: number | null;
  description: string | null;
  province: string | null;
  territory: string | null;
  createdAt: string;
  updatedAt: string;
  organization?: { id: string; name: string; slug: string | null; countryCode: string } | null;
}

export interface Verification {
  id: string;
  subjectType: string;
  subjectId: string;
  organizationId: string;
  level: string;
  status: string;
  reason: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /**
   * Levée R1 — forme RÉELLE renvoyée par `GET /admin/verifications`
   * (verification.service#listForReview : `include documents → document`).
   * Métadonnées seulement : aucune route V1 ne délivre le fichier (réserve RK1).
   */
  documents?: Array<{
    verificationId?: string;
    documentId?: string;
    document?: { id: string; name: string; category?: string | null; mimeType?: string | null };
  }>;
}

export interface Certification {
  id: string;
  organizationId: string;
  type: string;
  issuer: string;
  reference: string | null;
  issuedAt: string | null;
  expiresAt: string | null;
  documentId: string | null;
  status: string;
  verifiedBy: string | null;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Project {
  id: string;
  organizationId: string;
  title: string;
  slug: string;
  sector: string;
  countryCode: string;
  province: string | null;
  description: string | null;
  existingAreaHa: number | null;
  targetAreaHa: number | null;
  currentProduction: number | null;
  projectedProduction: number | null;
  fundingNeed: number | null;
  ownContribution: number | null;
  durationMonths: number | null;
  milestones: unknown;
  team: unknown;
  market: unknown;
  risks: unknown;
  impact: unknown;
  fieldStatus: string;
  linkedData: unknown;
  status: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** Canaux COMP-05 (le SMS sortant relève de COMP-06 / CORE-INT-01). */
export type NotificationChannel = 'IN_APP' | 'EMAIL' | 'PUSH';

export interface NotificationItem {
  id: string;
  userId: string;
  type: string;
  title: string;
  body: string | null;
  channel: NotificationChannel;
  payload: Record<string, unknown> | null;
  readAt: string | null;
  createdAt: string;
}

/** GET /notifications → { items, unreadCount } + meta de pagination. */
export interface NotificationListResult {
  items: NotificationItem[];
  unreadCount: number;
}

export interface NotificationPreference {
  id: string;
  userId: string;
  type: string;
  channel: NotificationChannel;
  enabled: boolean;
}

/** Absence de ligne = valeur par défaut activée (opt-out explicite). */
export interface NotificationPreferencesResult {
  preferences: NotificationPreference[];
  default: { enabled: boolean };
}

// ─── Capteurs IoT (IOT-01 → IOT-04) ───────────────────────────

/** Une mesure capteur, telle qu'ingérée (aucune interpolation). */
export type Confidence = 'high' | 'medium' | 'low';

export interface SessionUser {
  id: string;
  email: string | null;
  phone: string | null;
  firstName: string;
  lastName: string;
  locale: string;
  avatarUrl: string | null;
  emailVerified: boolean;
  phoneVerified: boolean;
  organizations: Array<OrganizationRef & { countryCode?: string | null }>;
}

export interface SessionContext {
  user: SessionUser;
  activeOrganizationId: string;
  /** Permissions de COMMUNICATION (affichage) ; le serveur revérifie tout. */
  permissions: string[];
  devOpenAccess: boolean;
}
