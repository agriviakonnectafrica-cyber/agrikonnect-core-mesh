/**
 * `/api/v1/statuses` — statuts éphémères 24 h (CORE-INT-01 · Messages).
 *
 * Identité : `authenticate` (IdentityContextPort) puis organisation active
 * (`resolveTenant`). Droits : `messages.read` pour lire, `messages.write` pour
 * publier, voir ses spectateurs ou supprimer. Les écritures passent aussi par
 * la garde « compte vérifié » (routes/index.js) et `writeLimiter`.
 */
import { Router } from 'express';
import { z } from 'zod';

import { asyncHandler } from '../../shared/http/asyncHandler.js';
import { created, success } from '../../shared/http/response.js';
import { authenticate } from '../../middleware/auth.js';
import { resolveTenant } from '../../middleware/tenant.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { writeLimiter } from '../../middleware/rateLimit.js';
import { idempotency } from '../../middleware/idempotency.js';
import * as service from './status.service.js';

const statusSchema = z.object({
  kind: z.enum(['TEXT', 'IMAGE', 'AUDIO']),
  text: z.string().max(service.TEXTE_MAX * 2).optional(),
  backgroundColor: z.string().regex(service.MOTIF_COULEUR, 'Couleur #RRGGBB attendue').optional(),
  font: z.enum(service.POLICES).optional(),
  mediaKey: z.string().max(500).optional(),
  mediaMimeType: z.string().max(120).optional(),
  durationMs: z.coerce.number().int().positive().max(service.DUREE_MAX_NOTE_VOCALE_MS).optional(),
  caption: z.string().max(service.LEGENDE_MAX * 2).optional(),
  privacy: z.enum(['ALL_CONTACTS', 'SELECTED']).optional(),
  audienceOrgIds: z.array(z.string().min(1).max(60)).max(256).optional(),
  localTempId: z.string().min(20).max(40).regex(/^[A-Za-z0-9_-]+$/).optional(),
}).strict();

const uploadSchema = z.object({
  mimeType: z.string().trim().min(3).max(120),
  sizeBytes: z.coerce.number().int().positive(),
}).strict();

const idParam = z.object({ id: z.string().uuid() });

const router = Router();
router.use(authenticate, resolveTenant);

router.get('/', authorize('messages.read'), asyncHandler(async (req, res) =>
  success(res, await service.listerStatuts(req))));

router.post('/media/upload-url', writeLimiter, authorize('messages.write'), validate(uploadSchema), asyncHandler(async (req, res) =>
  created(res, await service.preparerTeleversementMedia(req.body, req), { message: 'URL de dépôt prête' })));

router.post('/', writeLimiter, authorize('messages.write'), idempotency('comm.status.publish', { facultatif: true }),
  validate(statusSchema), asyncHandler(async (req, res) => {
    const { status, replayed } = await service.publierStatut(req.body, req);
    return replayed
      ? success(res, { ...status, replayed: true }, { message: 'Statut déjà publié' })
      : created(res, { ...status, replayed: false }, { message: 'Statut publié' });
  }));

router.post('/:id/view', authorize('messages.read'), validate(idParam, 'params'), asyncHandler(async (req, res) =>
  success(res, await service.marquerVu(req.params.id, req))));

router.get('/:id/viewers', authorize('messages.write'), validate(idParam, 'params'), asyncHandler(async (req, res) =>
  success(res, await service.listerSpectateurs(req.params.id, req))));

router.delete('/:id', writeLimiter, authorize('messages.write'), validate(idParam, 'params'), asyncHandler(async (req, res) =>
  success(res, await service.supprimerStatut(req.params.id, req), { message: 'Statut supprimé' })));

export default router;
