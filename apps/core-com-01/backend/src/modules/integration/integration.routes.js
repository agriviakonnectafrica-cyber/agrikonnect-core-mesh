/**
 * `/api/v1/integration` — contrat service-à-service pour les versions V1 à V10.
 *
 * Un service consommateur (marketplace V2, finances V6, logistique V7,
 * semences V8, gouvernance V9, partenaires V10…) peut, PAR CONTRAT :
 *   - ouvrir une conversation entre organisations sur un sujet métier ;
 *   - notifier des utilisateurs (in-app, push) ;
 *   (le SMS sortant n'est plus offert ici depuis le 2026-12-16 : il relève de
 *   COMP-06 / CORE-INT-01 ; la portée `sms` et `POST /sms` ont été retirées) ;
 *   - (V1 seulement, portée `sessions`, Q16-A) révoquer des sessions : vider le
 *     cache d'identité (30 s) du compte et couper ses sockets temps réel ;
 *   - (V1 seulement, portée `directory`) pousser les fiches de l'annuaire de
 *     communication : organisations (nom, pays, profil public) et personnes
 *     (nom, langue, téléphone, adhésions actives). C'est la source qui remplace
 *     toute lecture SQL des tables V1 ; à terme, des événements V1 relayés par
 *     CORE-EVT-02 (contrat PROPOSÉ).
 * Les APPELS restent initiés par une personne (`POST /api/v1/calls` avec son
 * identité V1) : un service ne place pas d'appel au nom d'un utilisateur.
 *
 * Sécurité (charte § 6.5, § 9.3) :
 *   - identité technique : `Authorization: Bearer <jeton de service>`
 *     (`INTEGRATION_SERVICE_TOKENS`, mécanisme V1 existant, comparaison en temps constant) ;
 *   - moindre privilège : chaque service n'a QUE les opérations listées dans
 *     `INTEGRATION_SERVICE_SCOPES` (`v2:conversations|notifications,v9:notifications`) ;
 *     sans entrée, tout est refusé ;
 *   - `Idempotency-Key` OBLIGATOIRE (rangée par service : jamais de rejeu croisé) ;
 *   - ces jetons n'ouvrent AUCUNE route utilisateur, et aucune route utilisateur
 *     n'accepte ces jetons.
 */
import { Router } from 'express';
import { z } from 'zod';

import { asyncHandler } from '../../shared/http/asyncHandler.js';
import { created, success } from '../../shared/http/response.js';
import { ApiError } from '../../shared/errors/ApiError.js';
import { serviceAuth } from '../../middleware/serviceAuth.js';
import { idempotency } from '../../middleware/idempotency.js';
import { validate } from '../../middleware/validate.js';
import { writeLimiter } from '../../middleware/rateLimit.js';
import { ensureBusinessConversationDetaille } from '../../shared/conversations.js';
import { notifyMany } from '../../shared/events.js';
import { emitToOrganizations } from '../../realtime/bus.js';
import { publierEvenement } from '../../ports/eventPublisherPort.js';
import { importerFiches } from '../../ports/directoryPort.js';
import { portIdentite } from '../../ports/identityPort.js';
import { revoquerSessionsS2S, PORTEES_REVOCATION_S2S } from '../../realtime/bus.js';
import { prisma } from '../../config/prisma.js';
import { audit } from '../../shared/audit.js';
import { logger } from '../../shared/http/logger.js';

export const OPERATIONS_INTEGRATION = Object.freeze(['conversations', 'notifications', 'directory', 'sessions']);

/** Fonction pure (testée) : `nom:op1|op2,nom2:op1` → Map(nom → Set(op)). Opérations inconnues ignorées. */
export const lirePortees = (brut = '') => {
  const portees = new Map();
  for (const entree of String(brut).split(',').map((e) => e.trim()).filter(Boolean)) {
    const [nom, ops = ''] = entree.split(':');
    const set = new Set(ops.split('|').map((o) => o.trim()).filter((o) => OPERATIONS_INTEGRATION.includes(o)));
    if (nom && set.size) portees.set(nom.trim(), set);
  }
  return portees;
};

