/**
 * `/api/v1/comm-profile` — profil de COMMUNICATION de l'utilisateur courant
 * (≠ profil métier V1). Lecture : tout utilisateur identifié ; écriture :
 * l'utilisateur lui-même (aucun identifiant d'autrui n'est accepté).
 */
import { Router } from 'express';
import { z } from 'zod';

import { asyncHandler } from '../../shared/http/asyncHandler.js';
import { created, success } from '../../shared/http/response.js';
import { authenticate } from '../../middleware/auth.js';
import { resolveTenant } from '../../middleware/tenant.js';
import { validate } from '../../middleware/validate.js';
import { writeLimiter } from '../../middleware/rateLimit.js';
import { MOTIF_HEURE } from '../../shared/silenceUtilisateur.js';
import * as service from './commProfile.service.js';

const profilSchema = z.object({
  displayName: z.string().trim().max(service.NOM_MAX).nullable().optional(),
  avatarKey: z.string().max(500).nullable().optional(),
  mood: z.string().trim().max(service.HUMEUR_MAX).nullable().optional(),
  visibility: z.object({
    lastSeen: z.enum(['EVERYONE', 'CONTACTS', 'NOBODY']).optional(),
    readReceipts: z.boolean().optional(),
    statusPrivacy: z.enum(['ALL_CONTACTS', 'SELECTED']).optional(),
    statusAudienceOrgIds: z.array(z.string().min(1).max(60)).max(256).optional(),
  }).strict().optional(),
  quietHours: z.object({
    enabled: z.boolean().optional(),
    start: z.string().regex(MOTIF_HEURE, 'HH:MM attendu').optional(),
    end: z.string().regex(MOTIF_HEURE, 'HH:MM attendu').optional(),
    timezone: z.string().min(3).max(64).optional(),
  }).strict().optional(),
}).strict();

const uploadSchema = z.object({
  mimeType: z.string().trim().min(3).max(120),
  sizeBytes: z.coerce.number().int().positive(),
}).strict();

const router = Router();
router.use(authenticate, resolveTenant);

router.get('/', asyncHandler(async (req, res) => success(res, await service.lireProfil(req))));

router.put('/', writeLimiter, validate(profilSchema), asyncHandler(async (req, res) =>
  success(res, await service.modifierProfil(req.body, req), { message: 'Profil de communication enregistré' })));

router.post('/avatar/upload-url', writeLimiter, validate(uploadSchema), asyncHandler(async (req, res) =>
  created(res, await service.preparerTeleversementAvatar(req.body, req), { message: 'URL de dépôt prête' })));

export default router;
