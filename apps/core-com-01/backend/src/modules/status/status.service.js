/**
 * Statuts éphémères 24 h — CORE-INT-01 · Messages.
 *
 * Règles :
 *  - `expiresAt = createdAt + 24 h` exactement (contrainte CHECK en base) ;
 *  - un statut expiré n'est JAMAIS renvoyé ni affiché : chaque lecture filtre
 *    `expiresAt > maintenant`, indépendamment de la purge ;
 *  - purge physique (statut, vues en cascade, média du stockage) par la tâche
 *    `status.purgeExpired` (src/jobs) ET à la volée à chaque lecture de liste ;
 *  - audience :
 *      ALL_CONTACTS : la propre organisation de l'auteur et toute organisation
 *                     partageant une conversation OUVERTE avec elle ;
 *      SELECTED     : uniquement les organisations choisies (parmi ces contacts) ;
 *    les relations bloquées (P-02, dans les deux sens) ne voient rien ;
 *  - un statut hors audience, expiré ou inexistant répond 404 (même réponse) ;
 *  - la liste des spectateurs n'est servie qu'à l'auteur, sans les
 *    spectateurs qui ont désactivé leurs accusés de lecture ;
 *  - événement `comm.status.published.v1` (Outbox, sans texte ni média).
 */
import crypto from 'node:crypto';

import { prisma } from '../../config/prisma.js';
import { supabaseAdmin } from '../../config/supabase.js';
import { env } from '../../config/env.js';
import { ApiError } from '../../shared/errors/ApiError.js';
import { logger } from '../../shared/http/logger.js';
import { isClientId } from '../../shared/ids.js';
import { estCleDeLOrganisation, nouvelleCleStockage } from '../../shared/storageKeys.js';
import { toutesRelationsBloquees } from '../../shared/userBlocks.js';
import { emitToOrganizations, emitToUser } from '../../realtime/bus.js';
import { confirmerEvenements, publierEvenement } from '../../ports/eventPublisherPort.js';
import { normaliserTypeMime, TYPES_PIECES_JOINTES } from '../../shared/media/typesMime.js';
import { organisations as organisationsAnnuaire } from '../../ports/directoryPort.js';

export const DUREE_STATUT_MS = 24 * 3600 * 1000;
export const DUREE_MAX_NOTE_VOCALE_MS = 60 * 1000;
export const TAILLE_MAX_MEDIA_STATUT = 10 * 1024 * 1024;
export const TEXTE_MAX = 700;
export const LEGENDE_MAX = 300;
export const POLICES = Object.freeze(['SANS', 'SERIF', 'MONO', 'MANUSCRITE']);
export const COULEUR_PAR_DEFAUT = '#1B4332';
export const MOTIF_COULEUR = /^#[0-9A-Fa-f]{6}$/;
export const TTL_URL_MEDIA_SECONDES = 3600;
export const LOT_PURGE = 200;

/** Types de média d'un statut : images et notes vocales uniquement (pas de vidéo). */
export const TYPES_MEDIA_STATUT = Object.freeze(
  Object.fromEntries(Object.entries(TYPES_PIECES_JOINTES).filter(([mime]) => mime.startsWith('image/') || mime.startsWith('audio/'))),
);

/* ───────────────────────── Horloge et stockage (injectables) ───────────────────────── */

let horloge = () => new Date();
/** Tests uniquement. */
export const definirHorloge = (fn) => {
  horloge = fn ?? (() => new Date());
};

const suppresseurParDefaut = async (cles) => {
  if (!supabaseAdmin) return { removed: 0, unavailable: true };
  const { data, error } = await supabaseAdmin.storage.from(env.SUPABASE_BUCKET_MEDIA).remove(cles);
  if (error) throw new Error(error.message);
  return { removed: Array.isArray(data) ? data.length : cles.length };
};
let suppresseurMedias = suppresseurParDefaut;
/** Tests uniquement : remplace la suppression des médias dans le stockage. */
export const definirSuppresseurMedias = (fn) => {
  suppresseurMedias = fn ?? suppresseurParDefaut;
};

