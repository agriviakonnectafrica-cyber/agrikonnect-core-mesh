/**
 * Profil de COMMUNICATION (CORE-COM-01, COMP-05) — distinct du profil métier V1.
 *
 * Contenu : nom affiché et avatar pour la messagerie, humeur, visibilité
 * (vu à / accusés de lecture / audience par défaut des statuts), heures de
 * silence personnelles. Le profil agrège en lecture seule l'état des canaux
 * déjà gérés ailleurs : consentement SMS (`/sms/consent`) et appareils Push
 * (`/comm/me/push-devices`) ; il ne les duplique pas.
 *
 * Aucune donnée V1 n'est modifiée : nom, prénom, téléphone et e-mail du
 * compte restent la propriété de V1 (charte § 2.1).
 */
import { prisma } from '../../config/prisma.js';
import { supabaseAdmin } from '../../config/supabase.js';
import { env } from '../../config/env.js';
import { ApiError } from '../../shared/errors/ApiError.js';
import { logger } from '../../shared/http/logger.js';
import { estCleDeLOrganisation, nouvelleCleStockage } from '../../shared/storageKeys.js';
import { fenetreUtilisateur, silenceParDefaut } from '../../shared/silenceUtilisateur.js';
import { dansFenetreSilence } from '../../shared/quietHours.js';
import { normaliserTypeMime } from '../../shared/media/typesMime.js';
import { organisationsContacts, signerMedias } from '../status/status.service.js';
import * as push from '../push/push.service.js';
import * as sms from '../smsDelivery/smsDelivery.service.js';

