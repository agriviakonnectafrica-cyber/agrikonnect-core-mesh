import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../shared/http/asyncHandler.js';
import { success, created, paginated } from '../../shared/http/response.js';
import { authenticate } from '../../middleware/auth.js';
import { resolveTenant } from '../../middleware/tenant.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { writeLimiter } from '../../middleware/rateLimit.js';
import { idempotency } from '../../middleware/idempotency.js';
import { ApiError } from '../../shared/errors/ApiError.js';
import { paginationSchema } from '../../shared/pagination.js';
import * as service from './messaging.service.js';
import * as blocks from './blocks.service.js';

const startSchema = z.object({
  // Seuls DIRECT et GROUP : les sujets des anciens modules métier V1 sont retirés.
  subjectType: z.enum(['DIRECT', 'GROUP']),
  // Ignoré avec `targetUserId` (sujet calculé par le serveur).
  subjectId: z.string().min(10).max(80),
  participantOrgIds: z.array(z.string().min(10).max(60)).max(5).default([]),
  /**
   * MSG-01 levée (2026-12-09) : conversation DIRECTE avec une PERSONNE active,
   * quelle que soit son organisation (ou sans organisation). Le serveur fixe
   * alors les participants (espaces personnels) et le sujet.
   */
  targetUserId: z.string().uuid().optional(),
  firstMessage: z.string().trim().max(3000).optional(),
}).refine((v) => v.targetUserId || v.participantOrgIds.length >= 1, {
  message: 'participantOrgIds ou targetUserId requis',
  path: ['participantOrgIds'],
});

const messageSchema = z.object({
  body: z.string().trim().min(1, 'Message vide').max(3000),
  attachments: z.array(z.string().max(500)).max(5).default([]),
  /**
   * OFF-4a — identifiant local du client hors ligne (même format que le socket
   * `send_message`). Sans ce champ, la validation le retirait : un renvoi REST
   * après réponse perdue créait un doublon, et l'identifiant serveur différait
   * de l'identifiant local (OFF-4b côté Mobile). `postMessage` rejoue déjà un
   * message existant du même expéditeur dans le même fil (D2).
   */
  localTempId: z.string().min(20).max(40).regex(/^[A-Za-z0-9_-]+$/).optional(),
});

const listSchema = paginationSchema.omit({ sort: true, order: true });

/** Fil de discussion : curseur `before` plutôt que page/limit. */
const threadSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: z.string().datetime({ offset: true }).optional(),
});

const idParam = z.object({ id: z.string().min(10).max(60) });

const router = Router();

/*
 * P-02 / P02-ARB-01 (X-4, DN-4.2) — liste PERSONNELLE des blocages.
 * EXCEPTION UNIQUE du module : déclarée AVANT `router.use(authenticate,
 * resolveTenant)`, donc sans `resolveTenant` : `authorize` lit
 * `req.user.roles` (adhésions ACTIVES d'organisations non supprimées, calculées
 * par `authenticate`). `X-Organization-Id` est sans effet. Validation stricte :
 * seuls `page` et `limit` sont admis ; tout autre paramètre (notamment une
 * identité) est refusé en 400. Preuve structurelle : P02-TSEC-06.
 */
const blocksListSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

const validerListeBlocages = (req, _res, next) => {
  const resultat = blocksListSchema.safeParse(req.query ?? {});
  if (!resultat.success) {
    return next(new ApiError(400, 'Paramètre non admis', { code: 'VALIDATION_ERROR' }));
  }
  req.query = resultat.data;
  return next();
};

router.get('/blocks', authenticate, authorize('messages.read'), validerListeBlocages, asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await blocks.listerBlocages(req.query, req);
  return success(res, { items }, {
    meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
}));

router.use(authenticate, resolveTenant);

/*
 * P-02 / DN-4.1 (DC-A6, X-12) — blocage et déblocage : organisation active
 * (H-03, `resolveTenant`), `messages.write`, `writeLimiter`, compte vérifié
 * (H-07, `gardeCommunication` dans routes/index.js).
 */
const blockBodySchema = z.object({ userId: z.string().uuid() }).strict();
const blockParam = z.object({ userId: z.string().min(1).max(60) });

router.post('/blocks', writeLimiter, authorize('messages.write'), validate(blockBodySchema), asyncHandler(async (req, res) => {
  const resultat = await blocks.bloquer(req.body.userId, req);
  return resultat.replayed
    ? success(res, resultat, { message: 'Utilisateur déjà bloqué' })
    : created(res, resultat, { message: 'Utilisateur bloqué' });
}));

router.delete('/blocks/:userId', writeLimiter, authorize('messages.write'), validate(blockParam, 'params'), asyncHandler(async (req, res) =>
  success(res, await blocks.debloquer(req.params.userId, req), { message: 'Utilisateur débloqué' })));

// MSG-01 — une conversation est toujours rattachée à un objet métier
router.post('/conversations', writeLimiter, authorize('messages.write'), idempotency('comm.conversation.start', { facultatif: true }), validate(startSchema), asyncHandler(async (req, res) => {
  const { conversation, replayed } = await service.startConversation(req.body, req);
  return replayed
    ? success(res, conversation, { message: 'Conversation existante réutilisée' })
    : created(res, conversation, { message: 'Conversation ouverte' });
}));

router.get('/contacts', authorize('messages.read'), asyncHandler(async (req, res) => {
  // `items` : organisations (contrat historique) ; `users` : personnes (ajout rétrocompatible).
  const { items, users } = await service.annuaireContacts(req, { q: typeof req.query.q === 'string' ? req.query.q.slice(0, 100) : '' });
  return success(res, { items, users });
}));