/** URL de lecture signées (bucket médias) ; `null` si le stockage est absent. */
export const signerMedias = async (cles) => {
  const uniques = [...new Set(cles.filter(Boolean))];
  const urls = new Map();
  if (!uniques.length || !supabaseAdmin) return urls;
  try {
    const { data, error } = await supabaseAdmin.storage.from(env.SUPABASE_BUCKET_MEDIA).createSignedUrls(uniques, TTL_URL_MEDIA_SECONDES);
    if (error) throw new Error(error.message);
    for (const ligne of data ?? []) if (ligne?.path && ligne?.signedUrl) urls.set(ligne.path, ligne.signedUrl);
  } catch (erreur) {
    logger.warn('[status] signature des médias impossible :', erreur?.message ?? erreur);
  }
  return urls;
};

/* ───────────────────────── Règles pures (testées sans base) ───────────────────────── */

export const expirationDe = (creeLe) => new Date(creeLe.getTime() + DUREE_STATUT_MS);

export const estExpire = (statut, maintenant = horloge()) => new Date(statut.expiresAt).getTime() <= maintenant.getTime();

/**
 * Un spectateur peut-il voir ce statut ?
 * @param {object} statut ligne `comm_statuses`
 * @param {{ userId: string, organizationId: string, contacts: Set<string>, bloques: Set<string>, maintenant?: Date }} lecteur
 */
export const peutVoir = (statut, { userId, organizationId, contacts, bloques, maintenant = horloge() }) => {
  if (!statut || estExpire(statut, maintenant)) return false;
  if (statut.userId === userId) return true;
  if (bloques?.has(statut.userId)) return false;
  if (statut.privacy === 'SELECTED') return (statut.audienceOrgIds ?? []).includes(organizationId);
  return statut.organizationId === organizationId || Boolean(contacts?.has(statut.organizationId));
};

/** Contrôle d'un statut à publier (pur). Lève 422 avec le champ fautif. */
export const validerContenu = (entree, organizationId) => {
  const erreur = (field, code, message) => ApiError.badRequest(message, [{ field, code }]);
  const kind = entree.kind;
  if (kind === 'TEXT') {
    const texte = String(entree.text ?? '').trim();
    if (!texte) throw erreur('text', 'required', 'Texte du statut requis');
    if (texte.length > TEXTE_MAX) throw erreur('text', 'too_long', `Texte limité à ${TEXTE_MAX} caractères`);
    if (entree.mediaKey) throw erreur('mediaKey', 'not_allowed', 'Un statut texte ne porte pas de média');
    const fond = entree.backgroundColor ?? COULEUR_PAR_DEFAUT;
    if (!MOTIF_COULEUR.test(fond)) throw erreur('backgroundColor', 'invalid', 'Couleur de fond attendue au format #RRGGBB');
    const police = entree.font ?? 'SANS';
    if (!POLICES.includes(police)) throw erreur('font', 'invalid', `Police inconnue (${POLICES.join(', ')})`);
    return { kind, text: texte, backgroundColor: fond, font: police, mediaKey: null, mediaMimeType: null, durationMs: null, caption: null };
  }
  if (kind !== 'IMAGE' && kind !== 'AUDIO') throw erreur('kind', 'invalid', 'Type de statut invalide (TEXT, IMAGE, AUDIO)');
  if (!entree.mediaKey) throw erreur('mediaKey', 'required', 'Média requis pour ce statut');
  if (!estCleDeLOrganisation(entree.mediaKey, organizationId) || entree.mediaKey.split('/')[1] !== 'media') {
    throw erreur('mediaKey', 'invalid_storage_key', 'Média refusé : clé de stockage de ton organisation attendue');
  }
  const mime = normaliserTypeMime(entree.mediaMimeType);
  const attendu = kind === 'IMAGE' ? 'image/' : 'audio/';
  if (!TYPES_MEDIA_STATUT[mime] || !mime.startsWith(attendu)) {
    throw erreur('mediaMimeType', 'unsupported', kind === 'IMAGE' ? 'Image attendue' : 'Note vocale attendue');
  }
  let durationMs = null;
  if (kind === 'AUDIO') {
    durationMs = Number(entree.durationMs);
    if (!Number.isInteger(durationMs) || durationMs <= 0 || durationMs > DUREE_MAX_NOTE_VOCALE_MS) {
      throw erreur('durationMs', 'out_of_range', `Note vocale de 1 ms à ${DUREE_MAX_NOTE_VOCALE_MS / 1000} s`);
    }
  }
  const legende = entree.caption ? String(entree.caption).trim() : null;
  if (legende && legende.length > LEGENDE_MAX) throw erreur('caption', 'too_long', `Légende limitée à ${LEGENDE_MAX} caractères`);
  return { kind, text: null, backgroundColor: null, font: null, mediaKey: entree.mediaKey, mediaMimeType: mime, durationMs, caption: legende || null };
};