export const HUMEURS_SUGGEREES = Object.freeze([
  'Disponible', 'Au champ', 'En réunion', 'En déplacement', 'Occupé·e', 'Appels urgents uniquement',
]);
export const NOM_MAX = 60;
export const HUMEUR_MAX = 80;
export const TYPES_AVATAR = Object.freeze({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' });
export const TAILLE_MAX_AVATAR = 5 * 1024 * 1024;

export const PROFIL_PAR_DEFAUT = Object.freeze({
  displayName: null,
  avatarKey: null,
  mood: null,
  lastSeenVisibility: 'CONTACTS',
  readReceipts: true,
  statusPrivacy: 'ALL_CONTACTS',
  statusAudienceOrgIds: [],
  quietHoursEnabled: false,
  quietHoursStart: null,
  quietHoursEnd: null,
  timezone: null,
});

/** Nom proposé par défaut : celui du compte V1 (lecture seule, déjà résolu par le port d'identité). */
const nomDuCompte = (user) => [user?.profile?.firstName, user?.profile?.lastName].filter(Boolean).join(' ').trim() || null;

export const lireProfil = async (req) => {
  const userId = req.user.id;
  const organizationId = req.tenant.organizationId;
  const ligne = await prisma.commProfile.findUnique({ where: { userId } });
  const profil = { ...PROFIL_PAR_DEFAUT, ...(ligne ?? {}) };
  const defauts = silenceParDefaut();
  const fenetre = fenetreUtilisateur(profil, defauts);

  const [urls, appareils, consentement] = await Promise.all([
    signerMedias([profil.avatarKey]),
    push.lister(req).catch((erreur) => {
      logger.warn('[comm-profile] appareils Push illisibles :', erreur?.message ?? erreur);
      return null;
    }),
    sms.getSmsConsent({ organizationId, userId }).catch(() => null),
  ]);

  return {
    userId,
    persisted: Boolean(ligne),
    displayName: profil.displayName,
    accountName: nomDuCompte(req.user),
    effectiveDisplayName: profil.displayName || nomDuCompte(req.user) || 'Moi',
    avatarKey: profil.avatarKey,
    avatarUrl: profil.avatarKey ? urls.get(profil.avatarKey) ?? null : null,
    mood: profil.mood,
    moodSuggestions: HUMEURS_SUGGEREES,
    visibility: {
      lastSeen: profil.lastSeenVisibility,
      readReceipts: profil.readReceipts,
      statusPrivacy: profil.statusPrivacy,
      statusAudienceOrgIds: profil.statusAudienceOrgIds ?? [],
    },
    quietHours: {
      enabled: profil.quietHoursEnabled,
      start: profil.quietHoursStart ?? defauts.start,
      end: profil.quietHoursEnd ?? defauts.end,
      timezone: profil.timezone ?? defauts.timezone,
      activeNow: fenetre ? dansFenetreSilence(new Date(), fenetre).silencieux : false,
      appliesTo: ['PUSH', 'SMS'],
      exceptions: ['call.incoming', 'OTP'],
    },
    sms: {
      purpose: env.SMS_ALERT_PURPOSE,
      consent: consentement
        ? { status: consentement.status, grantedAt: consentement.grantedAt, withdrawnAt: consentement.withdrawnAt, noticeVersion: consentement.noticeVersion }
        : null,
      optedIn: Boolean(consentement && consentement.status === 'GRANTED' && !consentement.withdrawnAt),
      manageAt: '/api/v1/sms/consent',
    },
    push: {
      devices: appareils ?? [],
      available: appareils !== null,
      manageAt: '/api/v1/comm/me/push-devices',
    },
    updatedAt: ligne?.updatedAt ?? null,
  };
};

/** Mise à jour partielle (PUT idempotent : mêmes valeurs → même état). */
export const modifierProfil = async (entree, req) => {
  const userId = req.user.id;
  const organizationId = req.tenant.organizationId;
  const data = {};

  if (entree.displayName !== undefined) data.displayName = entree.displayName ? entree.displayName.trim() : null;
  if (entree.mood !== undefined) data.mood = entree.mood ? entree.mood.trim() : null;
  if (entree.avatarKey !== undefined) {
    if (entree.avatarKey !== null && (!estCleDeLOrganisation(entree.avatarKey, organizationId) || entree.avatarKey.split('/')[1] !== 'media')) {
      throw ApiError.badRequest('Avatar refusé : clé de stockage de ton organisation attendue', [{ field: 'avatarKey', code: 'invalid_storage_key' }]);
    }
    data.avatarKey = entree.avatarKey;
  }
  const v = entree.visibility ?? {};
  if (v.lastSeen !== undefined) data.lastSeenVisibility = v.lastSeen;
  if (v.readReceipts !== undefined) data.readReceipts = v.readReceipts;
  if (v.statusPrivacy !== undefined) data.statusPrivacy = v.statusPrivacy;
  if (v.statusAudienceOrgIds !== undefined) {
    const contacts = await organisationsContacts(organizationId);
    const retenus = [...new Set(v.statusAudienceOrgIds)].filter((id) => contacts.has(id) || id === organizationId);
    if (retenus.length !== new Set(v.statusAudienceOrgIds).size) {
      throw ApiError.badRequest('Audience : seuls tes contacts de conversation sont acceptés', [{ field: 'visibility.statusAudienceOrgIds', code: 'not_a_contact' }]);
    }
    data.statusAudienceOrgIds = retenus;
  }
  const q = entree.quietHours ?? {};
  if (q.enabled !== undefined) data.quietHoursEnabled = q.enabled;
  if (q.start !== undefined) data.quietHoursStart = q.start;
  if (q.end !== undefined) data.quietHoursEnd = q.end;
  if (q.timezone !== undefined) {
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: q.timezone }).format(new Date());
    } catch {
      throw ApiError.badRequest('Fuseau horaire inconnu (ex. Africa/Kinshasa)', [{ field: 'quietHours.timezone', code: 'invalid' }]);
    }
    data.timezone = q.timezone;
  }

  const final = { ...PROFIL_PAR_DEFAUT, ...((await prisma.commProfile.findUnique({ where: { userId } })) ?? {}), ...data };
  if (final.statusPrivacy === 'SELECTED' && !(final.statusAudienceOrgIds ?? []).length) {
    throw ApiError.badRequest('Audience « contacts choisis » : choisis au moins un contact', [{ field: 'visibility.statusAudienceOrgIds', code: 'empty' }]);
  }

  // `avatarKey` remplacé : l'ancien média est retiré du stockage (sans bloquer).
  const avant = data.avatarKey !== undefined ? await prisma.commProfile.findUnique({ where: { userId }, select: { avatarKey: true } }) : null;
  await prisma.commProfile.upsert({ where: { userId }, create: { userId, ...data }, update: data });
  if (avant?.avatarKey && avant.avatarKey !== data.avatarKey && supabaseAdmin) {
    await supabaseAdmin.storage.from(env.SUPABASE_BUCKET_MEDIA).remove([avant.avatarKey])
      .catch((erreur) => logger.warn('[comm-profile] ancien avatar non supprimé :', erreur?.message ?? erreur));
  }
  return lireProfil(req);
};

/** URL de dépôt signée pour l'avatar de communication. */
export const preparerTeleversementAvatar = async ({ mimeType, sizeBytes }, req) => {
  const type = normaliserTypeMime(mimeType);
  const extension = TYPES_AVATAR[type];
  if (!extension) throw ApiError.badRequest('Image JPEG, PNG ou WebP attendue', [{ field: 'mimeType', code: 'unsupported' }]);
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > TAILLE_MAX_AVATAR) {
    throw ApiError.badRequest('Avatar vide ou trop volumineux (maximum 5 Mo)', [{ field: 'sizeBytes', code: 'out_of_range' }]);
  }
  if (!supabaseAdmin) {
    throw new ApiError(503, 'Stockage des médias indisponible (SUPABASE_SERVICE_ROLE_KEY absente)', { code: 'MEDIA_STORAGE_UNAVAILABLE' });
  }
  const cle = nouvelleCleStockage(req.tenant.organizationId, 'media', extension);
  const { data, error } = await supabaseAdmin.storage.from(env.SUPABASE_BUCKET_MEDIA).createSignedUploadUrl(cle);
  if (error || !data?.signedUrl) throw new ApiError(502, 'Le stockage n’a pas fourni d’URL de dépôt', { code: 'MEDIA_UPLOAD_URL_FAILED' });
  return { media: { storageKey: cle, mimeType: type, sizeBytes }, uploadUrl: data.signedUrl };
};

export { accusesMasques, visibiliteDerniereVue } from './accusesLecture.js';