const exigerPortee = (operation) => (req, _res, next) => {
  const ops = lirePortees(process.env.INTEGRATION_SERVICE_SCOPES).get(req.service?.name);
  if (!ops?.has(operation)) return next(ApiError.forbidden(`Opération « ${operation} » non accordée à ce service`));
  return next();
};

/** Idempotence rangée par SERVICE : `comm.integration.<service>.<opération>`. */
const idempotenceService = (operation) => (req, res, next) =>
  idempotency(`comm.integration.${req.service.name}.${operation}`)(req, res, next);

const ID = z.string().trim().min(1).max(128);
const UUID = z.string().uuid();

/** Sujet métier préfixé par la version propriétaire (ex. `V2.ORDER`, `V7.SHIPMENT`). */
export const SUJET_INTEGRATION = /^V(10|[1-9])\.[A-Z][A-Z0-9_]{1,39}$/;

const conversationSchema = z.object({
  subjectType: z.string().regex(SUJET_INTEGRATION, 'subjectType attendu : V<n>.<SUJET> (ex. V2.ORDER)'),
  subjectId: ID,
  participantOrgIds: z.array(ID).min(2).max(20),
}).strict();

const notificationSchema = z.object({
  userIds: z.array(UUID).min(1).max(1000),
  type: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/, 'type attendu : domaine.evenement'),
  title: z.string().trim().min(1).max(160),
  body: z.string().trim().max(1000).optional(),
  channels: z.array(z.enum(['IN_APP', 'PUSH'])).min(1).max(2).default(['IN_APP']),
  /** Lien interne de l'application (même règle que les clients : chemin relatif). */
  link: z.string().regex(/^\/(?!\/)[A-Za-z0-9/_-]*$/).max(200).optional(),
}).strict();

const router = Router();
router.use(serviceAuth);

router.post('/conversations', writeLimiter, exigerPortee('conversations'), idempotenceService('conversations'), validate(conversationSchema),
  asyncHandler(async (req, res) => {
    const { subjectType, subjectId, participantOrgIds } = req.body;
    const { conversation, created: cree } = await ensureBusinessConversationDetaille({ subjectType, subjectId, participantOrgIds });
    if (!conversation) throw ApiError.badRequest('Au moins deux organisations distinctes sont requises');
    if (cree) {
      await publierEvenement({
        type: 'comm.conversation.opened.v1',
        resourceId: conversation.id,
        payload: { conversationId: conversation.id, subjectType, subjectId, participantOrgIds: conversation.participantOrgIds, requestedBy: req.service.name },
      }, { req });
      emitToOrganizations(conversation.participantOrgIds, 'conversation:new', { conversationId: conversation.id, subjectType });
    }
    success(res, { conversationId: conversation.id, created: cree }, { status: cree ? 201 : 200 });
  }));

router.post('/notifications', writeLimiter, exigerPortee('notifications'), idempotenceService('notifications'), validate(notificationSchema),
  asyncHandler(async (req, res) => {
    const { userIds, type, title, body, channels, link } = req.body;
    const creees = await notifyMany([...new Set(userIds)], {
      type, title, body: body ?? null, channels,
      payload: { ...(link ? { link } : {}), source: req.service.name },
      dedupeKey: `int:${req.service.name}:${req.headers['idempotency-key']}`,
    });
    await publierEvenement({
      type: 'comm.notification.requested.v1',
      resourceId: `int:${req.service.name}:${req.headers['idempotency-key']}`,
      payload: { notificationType: type, recipientCount: new Set(userIds).size, channels, requestedBy: req.service.name },
    }, { req });
    created(res, { created: creees.length });
  }));