/* ───────────────────────── Accès aux données ───────────────────────── */

/** Organisations partageant une conversation OUVERTE avec `organizationId`. */
export const organisationsContacts = async (organizationId, db = prisma) => {
  const fils = await db.conversation.findMany({
    where: { participantOrgIds: { has: organizationId }, status: 'OPEN' },
    select: { participantOrgIds: true },
    take: 2000,
  });
  const contacts = new Set();
  for (const fil of fils) for (const org of fil.participantOrgIds ?? []) if (org !== organizationId) contacts.add(org);
  return contacts;
};

const contexteLecteur = async (req) => ({
  userId: req.user.id,
  organizationId: req.tenant.organizationId,
  contacts: await organisationsContacts(req.tenant.organizationId),
  bloques: new Set(await toutesRelationsBloquees(req.user.id)),
  maintenant: horloge(),
});

/**
 * Noms affichés : nom du profil de COMMUNICATION, sinon nom de l'organisation
 * de l'auteur (lecture d'annuaire, cf. ARB-1 du rapport d'audit).
 */
export const identitesAffichees = async (paires) => {
  const userIds = [...new Set(paires.map((p) => p.userId))];
  const orgIds = [...new Set(paires.map((p) => p.organizationId).filter(Boolean))];
  const [profils, orgs] = await Promise.all([
    userIds.length ? prisma.commProfile.findMany({ where: { userId: { in: userIds } } }) : [],
    orgIds.length ? organisationsAnnuaire(orgIds).catch(() => []) : [],
  ]);
  const parUser = new Map(profils.map((p) => [p.userId, p]));
  const nomOrg = new Map(orgs.map((o) => [o.id, o.name]));
  const avatars = await signerMedias(profils.map((p) => p.avatarKey));
  const resultat = new Map();
  for (const { userId, organizationId } of paires) {
    const profil = parUser.get(userId);
    resultat.set(userId, {
      userId,
      organizationId: organizationId ?? null,
      displayName: profil?.displayName || nomOrg.get(organizationId) || 'Contact',
      organizationName: nomOrg.get(organizationId) ?? null,
      avatarUrl: profil?.avatarKey ? avatars.get(profil.avatarKey) ?? null : null,
      mood: profil?.mood ?? null,
      readReceipts: profil?.readReceipts ?? true,
    });
  }
  return resultat;
};

const vueStatut = (s, urls, { vu = false, nbVues = undefined } = {}) => ({
  id: s.id,
  userId: s.userId,
  organizationId: s.organizationId,
  kind: s.kind,
  text: s.text,
  backgroundColor: s.backgroundColor,
  font: s.font,
  mediaMimeType: s.mediaMimeType,
  mediaUrl: s.mediaKey ? urls.get(s.mediaKey) ?? null : null,
  durationMs: s.durationMs,
  caption: s.caption,
  privacy: s.privacy,
  ...(s.privacy === 'SELECTED' && nbVues !== undefined ? { audienceOrgIds: s.audienceOrgIds } : {}),
  createdAt: s.createdAt,
  expiresAt: s.expiresAt,
  viewed: vu,
  ...(nbVues !== undefined ? { viewCount: nbVues } : {}),
});

/* ───────────────────────── Purge ───────────────────────── */

/**
 * Supprime les statuts expirés et leurs médias. Idempotente.
 *  - stockage configuré et suppression du média en échec : le statut est
 *    GARDÉ (déjà invisible) pour réessayer au passage suivant ;
 *  - stockage absent (développement) : statut supprimé, `mediaSkipped` compté.
 */