const groupCreateSchema = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(300).optional(),
  participantOrgIds: z.array(z.string().min(10).max(60)).min(1).max(30),
});
const groupMemberSchema = z.object({ organizationId: z.string().min(10).max(60) });

/**
 * D3 — 201 si le groupe est CRÉÉ, 200 s'il est RÉUTILISÉ (même identité) ;
 * `data.reused` le dit aussi. D2 — `data.partial` et `data.rejectedParticipantOrgIds`
 * signalent les participants non retenus (sans motif).
 */
router.post('/groups', writeLimiter, authorize('messages.write'), idempotency('comm.group.create', { facultatif: true }), validate(groupCreateSchema), asyncHandler(async (req, res) => {
  const groupe = await service.createGroup(req.body, req);
  const suffixe = groupe.partial ? ' : certains participants n’ont pas été retenus' : '';
  return groupe.reused
    ? success(res, groupe, { message: `Groupe existant réutilisé${suffixe}` })
    : created(res, groupe, { message: `Groupe créé${suffixe}` });
}));

router.post('/conversations/:id/members', authorize('messages.write'), validate(idParam, 'params'), validate(groupMemberSchema), asyncHandler(async (req, res) =>
  success(res, await service.addGroupMember(req.params.id, req.body.organizationId, req), { message: 'Membre ajouté' })));

router.delete('/conversations/:id/members/:orgId', authorize('messages.write'), asyncHandler(async (req, res) =>
  success(res, await service.removeGroupMember(req.params.id, req.params.orgId, req), { message: 'Membre retiré' })));


/*
 * Pièces jointes — URL de dépôt signée. La clé est produite par le serveur dans
 * l'organisation active ; le client dépose le fichier (PUT) puis envoie la clé
 * dans `attachments` du message.
 */
const attachmentUploadSchema = z.object({
  filename: z.string().trim().min(1).max(200).optional(),
  mimeType: z.string().trim().min(3).max(120),
  sizeBytes: z.coerce.number().int().positive(),
  kind: z.enum(['IMAGE', 'AUDIO', 'DOCUMENT']).optional(),
  /** MSG-01 levée : fil de destination (clé rangée dans l'espace de l'expéditeur pour ce fil). */
  conversationId: z.string().min(1).max(60).optional(),
}).strict();

router.post('/attachments/upload-url', writeLimiter, authorize('messages.write'), validate(attachmentUploadSchema),
  asyncHandler(async (req, res) =>
    created(res, await service.preparerTeleversementPiece(req.body, req), { message: 'URL de dépôt prête' })));

const deltaSyncSchema = z.object({
  lastPulledAt: z.number().int().nonnegative().default(0),
  roomIds: z.array(z.string().min(1).max(60)).max(200).optional(),
});

router.post('/sync', authorize('messages.read'), validate(deltaSyncSchema), asyncHandler(async (req, res) =>
  success(res, await service.deltaSync(req.body, req))));

router.get('/conversations', authorize('messages.read'), validate(listSchema, 'query'), asyncHandler(async (req, res) => {
  const { items, total, page, limit, totalUnread } = await service.listConversations(req.query, req);
  return success(res, { items, totalUnread }, {
    meta: { page: Number(page), limit: Number(limit), total: Number(total), totalPages: Math.ceil(total / limit) },
  });
}));

// Fiche des interlocuteurs (en-tête de l'écran de discussion, fiche contact).
router.get('/conversations/:id/peers', authorize('messages.read'), validate(idParam, 'params'), asyncHandler(async (req, res) =>
  success(res, await service.getConversationPeers(req.params.id, req))));

router.get('/conversations/:id/messages', authorize('messages.read'), validate(idParam, 'params'),
  validate(threadSchema, 'query'), asyncHandler(async (req, res) => {
    const { conversation, items, hasMore, nextCursor } = await service.listMessages(req.params.id, req.query, req);
    return success(res, { conversation, messages: items }, {
      meta: { hasMore, nextCursor, count: items.length },
    });
  }));

/*
 * D-P5-01 (arbitrage du fondateur, option A) : l'envoi honore `Idempotency-Key`
 * avec le middleware existant. Même clé + même requête → rejeu de la réponse
 * d'origine (`Idempotent-Replayed: true`), aucun second message ; même clé +
 * requête différente → 409 IDEMPOTENCY_KEY_REUSED en origine stricte. La clé est
 * facultative (anciens clients sans en-tête inchangés) et l'empreinte inclut la
 * conversation (`avecParametres`). Le rejeu par `localTempId` (D2) reste actif.
 */
router.post('/conversations/:id/messages', authorize('messages.write'), validate(idParam, 'params'),
  idempotency('comm.message.post', { facultatif: true, avecParametres: true }),
  validate(messageSchema), asyncHandler(async (req, res) =>
    created(res, await service.postMessage(req.params.id, req.body, req), { message: 'Message envoyé' })));

router.post('/conversations/:id/archive', authorize('messages.write'), validate(idParam, 'params'), asyncHandler(async (req, res) =>
  success(res, await service.archiveConversation(req.params.id, req), { message: 'Conversation archivée' })));

// Modération : blocage d'un fil (plus aucun message possible)
router.post('/conversations/:id/block', authorize('messages.moderate'), validate(idParam, 'params'),
  validate(z.object({ reason: z.string().trim().min(5, 'Motif requis').max(500) })), asyncHandler(async (req, res) =>
    success(res, await service.blockConversation(req.params.id, req.body, req), { message: 'Conversation bloquée' })));

export default router;