const ORG_ID = z.string().trim().min(1).max(128);
const organisationAnnuaireSchema = z.object({
  id: ORG_ID,
  name: z.string().trim().min(1).max(200),
  type: z.string().trim().max(60).optional(),
  slug: z.string().trim().max(120).optional(),
  countryCode: z.string().trim().length(2).toUpperCase().optional(),
  publicProfile: z.boolean().optional(),
  active: z.boolean().optional(),
}).strict();
const personneAnnuaireSchema = z.object({
  id: UUID,
  firstName: z.string().trim().max(100).optional(),
  lastName: z.string().trim().max(100).optional(),
  phone: z.string().trim().regex(/^\+[1-9]\d{6,14}$/, 'Numéro E.164 attendu').nullable().optional(),
  phoneVerified: z.boolean().optional(),
  emailVerified: z.boolean().optional(),
  locale: z.string().trim().min(2).max(10).optional(),
  avatarUrl: z.string().url().max(500).nullable().optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED', 'DELETED']).optional(),
  memberships: z.array(z.object({
    organizationId: ORG_ID,
    roles: z.array(z.string().trim().min(1).max(60)).max(30).default([]),
    permissions: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
  }).strict()).max(50).default([]),
}).strict();
const annuaireSchema = z.object({
  organizations: z.array(organisationAnnuaireSchema).max(500).default([]),
  users: z.array(personneAnnuaireSchema).max(500).default([]),
}).strict().refine((b) => b.organizations.length + b.users.length > 0, { message: 'Au moins une fiche' });

/**
 * `POST /integration/directory` — fiches de l'annuaire de communication
 * (portée `directory`, V1 propriétaire de l'identité). Idempotent : rejouer
 * les mêmes fiches ne change rien. Les adhésions absentes d'une fiche de
 * personne passent INACTIVE (la fiche liste toutes ses adhésions ACTIVES).
 */
router.post('/directory', writeLimiter, exigerPortee('directory'), idempotenceService('directory'), validate(annuaireSchema),
  asyncHandler(async (req, res) => {
    const users = req.body.users.map(({ id, phoneVerified, ...u }) => ({
      ...u,
      id,
      phoneVerifiedAt: phoneVerified ? new Date() : null,
    }));
    const bilan = await importerFiches({ organizations: req.body.organizations, users });
    success(res, { imported: bilan });
  }));

/* ═══════════════ Q16-A — révocation de sessions (V1 → COMP-05) ═══════════════
 *
 * V1 reste propriétaire des sessions. Après avoir VALIDÉ sa transaction de
 * révocation (sessions GoTrue supprimées), V1 appelle cette route pour que
 * COMP-05 n'accepte plus les anciens jetons sans attendre l'expiration de son
 * cache d'identité (30 s) et coupe immédiatement les sockets du compte.
 *
 * Contrat (OpenAPI `src/docs/openapi.json`) :
 *  - jeton de service + portée `sessions` ; `Idempotency-Key` obligatoire ;
 *  - origine OBLIGATOIRE et exacte : `X-Source-Bloc: BLOC1`, `X-Source-Version: V1` ;
 *  - `X-Correlation-Id` (UUID) obligatoire, recopié dans l'audit ;
 *  - corps `{ userId, scope: ALL|OTHERS, sessionId?, reason }` ; `OTHERS` exige
 *    `sessionId` (400 sinon : jamais de repli silencieux vers ALL) ;
 *  - REFUS PAR DÉFAUT : la coupure est appliquée d'abord (sens sûr), puis l'acte
 *    est audité en transaction dans `comm_audit_events` (relayé, signé HMAC,
 *    vers COMP-01 / DB_OBS). Échec de la coupure ou de l'audit → 503 : la clé
 *    d'idempotence est libérée et V1 rejoue (rejouer ne fait que recouper).
 */
export const MOTIFS_REVOCATION_V1 = Object.freeze(['LOGOUT', 'SESSIONS_REVOKED', 'ACCOUNT_INACTIVE', 'PASSWORD_CHANGED', 'PASSWORD_RESET']);