export const purgerStatutsExpires = async ({ maintenant = horloge(), limite = LOT_PURGE } = {}) => {
  const expires = await prisma.commStatus.findMany({
    where: { expiresAt: { lte: maintenant } },
    select: { id: true, mediaKey: true },
    orderBy: { expiresAt: 'asc' },
    take: limite,
  });
  if (!expires.length) return { deleted: 0, mediaRemoved: 0, mediaSkipped: 0, mediaFailed: 0 };

  const cles = expires.map((s) => s.mediaKey).filter(Boolean);
  let aSupprimer = expires.map((s) => s.id);
  let mediaRemoved = 0;
  let mediaSkipped = 0;
  let mediaFailed = 0;
  if (cles.length) {
    try {
      const bilan = await suppresseurMedias(cles);
      if (bilan?.unavailable) mediaSkipped = cles.length;
      else mediaRemoved = bilan?.removed ?? cles.length;
    } catch (erreur) {
      mediaFailed = cles.length;
      aSupprimer = expires.filter((s) => !s.mediaKey).map((s) => s.id);
      logger.warn('[status] suppression des médias expirés en échec (réessai au prochain passage) :', erreur?.message ?? erreur);
    }
  }
  const { count } = aSupprimer.length
    ? await prisma.commStatus.deleteMany({ where: { id: { in: aSupprimer }, expiresAt: { lte: maintenant } } })
    : { count: 0 };
  return { deleted: count, mediaRemoved, mediaSkipped, mediaFailed };
};

const purgerALaVolee = async () => {
  try {
    await purgerStatutsExpires({ limite: 50 });
  } catch (erreur) {
    logger.warn('[status] purge à la volée impossible :', erreur?.message ?? erreur);
  }
};

/* ───────────────────────── Cas d'usage ───────────────────────── */

/** URL de dépôt signée pour l'image ou la note vocale d'un statut. */
export const preparerTeleversementMedia = async ({ mimeType, sizeBytes }, req) => {
  const type = normaliserTypeMime(mimeType);
  const extension = TYPES_MEDIA_STATUT[type];
  if (!extension) throw ApiError.badRequest('Image ou note vocale attendue', [{ field: 'mimeType', code: 'unsupported' }]);
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > TAILLE_MAX_MEDIA_STATUT) {
    throw ApiError.badRequest(`Média vide ou trop volumineux (maximum ${TAILLE_MAX_MEDIA_STATUT / (1024 * 1024)} Mo)`, [
      { field: 'sizeBytes', code: 'out_of_range' },
    ]);
  }
  if (!supabaseAdmin) {
    throw new ApiError(503, 'Stockage des médias indisponible (SUPABASE_SERVICE_ROLE_KEY absente)', { code: 'MEDIA_STORAGE_UNAVAILABLE' });
  }
  const cle = nouvelleCleStockage(req.tenant.organizationId, 'media', extension);
  const { data, error } = await supabaseAdmin.storage.from(env.SUPABASE_BUCKET_MEDIA).createSignedUploadUrl(cle);
  if (error || !data?.signedUrl) {
    logger.warn('[status] URL de dépôt impossible :', error?.message ?? 'réponse vide');
    throw new ApiError(502, 'Le stockage n’a pas fourni d’URL de dépôt', { code: 'MEDIA_UPLOAD_URL_FAILED' });
  }
  return { media: { storageKey: cle, mimeType: type, sizeBytes }, uploadUrl: data.signedUrl };
};

/**
 * Publie un statut. `localTempId` (file hors ligne Mobile) rend l'appel
 * idempotent : un renvoi renvoie le statut déjà créé (`replayed: true`).
 */
