/**
 * `/api/v1/integration` — contrat service-à-service pour les versions V1 à V10.
 *
 * Un service consommateur (marketplace V2, finances V6, logistique V7,
 * semences V8, gouvernance V9, partenaires V10…) peut, PAR CONTRAT :
 *   - ouvrir une conversation entre organisations sur un sujet métier ;
 *   - notifier des utilisateurs (in-app, push ; SMS en opt-in) ;
 *   - demander un SMS de notification (consentement, numéro vérifié, heures
 *     silencieuses et plafonds appliqués par le chemin SMS unique) ;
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
import { envoyerSmsNotification } from '../../shared/smsNotification.js';
import { emitToOrganizations } from '../../realtime/bus.js';
import { publierEvenement } from '../../ports/eventPublisherPort.js';
import { importerFiches } from '../../ports/directoryPort.js';

export const OPERATIONS_INTEGRATION = Object.freeze(['conversations', 'notifications', 'sms', 'directory']);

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
  channels: z.array(z.enum(['IN_APP', 'PUSH', 'SMS'])).min(1).max(3).default(['IN_APP']),
  /** Lien interne de l'application (même règle que les clients : chemin relatif). */
  link: z.string().regex(/^\/(?!\/)[A-Za-z0-9/_-]*$/).max(200).optional(),
  organizationIds: z.array(ID).max(20).optional(),
}).strict();

const smsSchema = z.object({
  userId: UUID,
  text: z.string().trim().min(1).max(480),
  organizationIds: z.array(ID).max(20).optional(),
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
    const { userIds, type, title, body, channels, link, organizationIds } = req.body;
    const creees = await notifyMany([...new Set(userIds)], {
      type, title, body: body ?? null, channels,
      payload: { ...(link ? { link } : {}), source: req.service.name },
      dedupeKey: `int:${req.service.name}:${req.headers['idempotency-key']}`,
      sms: organizationIds ? { organizationIds } : null,
    });
    await publierEvenement({
      type: 'comm.notification.requested.v1',
      resourceId: `int:${req.service.name}:${req.headers['idempotency-key']}`,
      payload: { notificationType: type, recipientCount: new Set(userIds).size, channels, requestedBy: req.service.name },
    }, { req });
    created(res, { created: creees.length });
  }));

router.post('/sms', writeLimiter, exigerPortee('sms'), idempotenceService('sms'), validate(smsSchema),
  asyncHandler(async (req, res) => {
    const resultat = await envoyerSmsNotification({ userId: req.body.userId, texte: req.body.text, organizationIds: req.body.organizationIds ?? null });
    // `sent: false` + `skipReason` (NO_CONSENT, QUIET_HOURS, NO_PHONE…) n'est pas une erreur du contrat.
    success(res, { sent: Boolean(resultat?.sent), skipReason: resultat?.skipReason ?? (resultat?.error ? 'ERROR' : null) }, { status: 202 });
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

export default router;