export const revocationSchema = z.object({
  userId: UUID,
  scope: z.enum([PORTEES_REVOCATION_S2S.TOUTES, PORTEES_REVOCATION_S2S.AUTRES]),
  sessionId: UUID.optional(),
  reason: z.enum(MOTIFS_REVOCATION_V1),
}).strict().superRefine((b, ctx) => {
  if (b.scope === PORTEES_REVOCATION_S2S.AUTRES && !b.sessionId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['sessionId'], message: 'sessionId requis pour la portée OTHERS' });
  }
  if (b.scope === PORTEES_REVOCATION_S2S.TOUTES && b.sessionId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['sessionId'], message: 'sessionId interdit pour la portée ALL' });
  }
});

/** Origine exigée pour cette route : V1 seulement (Bloc 1), en-têtes exacts. */
export const exigerOrigineV1 = (req, _res, next) => {
  const bloc = req.headers['x-source-bloc'];
  const version = req.headers['x-source-version'];
  if (bloc !== 'BLOC1' || version !== 'V1') {
    return next(new ApiError(400, 'Origine exigée : X-Source-Bloc BLOC1 et X-Source-Version V1', { code: 'SOURCE_INCOHERENTE' }));
  }
  if (!UUID.safeParse(req.headers['x-correlation-id']).success) {
    return next(new ApiError(400, 'En-tête X-Correlation-Id (UUID) requis', { code: 'CORRELATION_ID_REQUIRED' }));
  }
  return next();
};

/**
 * Portée OTHERS sans `sessionId` : 400 explicite (et non le 422 générique de
 * validation). Jamais de repli silencieux vers ALL, jamais d'ignorance.
 */
export const exigerSessionPourAutres = (req, _res, next) => {
  if (req.body?.scope === PORTEES_REVOCATION_S2S.AUTRES && !req.body?.sessionId) {
    return next(new ApiError(400, 'sessionId requis pour la portée OTHERS', { code: 'SESSION_ID_REQUIRED' }));
  }
  return next();
};

/** Journal ERROR structuré, sans identifiant de compte ni message brut. */
const journaliserEchecRevocation = (etape, erreur) => {
  logger.error('[integration] révocation de sessions en échec', {
    evenement: 'integration.sessions_revoke_echec',
    etape,
    erreur: typeof erreur?.name === 'string' ? erreur.name : 'Error',
    codeErreur: typeof erreur?.code === 'string' || typeof erreur?.code === 'number' ? erreur.code : null,
  });
};

router.post('/sessions/revoke', writeLimiter, exigerPortee('sessions'), exigerOrigineV1, exigerSessionPourAutres, idempotenceService('sessions'), validate(revocationSchema),
  asyncHandler(async (req, res) => {
    const { userId, scope, sessionId, reason } = req.body;
    // 1. Coupure (sens sûr d'abord) : cache d'identité puis sockets.
    let entreesCache = 0;
    let sockets = 0;
    try {
      entreesCache = portIdentite().oublierUtilisateur?.(userId) ?? 0;
      sockets = await revoquerSessionsS2S({ userId, portee: scope, sessionGardee: sessionId ?? null });
    } catch (erreur) {
      journaliserEchecRevocation('coupure', erreur);
      throw new ApiError(503, 'Révocation momentanément impossible, à rejouer', { code: 'REVOCATION_UNAVAILABLE' });
    }
    // 2. Audit transactionnel (outbox relayée et signée vers DB_OBS) : sans acte, pas d'accusé.
    try {
      await prisma.$transaction(async (tx) => audit({
        db: tx,
        action: 'comm.session.revoked',
        resource: 'USER',
        resourceId: userId,
        req,
        newValue: {
          scope, reason, sockets, cacheEntries: entreesCache,
          service: req.service.name, correlationId: req.headers['x-correlation-id'],
        },
      }));
    } catch (erreur) {
      journaliserEchecRevocation('audit', erreur);
      throw new ApiError(503, 'Audit indisponible : révocation à rejouer', { code: 'AUDIT_UNAVAILABLE' });
    }
    success(res, { revoked: true, scope, sockets, cacheEntries: entreesCache });
  }));

export default router;