export const publierStatut = async (entree, req) => {
  const userId = req.user.id;
  const organizationId = req.tenant.organizationId;
  const localTempId = entree.localTempId ?? null;
  if (localTempId !== null && !isClientId(localTempId)) {
    throw ApiError.badRequest('Identifiant local invalide', [{ field: 'localTempId', code: 'invalid' }]);
  }
  const rejouer = async () => {
    if (!localTempId) return null;
    const existant = await prisma.commStatus.findUnique({ where: { userId_localTempId: { userId, localTempId } } });
    if (!existant) return null;
    const urls = await signerMedias([existant.mediaKey]);
    return { status: vueStatut(existant, urls, { nbVues: 0 }), replayed: true };
  };
  const deja = await rejouer();
  if (deja) return deja;

  const contenu = validerContenu(entree, organizationId);

  // Confidentialité : celle demandée, sinon celle du profil de communication.
  const profil = await prisma.commProfile.findUnique({ where: { userId } });
  const privacy = entree.privacy ?? profil?.statusPrivacy ?? 'ALL_CONTACTS';
  let audienceOrgIds = [];
  if (privacy === 'SELECTED') {
    const demandes = entree.audienceOrgIds ?? profil?.statusAudienceOrgIds ?? [];
    const contacts = await organisationsContacts(organizationId);
    audienceOrgIds = [...new Set(demandes)].filter((id) => contacts.has(id) || id === organizationId);
    if (!audienceOrgIds.length) {
      throw ApiError.badRequest('Choisis au moins un contact parmi tes conversations', [{ field: 'audienceOrgIds', code: 'empty' }]);
    }
  }

  const createdAt = horloge();
  const expiresAt = expirationDe(createdAt);
  const id = crypto.randomUUID();
  let enveloppes = [];
  let statut;
  try {
    statut = await prisma.$transaction(async (tx) => {
      const cree = await tx.commStatus.create({
        data: { id, userId, organizationId, ...contenu, privacy, audienceOrgIds, localTempId, createdAt, expiresAt },
      });
      enveloppes = [await publierEvenement({
        type: 'comm.status.published.v1',
        resourceId: id,
        organizationId,
        actorId: userId,
        payload: {
          statusId: id,
          authorOrganizationId: organizationId,
          kind: contenu.kind,
          privacy,
          selectedAudienceCount: audienceOrgIds.length,
          expiresAt: expiresAt.toISOString(),
          viaOfflineSync: Boolean(localTempId),
        },
      }, { db: tx, req })];
      return cree;
    });
  } catch (erreur) {
    // Course entre deux renvois du même `localTempId` : le premier a gagné.
    if (erreur?.code === 'P2002') {
      const rejoue = await rejouer();
      if (rejoue) return rejoue;
    }
    throw erreur;
  }
  await confirmerEvenements(enveloppes);

  const destinataires = privacy === 'SELECTED' ? audienceOrgIds : [organizationId, ...(await organisationsContacts(organizationId))];
  emitToOrganizations([...new Set(destinataires)], 'status:published', { statusId: id, userId, organizationId });

  const urls = await signerMedias([statut.mediaKey]);
  return { status: vueStatut(statut, urls, { nbVues: 0 }), replayed: false };
};

/**
 * Liste groupée pour l'écran Statuts :
 *  - `mine`   : mes statuts actifs (avec nombre de vues) ;
 *  - `recent` : auteurs ayant au moins un statut NON vu ;
 *  - `viewed` : auteurs dont tous les statuts sont vus.
 */
export const listerStatuts = async (req) => {
  await purgerALaVolee();
  const lecteur = await contexteLecteur(req);
  const { maintenant } = lecteur;

  const [miens, candidats] = await Promise.all([
    prisma.commStatus.findMany({
      where: { userId: lecteur.userId, expiresAt: { gt: maintenant } },
      orderBy: { createdAt: 'asc' },
      include: { _count: { select: { views: true } } },
    }),
    prisma.commStatus.findMany({
      where: {
        expiresAt: { gt: maintenant },
        userId: { not: lecteur.userId },
        OR: [
          { privacy: 'ALL_CONTACTS', organizationId: { in: [lecteur.organizationId, ...lecteur.contacts] } },
          { privacy: 'SELECTED', audienceOrgIds: { has: lecteur.organizationId } },
        ],
      },
      orderBy: { createdAt: 'asc' },
      take: 500,
    }),
  ]);
  const visibles = candidats.filter((s) => peutVoir(s, lecteur));
  const vus = new Set(
    visibles.length
      ? (await prisma.commStatusView.findMany({
        where: { viewerId: lecteur.userId, statusId: { in: visibles.map((s) => s.id) } },
        select: { statusId: true },
      })).map((v) => v.statusId)
      : [],
  );
  const urls = await signerMedias([...miens, ...visibles].map((s) => s.mediaKey));
  const identites = await identitesAffichees([
    { userId: lecteur.userId, organizationId: lecteur.organizationId },
    ...visibles.map((s) => ({ userId: s.userId, organizationId: s.organizationId })),
  ]);

  const groupes = new Map();
  for (const s of visibles) {
    if (!groupes.has(s.userId)) groupes.set(s.userId, []);
    groupes.get(s.userId).push(vueStatut(s, urls, { vu: vus.has(s.id) }));
  }
  const auteurs = [...groupes.entries()].map(([userId, statuts]) => {
    const { readReceipts: _r, ...auteur } = identites.get(userId);
    return {
      author: auteur,
      statuses: statuts,
      lastAt: statuts[statuts.length - 1].createdAt,
      unseenCount: statuts.filter((s) => !s.viewed).length,
    };
  }).sort((a, b) => new Date(b.lastAt) - new Date(a.lastAt));

  const { readReceipts: _r, ...moi } = identites.get(lecteur.userId);
  return {
    mine: {
      author: moi,
      statuses: miens.map((s) => vueStatut(s, urls, { nbVues: s._count?.views ?? 0 })),
    },
    recent: auteurs.filter((a) => a.unseenCount > 0),
    viewed: auteurs.filter((a) => a.unseenCount === 0),
    serverTime: maintenant.toISOString(),
  };
};

const statutVisibleOu404 = async (id, req) => {
  const statut = await prisma.commStatus.findUnique({ where: { id } });
  if (!statut) throw ApiError.notFound('Statut introuvable');
  const lecteur = statut.userId === req.user.id
    ? { userId: req.user.id, organizationId: req.tenant.organizationId, maintenant: horloge() }
    : await contexteLecteur(req);
  if (!peutVoir(statut, lecteur)) throw ApiError.notFound('Statut introuvable');
  return statut;
};

/** Enregistre la vue (idempotent). Ses propres statuts ne comptent pas. */
export const marquerVu = async (id, req) => {
  const statut = await statutVisibleOu404(id, req);
  if (statut.userId === req.user.id) return { statusId: id, own: true, viewed: false };
  let vue;
  try {
    vue = await prisma.commStatusView.create({
      data: { statusId: id, viewerId: req.user.id, viewerOrgId: req.tenant.organizationId, viewedAt: horloge() },
    });
  } catch (erreur) {
    if (erreur?.code !== 'P2002') throw erreur;
    vue = await prisma.commStatusView.findUnique({ where: { statusId_viewerId: { statusId: id, viewerId: req.user.id } } });
    return { statusId: id, viewed: true, viewedAt: vue?.viewedAt ?? null, replayed: true };
  }
  emitToUser(statut.userId, 'status:viewed', { statusId: id });
  return { statusId: id, viewed: true, viewedAt: vue.viewedAt, replayed: false };
};

/** Spectateurs d'un de MES statuts (404 pour tout autre). */
export const listerSpectateurs = async (id, req) => {
  const statut = await prisma.commStatus.findUnique({ where: { id } });
  if (!statut || statut.userId !== req.user.id || estExpire(statut)) throw ApiError.notFound('Statut introuvable');
  const vues = await prisma.commStatusView.findMany({ where: { statusId: id }, orderBy: { viewedAt: 'desc' } });
  const identites = await identitesAffichees(vues.map((v) => ({ userId: v.viewerId, organizationId: v.viewerOrgId })));
  const items = vues
    .filter((v) => identites.get(v.viewerId)?.readReceipts !== false)
    .map((v) => {
      const { readReceipts: _r, ...qui } = identites.get(v.viewerId);
      return { viewer: qui, viewedAt: v.viewedAt };
    });
  return { statusId: id, viewCount: vues.length, items };
};

/** Suppression par l'auteur : statut, vues et média. */
export const supprimerStatut = async (id, req) => {
  const statut = await prisma.commStatus.findUnique({ where: { id } });
  if (!statut || statut.userId !== req.user.id) throw ApiError.notFound('Statut introuvable');
  if (statut.mediaKey) {
    try {
      await suppresseurMedias([statut.mediaKey]);
    } catch (erreur) {
      throw new ApiError(502, 'Suppression du média impossible, réessaie plus tard', { code: 'MEDIA_DELETE_FAILED', details: erreur?.message });
    }
  }
  await prisma.commStatus.deleteMany({ where: { id, userId: req.user.id } });
  return { statusId: id, deleted: true };
};
