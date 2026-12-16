/**
 * Exigences CDC couvertes : MSG-01, MSG-02, MSG-03, MSG-04.
 *
 * Chaque identifiant renvoie à la règle appliquée dans ce fichier ; la preuve
 * exécutable correspondante est référencée dans `tests/` (voir docs/TRACEABILITY.md).
 */
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma.js';
import { supabaseAdmin } from '../../config/supabase.js';
import { env } from '../../config/env.js';
import { ApiError } from '../../shared/errors/ApiError.js';
import {
  portSynchro, estUuid, locataireDeSynchro, empreinteMessage, appareilDeLaRequete, raisonDeRefus,
} from '../../ports/offlineSyncPort.js';
import { isClientId, resolveId } from '../../shared/ids.js';
import { estCleDeLOrganisation, estCleStockageConforme, nouvelleCleStockage, prefixeStockage } from '../../shared/storageKeys.js';
import { logger } from '../../shared/http/logger.js';
import { audit } from '../../shared/audit.js';
import { notifyMany } from '../../shared/events.js';
import { ensureBusinessConversationDetaille, cleVerrouSujet, SUBJECT_TYPES } from '../../shared/conversations.js';
import { borneAttenteVerrou } from '../../shared/verrous.js';
import { confirmerEvenements, publierEvenement } from '../../ports/eventPublisherPort.js';
import { accusesMasques } from '../commProfile/accusesLecture.js';
import { normaliserTypeMime, TYPES_PIECES_JOINTES } from '../../shared/media/typesMime.js';
import { assurerEspacePersonnel, membresActifs, organisations as organisationsAnnuaire, organisationsListables, personnesJoignables } from '../../ports/directoryPort.js';
import { espaceDansConversation, espacesDe, idEspacePersonnel, sujetDirectPersonnes, TYPE_ESPACE_PERSONNEL } from '../../shared/espacesPersonnels.js';
import { annoncerIdentitesDev } from '../../ports/identityPort.js';
import {
  emitToConversation,
  emitToConversationExcept,
  emitToOrganizations,
  retirerOrganisationDuFil,
} from '../../realtime/bus.js';
import {
  bloqueursDe,
  filtreMessagesVisibles,
  relationBloquee,
  toutesRelationsBloquees,
  utilisateursBloquesPar,
} from '../../shared/userBlocks.js';

/**
 * P-02 / AC-13 (P02-I-5) — accusés masqués dans les deux sens : `readBy` ne
 * révèle pas, à un lecteur, la lecture d'une personne avec qui il est en
 * relation bloquée (PR). Simple masquage de la réponse : rien n'est modifié en base.
 */
const masquerAccuses = (messages, relations) => {
  if (!relations || relations.size === 0) return messages;
  return messages.map((m) => ({ ...m, readBy: (m.readBy ?? []).filter((id) => !relations.has(id)) }));
};

/**
 * MSG-01 → MSG-04 — Messagerie interne (conversations DIRECTES et GROUPES).
 *
 * Règles :
 *  - sujet `DIRECT` ou `GROUP` uniquement (`shared/conversations.js`) ;
 *  - les participants sont des organisations actives du périmètre autorisé ;
 *  - un message n'est jamais supprimé (signalement conservé pour modération) ;
 *  - pagination par curseur (`before`) adaptée au défilement d'un fil ;
 *  - les accusés de lecture sont stockés par utilisateur (`readBy`).
 */


/**
 * Annuaire de la messagerie (audit M-08).
 *
 * Source : l'annuaire de communication (projection propre, aucune lecture
 * des tables V1) :
 * - seules les organisations dont le profil public est ACTIVÉ
 *   (`publicProfile`, transmis par V1 ou déclaré en développement) sont
 *   listées aux comptes ordinaires, dans le pays de l'organisation active ;
 *   les administrateurs de la plateforme (modération) voient toutes les
 *   organisations actives ;
 * - le nom affiché est celui de l'organisation, jamais celui d'une personne.
 */
export const listContacts = async (req) => {
  const myOrgId = req.tenant.organizationId;
  const myCountry = req.tenant.organization?.countryCode ?? "";
  const isPlatformAdmin = (req.tenant.effectiveRoles ?? []).some((r) => ["SUPER_ADMIN", "ADMIN", "MODERATOR"].includes(r));

  // Annuaire de communication (projection propre) — plus aucune lecture de `organizations`.
  const rows = await organisationsListables({ exclure: myOrgId, pays: myCountry, toutes: isPlatformAdmin, take: 100 });

  return rows
    .map((r) => ({
      id: r.id,
      name: r.name,
      agency: r.name,
      role: r.type,
      type: r.type,
      countryCode: r.countryCode,
      avatarUrl: null,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
};

/**
 * Personnes joignables pour une nouvelle conversation (MSG-01 LEVÉE,
 * décision métier du 2026-12-09) : TOUS les comptes ACTIFS de l'annuaire de
 * communication — indépendants (aucune organisation), membres de la même
 * organisation ou d'autres organisations, identités de développement
 * déclarées — sauf l'appelant et les personnes en relation bloquée avec lui
 * (dans les deux sens). `recherche` : prénom, nom ou identifiant.
 *
 * Choisir une personne ouvre une conversation DIRECTE entre personnes
 * (`POST /conversations` avec `targetUserId`), rattachée aux espaces
 * personnels des deux interlocuteurs. `organizationId` / `organizationName`
 * décrivent l'organisation affichée de la personne (`null` = indépendant).
 */
export const listContactUsers = async (req, { recherche = '' } = {}) => {
  const bloques = await toutesRelationsBloquees(req.user.id);
  const personnes = await personnesJoignables({ exclure: [req.user.id, ...bloques], recherche, take: 300 });
  return personnes
    .map((p) => {
      const org = p.organisations[0] ?? null;
      const nom = `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim() || org?.name || 'Utilisateur';
      return {
        id: p.userId,
        userId: p.userId,
        displayName: nom,
        avatarUrl: p.avatarUrl ?? null,
        roles: [...new Set(p.organisations.flatMap((o) => o.roles ?? []))],
        personalSpaceId: idEspacePersonnel(p.userId),
        independent: !org,
        organizationId: org?.id ?? null,
        organizationName: org?.name ?? null,
        organizationType: org?.type ?? null,
        countryCode: org?.countryCode ?? '',
      };
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'fr', { sensitivity: 'base' }));
};

const sansAccents = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/**
 * `GET /contacts` : organisations publiques (`items`) + personnes (`users`).
 * En local_dev, les identités de développement déclarées sont projetées
 * d'abord. `q` filtre les deux listes (nom, prénom ou identifiant).
 */
export const annuaireContacts = async (req, { q = '' } = {}) => {
  await annoncerIdentitesDev().catch((erreur) => logger.warn('[annuaire] identités de développement non projetées :', erreur?.message ?? erreur));
  const recherche = String(q ?? '').trim();
  const organisations = await listContacts(req);
  const items = recherche
    ? organisations.filter((o) => sansAccents(o.name).includes(sansAccents(recherche)) || o.id === recherche)
    : organisations;
  return { items, users: await listContactUsers(req, { recherche }) };
};

const validateAllowedOrgs = async (orgIds, req) => {
  const myCountry = req?.tenant?.organization?.countryCode;
  const isPlatformAdmin = (req?.tenant?.effectiveRoles ?? []).some((r) => ["SUPER_ADMIN", "ADMIN", "MODERATOR"].includes(r));
  return organisationsAnnuaire(orgIds, { pays: !isPlatformAdmin && myCountry ? myCountry : null });
};

const loadSubject = async (subjectType, subjectId, organizationId, participantOrgIds = [], req = null) => {
  if (subjectType === "DIRECT" || subjectType === "GROUP") {
    const others = await validateAllowedOrgs(participantOrgIds, req);
    if (others.length === 0) throw ApiError.forbidden("Destinataire introuvable ou hors de votre périmètre géographique autorisé");
    return { subject: { id: subjectId }, parties: [...new Set([organizationId, ...others.map((o) => o.id)])] };
  }
  // Seuls DIRECT et GROUP existent ici : tout autre sujet relevait d'un module V1 retiré.
  throw ApiError.badRequest(`Sujet de conversation invalide. Valeurs acceptées : ${SUBJECT_TYPES.join(', ')}`, [
    { field: 'subjectType', code: 'unsupported' },
  ]);
};
const estUrl = (valeur) => /^https?:\/\//i.test(valeur);

export { prefixeStockage };

/* ───────────────────── Pièces jointes : téléversement ───────────────────── */

/**
 * Types acceptés → extension de la clé (liste FERMÉE : image, note vocale,
 * PDF) et normalisation du type annoncé : `shared/media/typesMime.js`,
 * ré-exportés ici (compatibilité des importeurs existants).
 */
export { TYPES_PIECES_JOINTES, normaliserTypeMime };

/** Taille maximale d'une pièce jointe (octets). */
export const TAILLE_MAX_PIECE_JOINTE = 10 * 1024 * 1024;

/**
 * Prépare le dépôt d'une pièce jointe de message.
 *
 * La CLÉ est produite par le serveur (`<organisation>/<media|documents>/<AAAA-MM>/<uuid>.<ext>`),
 * dans l'organisation ACTIVE de l'expéditeur : `assertAttachments` n'accepte
 * ensuite que ce format et cette organisation (A3, D3). Le fichier est déposé
 * directement par le client sur l'URL signée (PUT), sans transiter par l'API.
 */
export const preparerTeleversementPiece = async ({ mimeType, sizeBytes, conversationId }, req) => {
  const type = normaliserTypeMime(mimeType);
  const extension = TYPES_PIECES_JOINTES[type];
  if (!extension) {
    throw ApiError.badRequest('Type de fichier non accepté pour une pièce jointe', [
      { field: 'mimeType', code: 'unsupported' },
    ]);
  }
  if (!Number.isInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > TAILLE_MAX_PIECE_JOINTE) {
    throw ApiError.badRequest(`Pièce jointe vide ou trop volumineuse (maximum ${TAILLE_MAX_PIECE_JOINTE / (1024 * 1024)} Mo)`, [
      { field: 'sizeBytes', code: 'out_of_range' },
    ]);
  }
  if (!supabaseAdmin) {
    // La cause (stockage non configuré) va au journal du serveur ; l'utilisateur
    // reçoit un message neutre, sans nom de variable ni de clé (PREPROD-FINISH-001).
    logger.error('[messagerie] stockage des pièces jointes non configuré (clé de service du stockage absente)');
    throw new ApiError(503, 'Envoi de fichiers momentanément indisponible, réessaie plus tard', {
      code: 'ATTACHMENT_STORAGE_UNAVAILABLE',
    });
  }

  /*
   * MSG-01 levée : la clé est rangée dans l'espace depuis lequel le message
   * partira (organisation active, ou espace personnel dans une conversation
   * entre personnes). `conversationId` facultatif : sans lui, l'organisation
   * active (comportement historique).
   */
  let espace = req.tenant.organizationId;
  if (conversationId) {
    const conversation = await prisma.conversation.findUnique({ where: { id: conversationId }, select: { participantOrgIds: true } });
    espace = espaceDansConversation(conversation?.participantOrgIds, req);
    if (!espace) throw ApiError.notFound('Conversation introuvable');
  }

  const categorie = type === 'application/pdf' ? 'documents' : 'media';
  const cle = nouvelleCleStockage(espace, categorie, extension);
  const { data, error } = await supabaseAdmin.storage.from(bucketDeCle(cle)).createSignedUploadUrl(cle);
  if (error || !data?.signedUrl) {
    logger.warn('[messaging] URL de dépôt impossible :', error?.message ?? 'réponse vide');
    throw new ApiError(502, 'Le stockage n’a pas fourni d’URL de dépôt', { code: 'ATTACHMENT_UPLOAD_URL_FAILED' });
  }
  return {
    media: { id: cle, storageKey: cle, mimeType: type, sizeBytes },
    uploadUrl: data.signedUrl,
  };
};

/**
 * Validation des pièces jointes d'un NOUVEAU message (A3).
 *
 *  - seules les clés de stockage produites par le serveur sont acceptées
 *    (`shared/storageKeys.js`) : `..`, segments vides, formes libres refusés ;
 *  - URL externes refusées (hameçonnage, fuite d'adresse IP au préchargement,
 *    contenu non contrôlé) : aucun client V1 n'en produit ;
 *  - la clé doit appartenir à l'organisation de l'EXPÉDITEUR (D3) : la lecture
 *    du fil signe ces clés pour les destinataires.
 * Les pièces jointes déjà enregistrées ne sont pas modifiées (voir signature).
 */
export const assertAttachments = (attachments = [], senderOrgId = null) => {
  if (!Array.isArray(attachments)) {
    throw ApiError.badRequest('Pièces jointes invalides (liste attendue)', [{ field: 'attachments', code: 'invalid' }]);
  }
  for (const attachment of attachments) {
    if (typeof attachment === 'string' && estUrl(attachment)) {
      throw ApiError.badRequest(
        'Pièce jointe refusée : les liens externes ne sont pas acceptés (dépose le fichier sur la plateforme)',
        [{ field: 'attachments', code: 'external_url_refused' }],
      );
    }
    if (!estCleStockageConforme(attachment)) {
      throw ApiError.badRequest(
        `Pièce jointe invalide : ${String(attachment).slice(0, 40)}… (clé de stockage de la plateforme attendue)`,
        [{ field: 'attachments', code: 'invalid_storage_key' }],
      );
    }
    if (senderOrgId && !estCleDeLOrganisation(attachment, senderOrgId)) {
      throw ApiError.badRequest(
        'Pièce jointe refusée : ce fichier n\'appartient pas à ton organisation',
        [{ field: 'attachments', code: 'foreign_storage_key' }],
      );
    }
  }
  return attachments;
};

/** Bucket d'une clé : `<org>/documents/…` → privé, `<org>/media/…` → médias. */
const bucketDeCle = (cle) =>
  cle.split('/')[1] === 'documents' ? env.SUPABASE_BUCKET_PRIVATE : env.SUPABASE_BUCKET_MEDIA;

/**
 * Ajoute `attachmentUrls` (aligné sur `attachments`) : URL signée fraîche pour
 * chaque clé CONFORME appartenant à une organisation PARTICIPANTE ; `null`
 * sinon. Compatibilité des données antérieures (A3) : `attachments` est
 * renvoyé tel quel, mais une ancienne URL externe ou une clé non conforme
 * (traversée, forme libre) n'est jamais signée ni relayée comme lien.
 * Ne fait jamais échouer la lecture du fil.
 */
export const signerPiecesJointes = async (messages, participantOrgIds = []) => {
  const parBucket = new Map();
  for (const message of messages) {
    for (const piece of message.attachments ?? []) {
      // A3-X : seule une clé de l'organisation EXPÉDITRICE (participante) est signée.
      // Une clé d'un autre participant, présente dans un ancien message, ne l'est jamais.
      if (!participantOrgIds.includes(message.senderOrgId) || !estCleDeLOrganisation(piece, message.senderOrgId)) continue;
      const bucket = bucketDeCle(piece);
      if (!parBucket.has(bucket)) parBucket.set(bucket, new Set());
      parBucket.get(bucket).add(piece);
    }
  }

  const signees = new Map();
  if (supabaseAdmin && parBucket.size > 0) {
    for (const [bucket, cles] of parBucket) {
      try {
        const { data, error } = await supabaseAdmin.storage
          .from(bucket)
          .createSignedUrls([...cles], env.SIGNED_URL_TTL_SECONDS);
        if (error) throw error;
        for (const entree of data ?? []) {
          if (entree?.signedUrl && entree.path) signees.set(entree.path, entree.signedUrl);
        }
      } catch (erreur) {
        logger.warn('[messaging] signature des pièces jointes impossible :', erreur?.message ?? erreur);
      }
    }
  }

  return messages.map((message) => ({
    ...message,
    attachmentUrls: (message.attachments ?? []).map((piece) =>
      participantOrgIds.includes(message.senderOrgId) && estCleDeLOrganisation(piece, message.senderOrgId)
        ? signees.get(piece) ?? null
        : null,
    ),
  }));
};

/**
 * MSG-01 levée — conversation DIRECTE entre deux PERSONNES actives, quelles
 * que soient leurs organisations (indépendant ↔ indépendant, indépendant ↔
 * membre, même organisation, organisations différentes). Participants : les
 * deux espaces personnels ; sujet : la paire triée des identifiants ;
 * initiateur et cible renseignés (blocage P02-BLK-03 applicable).
 */
const demarrerDirectPersonnes = async ({ targetUserId, firstMessage }, req) => {
  const moi = req.user.id;
  const cible = String(targetUserId);
  if (cible === moi) throw ApiError.badRequest('Tu ne peux pas ouvrir une conversation avec toi-même', [{ field: 'targetUserId', code: 'self' }]);
  // Neutre (D-1) : personne inconnue, inactive ou en relation bloquée → même réponse.
  const espaceCible = await assurerEspacePersonnel(cible);
  if (!espaceCible || (await relationBloquee(moi, cible))) throw ApiError.notFound('Destinataire introuvable');
  const monEspace = await assurerEspacePersonnel(moi);
  if (!monEspace) throw ApiError.forbidden('Compte inactif');

  const participants = [monEspace, espaceCible];
  const subjectId = sujetDirectPersonnes(moi, cible);
  const existing = await prisma.conversation.findFirst({
    where: { subjectType: 'DIRECT', subjectId, participantOrgIds: { hasEvery: participants }, status: 'OPEN' },
  });
  if (existing) return { conversation: existing, replayed: true };

  const { conversation, created } = await ensureBusinessConversationDetaille({
    subjectType: 'DIRECT',
    subjectId,
    participantOrgIds: participants,
    firstMessage: firstMessage ? String(firstMessage).trim() : null,
    actorUserId: moi,
    donnees: { initiatorUserId: moi, targetUserId: cible },
    surCreation: (cree, tx) => audit({
      actorId: moi,
      action: 'conversation.create',
      resource: 'conversations',
      resourceId: cree.id,
      req,
      newValue: { subjectType: 'DIRECT', subjectId, participants, targetUserId: cible },
      db: tx,
    }),
  });
  if (!created) return { conversation, replayed: true };

  emitToOrganizations([espaceCible], 'conversation:new', { conversationId: conversation.id, subjectType: 'DIRECT', subjectId });
  if (firstMessage) {
    emitToConversationExcept(conversation.id, 'message:new', {
      conversationId: conversation.id,
      preview: String(firstMessage).slice(0, 120),
    }, await bloqueursDe(moi));
  }
  return { conversation, replayed: false };
};

export const startConversation = async ({ subjectType, subjectId, participantOrgIds = [], targetUserId, firstMessage }, req) => {
  if (targetUserId) {
    if (subjectType !== 'DIRECT') throw ApiError.badRequest('targetUserId réservé aux conversations directes', [{ field: 'targetUserId', code: 'invalid' }]);
    return demarrerDirectPersonnes({ targetUserId, firstMessage }, req);
  }
  const { parties } = await loadSubject(subjectType, subjectId, req.tenant.organizationId, participantOrgIds, req);

  const participants = [...new Set([req.tenant.organizationId, ...participantOrgIds])];
  if (participants.length < 2) {
    throw ApiError.badRequest('Une conversation requiert au moins deux organisations participantes');
  }
  if (participants.some((p) => !parties.includes(p))) {
    throw ApiError.forbidden('Chaque participant doit être partie à l\'objet métier');
  }

  const existing = await prisma.conversation.findFirst({
    where: { subjectType, subjectId, participantOrgIds: { hasEvery: participants }, status: 'OPEN' },
  });
  if (existing) return { conversation: existing, replayed: true };

  // TX-2 : création sérialisée par sujet ; `created` faux si une requête
  // concurrente l'a créé entre-temps (alors : rejeu, ni audit ni émission).
  const { conversation, created } = await ensureBusinessConversationDetaille({
    subjectType,
    subjectId,
    participantOrgIds: participants,
    firstMessage: firstMessage ? String(firstMessage).trim() : null,
    actorUserId: req.user.id,
    // Audit M-01 : trace écrite dans la transaction de création.
    surCreation: (cree, tx) => audit({
      actorId: req.user.id,
      action: 'conversation.create',
      resource: 'conversations',
      resourceId: cree.id,
      req,
      newValue: { subjectType, subjectId, participants },
      db: tx,
    }),
  });
  if (!created) return { conversation, replayed: true };

  if (firstMessage) {
    // P02-BLK-05 — l'aperçu porte du contenu : PV par destinataire avant diffusion.
    emitToConversationExcept(conversation.id, 'message:new', {
      conversationId: conversation.id,
      preview: String(firstMessage).slice(0, 120),
    }, await bloqueursDe(req.user.id));
    emitToOrganizations(participants.filter((p) => p !== req.tenant.organizationId), 'conversation:new', {
      conversationId: conversation.id,
      subjectType,
      subjectId,
    });
  }

  return { conversation, replayed: false };
};


/**
 * TX-3 — identité d'un groupe, comparée de façon déterministe.
 *
 * Attributs qui déterminent l'identité (règle EXISTANTE, inchangée) :
 *  - le type `GROUP` et le statut `OPEN` ;
 *  - le nom, sans les espaces de début et de fin (`subjectId = GRP:<nom>`),
 *    sensible à la casse et aux espaces internes ;
 *  - l'organisation administratrice (`participantOrgIds[0]`) ;
 *  - l'ENSEMBLE des organisations membres, comparé comme un ensemble
 *    mathématique : ordre indifférent, identifiants normalisés (`trim`), et
 *    doublons TOLÉRÉS. Un tableau stocké `[A, B, B]` désigne les membres
 *    {A, B} : il est identique à une demande {A, B}. Une organisation ne peut
 *    pas être membre « deux fois » (aucun rôle ni droit n'est attaché à la
 *    répétition) ; `addGroupMember` déduplique déjà. Les données ne sont ni
 *    corrigées ni nettoyées. À ARBITRER si les doublons stockés devaient au
 *    contraire rendre le groupe invalide.
 * La description n'en fait pas partie. Les membres comparés sont ceux
 * AUTORISÉS par `validateAllowedOrgs` (les autres sont écartés en amont,
 * comportement préexistant). Toute autre règle (casse, espaces internes,
 * unicité en base) relève d'une décision métier non prise : aucune contrainte
 * d'unicité n'est ajoutée.
 */
const normaliserIdsOrg = (ids) => [...new Set(ids.map((id) => String(id ?? '').trim()).filter(Boolean))];
const memesMembres = (a, b) => {
  const x = normaliserIdsOrg(a).sort();
  const y = normaliserIdsOrg(b).sort();
  return x.length === y.length && x.every((id, i) => id === y[i]);
};
/** Clé du verrou : l'administrateur en fait partie (deux locataires ne s'attendent plus). */
export const cleVerrouGroupe = (adminOrgId, nom) => cleVerrouSujet('GROUP', `${String(adminOrgId).trim()}:${nom}`);

export const createGroup = async ({ name, description, participantOrgIds = [] }, req) => {
  const admin = String(req.tenant.organizationId).trim();
  /*
   * D2 — création PARTIELLE autorisée : les participants non retenus sont
   * renvoyés au client (`rejectedParticipantOrgIds`, identifiants qu'IL a
   * envoyés, normalisés et dédupliqués), SANS motif : la réponse ne permet pas
   * de savoir si une organisation existe, est supprimée, ni son pays.
   * L'administrateur lui-même n'est jamais compté comme participant demandé.
   * Aucun participant retenu → aucun groupe (un groupe réduit au créateur est
   * inutilisable) : refus, comme avant.
   */
  const demandes = normaliserIdsOrg(participantOrgIds).filter((id) => id !== admin);
  const allowed = demandes.length ? await validateAllowedOrgs(demandes, req) : [];
  const retenus = new Set(allowed.map((o) => o.id));
  const rejectedParticipantOrgIds = demandes.filter((id) => !retenus.has(id));
  if (allowed.length === 0) throw ApiError.forbidden("Aucun membre autorisé sélectionné");
  // L'administrateur reste en tête (`participantOrgIds[0]` = administrateur).
  const participants = normaliserIdsOrg([admin, ...allowed.map((o) => o.id)]);
  const intro = description?.trim() ? `Groupe « ${name.trim()} » créé — ${description.trim()}` : `Groupe « ${name.trim()} » créé`;
  const subjectId = `GRP:${name.trim()}`;

  /*
   * Rejeu (double envoi) : on ne renvoie un groupe existant que s'il est
   * IDENTIQUE — même nom, même administrateur (premier participant), mêmes
   * membres. `ensureBusinessConversation` cherche un sur-ensemble
   * (`hasEvery`) : créer « Famille » avec A et B renvoyait le « Famille »
   * d'un autre administrateur contenant aussi C, et les messages partaient à
   * un membre que le créateur n'avait pas choisi.
   */
  // TX-2 (étude createGroup) : recherche du groupe identique et création dans
  // UNE transaction, sérialisée par un verrou. Sans cela, deux envois
  // simultanés créaient deux groupes identiques.
  // TX-3 : la clé du verrou inclut l'organisation administratrice
  // (`conversation:GROUP:<admin>:GRP:<nom>`). Deux groupes identiques ont
  // forcément le même administrateur : l'exclusion est conservée, et deux
  // locataires distincts ne se sérialisent plus entre eux.
  const { conversation, created } = await prisma.$transaction(async (tx) => {
    // Attente bornée (shared/verrous.js) : au-delà, 503 DB_LOCK_TIMEOUT réessayable, la connexion est rendue.
    await borneAttenteVerrou(tx);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${cleVerrouGroupe(admin, subjectId)}, 0))`;
    const candidats = await tx.conversation.findMany({
      where: { subjectType: "GROUP", subjectId, status: "OPEN", participantOrgIds: { hasEvery: participants } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    // Comparaison d'ENSEMBLES normalisés et triés (et plus seulement du nombre
    // de membres) : un membre en plus ou en moins → groupe différent ; un
    // doublon stocké ou un identifiant non normalisé ne change pas l'ensemble
    // (doublons tolérés, voir la règle ci-dessus). Premier créé = déterministe.
    const identique = candidats.find(
      (c) => String(c.participantOrgIds[0] ?? '').trim() === admin && memesMembres(c.participantOrgIds, participants),
    );
    if (identique) return { conversation: identique, created: false };

    const cree = await tx.conversation.create({
      data: { id: resolveId(), subjectType: "GROUP", subjectId, participantOrgIds: participants, status: "OPEN" },
    });
    await tx.message.create({
      data: {
        id: resolveId(),
        conversationId: cree.id,
        senderId: req.user.id,
        senderOrgId: req.tenant.organizationId,
        body: intro,
        attachments: [],
        readBy: [req.user.id],
      },
    });
    await audit({
      actorId: req.user.id,
      action: "conversation.create",
      resource: "conversations",
      resourceId: cree.id,
      req,
      newValue: { subjectType: "GROUP", subjectId, participants },
      db: tx,
    });
    return { conversation: cree, created: true };
  });
  /*
   * D3 — création et réutilisation distinguées : `reused` (la route répond
   * 200 si réutilisé, 201 si créé). D2 — `partial` et la liste des non-retenus.
   * `participantOrgIds` est celui ENREGISTRÉ (réponse fidèle à la base).
   */
  const resultat = { ...conversation, reused: !created, partial: rejectedParticipantOrgIds.length > 0, rejectedParticipantOrgIds };
  if (!created) return resultat;

  emitToOrganizations(participants.filter((id) => id !== req.tenant.organizationId), "conversation:new", { conversationId: conversation.id, subjectType: "GROUP", title: name.trim() });
  return resultat;
};

/**
 * TX-3 §7.4 — modification des membres SÉRIALISÉE avec la création : même
 * verrou d'identité que `createGroup` (administrateur + nom), attente bornée,
 * puis relecture du groupe DANS la transaction. Avant : lecture puis écriture
 * du tableau entier hors transaction — 6 ajouts simultanés confirmés (200)
 * n'en gardaient que 2 (perte de mise à jour), et une création identique
 * pouvait réutiliser un groupe en cours de modification.
 * `transformer(membres)` renvoie la nouvelle liste, ou `null` si rien ne change.
 */
const modifierMembresGroupe = async (conversationId, req, controler, transformer, auditer) => {
  const conv = await prisma.conversation.findUnique({ where: { id: conversationId } });
  if (!conv || conv.subjectType !== "GROUP" || !conv.participantOrgIds.includes(req.tenant.organizationId)) throw ApiError.notFound("Groupe introuvable");
  return prisma.$transaction(async (tx) => {
    await borneAttenteVerrou(tx);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${cleVerrouGroupe(conv.participantOrgIds[0], conv.subjectId)}, 0))`;
    const actuel = await tx.conversation.findUnique({ where: { id: conversationId } });
    if (!actuel || actuel.subjectType !== "GROUP" || !actuel.participantOrgIds.includes(req.tenant.organizationId)) throw ApiError.notFound("Groupe introuvable");
    controler(actuel);
    const membres = transformer(actuel.participantOrgIds);
    if (!membres) return { conversation: actuel, modifie: false };
    const conversation = await tx.conversation.update({ where: { id: conversationId }, data: { participantOrgIds: membres } });
    // Audit M-01 : la trace partage la transaction de la modification.
    await auditer(tx);
    return { conversation, modifie: true };
  });
};

const estAdministrateurGroupe = (conv, req) =>
  conv.participantOrgIds[0] === req.tenant.organizationId || (req.tenant.effectiveRoles ?? []).some((r) => ["SUPER_ADMIN", "ADMIN", "MODERATOR"].includes(r));

export const addGroupMember = async (conversationId, orgId, req) => {
  // Ordre des contrôles inchangé : groupe (404) et administrateur (403) AVANT
  // l'organisation ajoutée, pour qu'un non-membre ne puisse rien sonder.
  const prealable = await prisma.conversation.findUnique({ where: { id: conversationId } });
  if (!prealable || prealable.subjectType !== "GROUP" || !prealable.participantOrgIds.includes(req.tenant.organizationId)) throw ApiError.notFound("Groupe introuvable");
  if (!estAdministrateurGroupe(prealable, req)) throw ApiError.forbidden("Seul l'administrateur du groupe peut ajouter des membres");
  const allowed = await validateAllowedOrgs([orgId], req);
  if (allowed.length === 0) throw ApiError.forbidden("Organisation non autorisée");
  const { conversation, modifie } = await modifierMembresGroupe(
    conversationId,
    req,
    (conv) => { if (!estAdministrateurGroupe(conv, req)) throw ApiError.forbidden("Seul l'administrateur du groupe peut ajouter des membres"); },
    (membres) => (membres.includes(orgId) ? null : [...new Set([...membres, orgId])]),
    (tx) => audit({
      actorId: req.user.id,
      action: 'conversation.member.add',
      resource: 'conversations',
      resourceId: conversationId,
      req,
      newValue: { addedOrganizationId: orgId },
      db: tx,
    }),
  );
  // Membre déjà présent : aucun effet, aucun message système répété.
  if (!modifie) return conversation;
  await postMessage(conversationId, { body: `+ ${allowed[0].name} a rejoint le groupe`, attachments: [] }, req);
  // Le nouveau membre n'est dans aucune room de ce fil : on le prévient pour
  // qu'il la rejoigne (`conversation:join`, qui revérifie l'appartenance).
  emitToOrganizations([orgId], 'conversation:new', { conversationId, subjectType: 'GROUP', title: conversation.subjectId?.startsWith('GRP:') ? conversation.subjectId.slice(4) : null });
  return conversation;
};

export const removeGroupMember = async (conversationId, orgId, req) => {
  const { conversation: updated, modifie } = await modifierMembresGroupe(
    conversationId,
    req,
    (conv) => {
      if (!estAdministrateurGroupe(conv, req) && orgId !== req.tenant.organizationId) throw ApiError.forbidden("Seul l'administrateur du groupe peut retirer un membre");
      if (orgId === conv.participantOrgIds[0]) throw ApiError.badRequest("L'administrateur principal ne peut pas être retiré");
    },
    (membres) => (membres.includes(orgId) ? membres.filter((id) => id !== orgId) : null),
    (tx) => audit({
      actorId: req.user.id,
      action: 'conversation.member.remove',
      resource: 'conversations',
      resourceId: conversationId,
      req,
      newValue: { removedOrganizationId: orgId },
      db: tx,
    }),
  );
  // Organisation déjà absente : aucun effet, aucune trace répétée.
  if (!modifie) return updated;
  const restants = updated.participantOrgIds;
  /*
   * Le retrait doit aussi valoir en temps réel : sans cela, les sockets de
   * l'organisation retirée restaient dans la room et continuaient de recevoir
   * le contenu des nouveaux messages jusqu'à leur déconnexion.
   */
  await retirerOrganisationDuFil(conversationId, orgId, restants);
  return updated;
};

/**
 * Colonnes de `conversations` lues par la liste et le fil : celles du socle,
 * présentes dans toute base de production. Les colonnes P-02
 * (`initiator_user_id`, `target_user_id`, migration 20261204120400) ne sont
 * pas lues ici : une base où cette migration manque répondait 500 (P2022,
 * colonne inexistante) sur ces deux lectures. Elles restent utilisées à la
 * création d'une conversation directe.
 */
export const COLONNES_CONVERSATION = {
  id: true,
  subjectType: true,
  subjectId: true,
  participantOrgIds: true,
  status: true,
  createdAt: true,
  updatedAt: true,
};

/** Message tolérant aux anciennes données (tableaux NULL en base). */
const messageTolerant = (m) => (m ? { ...m, readBy: m.readBy ?? [], attachments: m.attachments ?? [] } : m);

export const listConversations = async (query, req) => {
  const { page, limit } = query;
  // MSG-01 levée : organisation active + espace personnel de l'appelant.
  const espaces = espacesDe(req);
  const where = { participantOrgIds: { hasSome: espaces } };
  // P02-BLK-04 — PV (i) : dernier message et non-lus calculés sur les seuls messages visibles.
  const visibles = filtreMessagesVisibles(await utilisateursBloquesPar(req.user.id));

  const [items, total] = await Promise.all([
    prisma.conversation.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { updatedAt: 'desc' },
      select: { ...COLONNES_CONVERSATION, messages: { where: visibles, orderBy: { createdAt: 'desc' }, take: 1 } },
    }),
    prisma.conversation.count({ where }),
  ]);

  // Comptage réel des non-lus par conversation (une seule requête groupée)
  const unreadGroups = await prisma.message.groupBy({
    by: ['conversationId'],
    where: {
      conversationId: { in: items.map((c) => c.id) },
      senderOrgId: { notIn: espaces },
      NOT: { readBy: { has: req.user.id } },
      ...visibles,
    },
    _count: { _all: true },
  });
  const unreadByConversation = new Map(unreadGroups.map((g) => [g.conversationId, g._count._all]));

  const allOrgIds = [...new Set(items.flatMap((c) => c.participantOrgIds ?? []).filter(Boolean))];
  const orgRows = (await organisationsAnnuaire(allOrgIds)).map((o) => ({ ...o, avatarUrl: null }));
  const orgMap = new Map(orgRows.map((o) => [o.id, o]));
  const relations = new Set(await toutesRelationsBloquees(req.user.id));
  return {
    items: items.map((brute) => {
      // Anciennes données : participants ou messages NULL en base → listes vides.
      const conversation = {
        ...brute,
        participantOrgIds: brute.participantOrgIds ?? [],
        messages: (brute.messages ?? []).map(messageTolerant),
      };
      const unread = unreadByConversation.get(conversation.id) ?? 0;
      const otherIds = conversation.participantOrgIds.filter((id) => !espaces.includes(id));
      const participants = conversation.participantOrgIds.map((id) => orgMap.get(id) ?? { id, name: "Membre", type: "INDIVIDUAL", countryCode: "", avatarUrl: null });
      const primaryPeer = orgMap.get(otherIds[0]) ?? participants[0];
      const isGroup = conversation.subjectType === "GROUP";
      const title = isGroup && conversation.subjectId?.startsWith("GRP:") ? conversation.subjectId.slice(4) : isGroup ? (conversation.subjectId || "Groupe") : (primaryPeer?.name ?? "Discussion");
      const { messages: _messagesVisibles, ...sansMessages } = conversation;
      return {
        ...sansMessages,
        messages: _messagesVisibles.map((m) => masquerAccuses([m], relations)[0]),
        title,
        subtitle: isGroup ? `${participants.length} participants` : `${primaryPeer?.type ?? "ACTIF"} · ${primaryPeer?.countryCode ?? ""}`,
        avatarUrl: isGroup ? null : (primaryPeer?.avatarUrl ?? null),
        adminOrgId: isGroup ? conversation.participantOrgIds[0] : null,
        participants,
        unread,
        unreadCount: unread,
        lastMessage: conversation.messages[0]
          ? masquerAccuses([conversation.messages[0]], relations)[0]
          : null,
        otherParticipants: otherIds,
      };
    }),
    total,
    page,
    limit,
    totalUnread: [...unreadByConversation.values()].reduce((acc, n) => acc + n, 0),
  };
};

/**
 * Messages d'une conversation.
 * Pagination par curseur : `?before=<ISO>&limit=30` pour remonter le fil.
 */
export const listMessages = async (conversationId, query, req) => {
  const conversation = await prisma.conversation.findUnique({ where: { id: conversationId }, select: COLONNES_CONVERSATION });
  const monEspace = espaceDansConversation(conversation?.participantOrgIds, req);
  if (!conversation || !monEspace) {
    throw ApiError.notFound('Conversation introuvable');
  }

  const limit = Math.min(Number(query.limit ?? 30), 100);
  const before = query.before ? new Date(query.before) : null;
  // P02-BLK-04 — PV (i), calculé à chaque requête (INV-15).
  const visibles = filtreMessagesVisibles(await utilisateursBloquesPar(req.user.id));

  const rows = await prisma.message.findMany({
    where: {
      conversationId,
      ...(before && !Number.isNaN(before.getTime()) ? { createdAt: { lt: before } } : {}),
      ...visibles,
    },
    orderBy: { createdAt: 'desc' },
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit).reverse().map(messageTolerant);

  // Accusé de lecture : une seule écriture pour tous les messages non lus
  // (P-02 : seulement les messages VISIBLES pour ce lecteur).
  await prisma.message.updateMany({
    where: {
      conversationId,
      senderOrgId: { not: monEspace },
      NOT: { readBy: { has: req.user.id } },
      ...visibles,
    },
    data: { readBy: { push: req.user.id } },
  });

  // P02-BLK-06 (AC-13) — l'accusé est un signal : PR, dans les deux sens.
  const relations = new Set(await toutesRelationsBloquees(req.user.id));
  /*
   * Profil de communication — accusés de lecture désactivés : la lecture d'une
   * personne qui les a coupés n'est pas montrée ; réciproquement, qui les a
   * coupés ne voit plus ceux des autres (la sienne reste connue de lui-même).
   */
  const lecteurs = items.flatMap((m) => m.readBy ?? []);
  const sansAccuses = await accusesMasques([req.user.id, ...lecteurs]);
  const lecteurDiscret = sansAccuses.has(req.user.id);
  const masques = new Set(relations);
  for (const id of lecteurDiscret ? lecteurs : sansAccuses) if (id !== req.user.id) masques.add(id);
  // Accusés coupés par ce lecteur : sa lecture n'est pas diffusée.
  if (items.length > 0 && !lecteurDiscret) {
    emitToConversationExcept(conversationId, 'message:read', {
      conversationId,
      userId: req.user.id,
      organizationId: monEspace,
    }, [...relations]);
  }

  // Les messages renvoyés reflètent l'accusé de lecture que l'on vient d'écrire
  const withReadReceipt = await signerPiecesJointes(
    masquerAccuses(items, masques).map((message) =>
      message.readBy?.includes(req.user.id) || message.senderOrgId === monEspace
        ? message
        : { ...message, readBy: [...(message.readBy ?? []), req.user.id] },
    ),
    conversation.participantOrgIds ?? [],
  );

  return {
    conversation: {
      id: conversation.id,
      subjectType: conversation.subjectType,
      subjectId: conversation.subjectId,
      status: conversation.status,
      participants: conversation.participantOrgIds ?? [],
    },
    items: withReadReceipt,
    hasMore,
    nextCursor: hasMore && items.length > 0 ? items[0].createdAt.toISOString() : null,
  };
};

/**
 * Réémission idempotente (`localTempId`, envoi hors ligne) : on ne renvoie un
 * message existant QUE s'il appartient à ce fil et à cet expéditeur. Un même
 * identifiant déjà pris ailleurs est un conflit (409), jamais un 500 ni une
 * fuite du message d'autrui.
 */
const rejouerSiDejaRecu = async (localTempId, conversationId, req) => {
  if (!localTempId) return null;
  const existing = await prisma.message.findUnique({ where: { id: localTempId } });
  if (!existing) return null;
  if (existing.conversationId === conversationId && existing.senderId === req.user.id) return existing;
  throw ApiError.conflict('Identifiant de message déjà utilisé');
};

export const postMessage = async (conversationId, { body, attachments, localTempId }, req) => {
  if (localTempId !== undefined && localTempId !== null && !isClientId(localTempId)) {
    throw ApiError.badRequest('Identifiant local de message invalide', [{ field: 'localTempId', code: 'invalid' }]);
  }

  // Contrôle d'accès AVANT toute lecture de message, réémission comprise.
  const conversation = await prisma.conversation.findUnique({ where: { id: conversationId } });
  // MSG-01 levée : l'expéditeur agit depuis l'espace qui participe (organisation active ou espace personnel).
  const monEspace = espaceDansConversation(conversation?.participantOrgIds, req);
  if (!conversation || !monEspace) {
    throw ApiError.notFound('Conversation introuvable');
  }

  /*
   * COMP-05 — journal du mécanisme hors-ligne (OfflineSyncPort). Une seule clé
   * pour toute la file : `localTempId` = `clientOpId` = identifiant du message.
   * Le journal n'est tenu que pour un identifiant UUID (format du moteur
   * offline-core) et un espace vérifié de forme UUID ; sinon l'idempotence
   * métier ci-dessous suffit.
   */
  const synchro = await ouvrirJournalSynchro({ conversationId, body, attachments, localTempId }, monEspace, req);

  const deja = await rejouerSiDejaRecu(localTempId, conversationId, req);
  if (deja) {
    await synchro.clore('APPLIED');
    return deja;
  }

  try {
    return await publierNouveauMessage({ conversation, conversationId, body, attachments, localTempId, monEspace, synchro }, req);
  } catch (erreur) {
    const raison = raisonDeRefus(erreur);
    if (raison) await synchro.clore('REJECTED', raison);
    throw erreur;
  }
};

/**
 * Ouvre l'entrée du journal hors-ligne d'un envoi. Rend un objet `clore`
 * toujours appelable (sans effet si l'envoi n'est pas journalisé).
 * Décisions du mécanisme : NEW/RETRY → appliquer ; DUPLICATE → rejouer
 * l'issue d'origine ; REJECTED → identifiant réutilisé, conflit neutre.
 */
const ouvrirJournalSynchro = async ({ conversationId, body, attachments, localTempId }, monEspace, req) => {
  const inerte = { journalise: false, clore: async () => null };
  const port = portSynchro();
  const locataire = locataireDeSynchro(monEspace);
  if (!port.actif || !estUuid(localTempId) || !locataire) return inerte;

  const reponse = await port.enregistrer({
    clientOpId: localTempId,
    organizationId: locataire,
    userId: req.user.id,
    deviceId: appareilDeLaRequete(req),
    entityId: localTempId,
    payloadSha256: empreinteMessage({ conversationId, body, attachments }),
    correlationId: req.id ?? null,
  });
  if (reponse.decision === 'REJECTED') {
    // Même message que le conflit d'identifiant métier : rien n'est révélé.
    throw ApiError.conflict('Identifiant de message déjà utilisé');
  }
  if (reponse.decision === 'DUPLICATE' && reponse.status === 'REJECTED') {
    // Rejeu d'un envoi déjà refusé définitivement : même refus, sans réappliquer.
    throw ApiError.conflict('Envoi déjà refusé', [{ field: 'localTempId', code: reponse.reason ?? 'rejected' }]);
  }
  return {
    journalise: true,
    clore: (statut, raison = null) => port.clore({
      clientOpId: localTempId, organizationId: locataire, statut, raison, versionServeur: statut === 'APPLIED' ? 1 : null,
    }),
  };
};

/** Corps de l'envoi d'un NOUVEAU message (garde, écriture, Outbox, notifications). */
const publierNouveauMessage = async ({ conversation, conversationId, body, attachments, localTempId, monEspace, synchro }, req) => {
  if (conversation.status !== 'OPEN') throw ApiError.conflict(`Conversation ${conversation.status.toLowerCase()}`);

  /*
   * P02-BLK-03 (QC-2, DC-A5) — conversation directe IDENTIFIABLE (initiateur et
   * cible renseignés, DN-4.4) : envoi refusé dans les deux sens tant que la
   * relation est bloquée ; l'historique est conservé. Une conversation sans
   * cible individuelle (QC-3) n'est pas concernée. Refus neutre (D-1).
   */
  if (
    conversation.subjectType === 'DIRECT'
    && conversation.initiatorUserId
    && conversation.targetUserId
    && [conversation.initiatorUserId, conversation.targetUserId].includes(req.user.id)
    && (await relationBloquee(conversation.initiatorUserId, conversation.targetUserId))
  ) {
    throw ApiError.forbidden('Envoi impossible dans cette conversation');
  }

  const safeAttachments = assertAttachments(attachments ?? [], monEspace);

  let message;
  const evenements = [];
  try {
    message = await prisma.$transaction(async (tx) => {
      const created = await tx.message.create({
        data: {
          id: localTempId || resolveId(),
          conversationId,
          senderId: req.user.id,
          senderOrgId: monEspace,
          body,
          attachments: safeAttachments,
          readBy: [req.user.id],
        },
      });
      await tx.conversation.update({ where: { id: conversationId }, data: { updatedAt: new Date() } });
      // EventPublisherPort : Outbox dans la transaction (aucun contenu, seulement des identifiants).
      evenements.push(await publierEvenement({
        type: 'comm.message.sent.v1',
        resourceId: created.id,
        organizationId: monEspace,
        actorId: req.user.id,
        payload: {
          conversationId,
          messageId: created.id,
          senderOrganizationId: monEspace,
          attachmentCount: safeAttachments.length,
          viaOfflineSync: Boolean(localTempId),
        },
      }, { db: tx, req }));
      return created;
    });
    await confirmerEvenements(evenements);
  } catch (erreur) {
    // Deux envois simultanés du même `localTempId` : le second rejoue le premier.
    if (localTempId && erreur instanceof Prisma.PrismaClientKnownRequestError && erreur.code === 'P2002') {
      const gagnant = await rejouerSiDejaRecu(localTempId, conversationId, req);
      if (gagnant) {
        await synchro.clore('APPLIED');
        return gagnant;
      }
    }
    throw erreur;
  }
  // Le message est enregistré : le reçu du mécanisme est clos APPLIED.
  await synchro.clore('APPLIED');

  const [signe] = await signerPiecesJointes([message], conversation.participantOrgIds);

  const recipients = (await membresActifs(conversation.participantOrgIds.filter((id) => id !== monEspace))).filter((m) => m.userId !== req.user.id);

  /*
   * P02-BLK-05 / P02-NOT-01 (V3.11 § 4.5.2) — PV par destinataire AVANT R1 :
   * la notification porte un extrait du message ; elle n'est pas créée pour un
   * destinataire qui bloque l'expéditeur. Les autres la reçoivent normalement.
   */
  const destinataires = [...new Set(recipients.map((r) => r.userId))];
  const bloqueurs = await bloqueursDe(req.user.id);
  const exclus = new Set(bloqueurs);
  await notifyMany(destinataires.filter((id) => !exclus.has(id)), {
    type: 'message.received',
    title: 'Nouveau message',
    body: body.slice(0, 120),
    // PUSH : canal Android `agrikonnect-messages` (son, priorité haute) ;
    // désactivable par l'utilisateur via ses préférences (type × canal).
    // Pas de SMS : le SMS sortant relève de COMP-06 / CORE-INT-01 (2026-12-16).
    channels: ['IN_APP', 'PUSH'],
    payload: { conversationId },
    dedupeKey: `msg:${message.id}`,
    push: { genre: 'NOTIFICATION', collapseId: conversationId },
  });

  // Temps réel : le contenu part uniquement vers les membres du fil,
  // jamais vers une session d'un lecteur pour qui il est invisible (PV i).
  emitToConversationExcept(conversationId, 'message:new', {
    conversationId,
    message: {
      id: message.id,
      body: message.body,
      attachments: message.attachments,
      attachmentUrls: signe.attachmentUrls,
      senderId: message.senderId,
      senderOrgId: message.senderOrgId,
      createdAt: message.createdAt,
    },
  }, bloqueurs);

  return signe;
};

/*
 * MSG-03 — le signalement d'un message est traité par le module de modération
 * (P02-MOD-02, `reports.service.js#reportMessage`) : il est enregistré dans
 * `Report` avec un instantané, et non plus seulement dans le journal d'audit.
 */

export const archiveConversation = async (conversationId, req) => {
  const conversation = await prisma.conversation.findUnique({ where: { id: conversationId } });
  if (!conversation || !espaceDansConversation(conversation.participantOrgIds, req)) {
    throw ApiError.notFound('Conversation introuvable');
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.conversation.update({ where: { id: conversationId }, data: { status: 'ARCHIVED' } });
    await audit({ actorId: req.user.id, action: 'conversation.archive', resource: 'conversations', resourceId: conversationId, req, db: tx });
    return updated;
  });
};

/** Blocage d'un fil (modération) — les parties ne peuvent plus écrire. */
export const blockConversation = async (conversationId, { reason }, req) => {
  const conversation = await prisma.conversation.findUnique({ where: { id: conversationId } });
  if (!conversation) throw ApiError.notFound('Conversation introuvable');

  const updated = await prisma.$transaction(async (tx) => {
    const bloquee = await tx.conversation.update({
      where: { id: conversationId },
      data: { status: 'BLOCKED' },
    });
    await audit({
      actorId: req.user.id,
      action: 'conversation.block',
      resource: 'conversations',
      resourceId: conversationId,
      req,
      newValue: { reason: reason ?? null, participants: conversation.participantOrgIds },
      db: tx,
    });
    return bloquee;
  });

  emitToConversation(conversationId, 'conversation:blocked', { conversationId, reason: reason ?? null });
  return updated;
};


/** Taille maximale d'une page de synchronisation différée. */
export const DELTA_SYNC_PAGE = 500;

export const deltaSync = async ({ lastPulledAt = 0, roomIds = [] }, req) => {
  const now = Date.now();
  const since = new Date(Number(lastPulledAt) || 0);

  const allowedConvs = await prisma.conversation.findMany({
    where: {
      participantOrgIds: { hasSome: espacesDe(req) },
      ...(roomIds.length > 0 ? { id: { in: roomIds } } : {}),
    },
    select: { id: true, participantOrgIds: true },
  });
  const allowedIds = allowedConvs.map((c) => c.id);
  if (allowedIds.length === 0) {
    return { created: [], updated: [], deleted: [], serverTimestamp: now, hasMore: false };
  }

  // P02-BLK-04 — PV (i) : aucun contenu invisible n'est envoyé à l'appareil (DN-1).
  const visibles = filtreMessagesVisibles(await utilisateursBloquesPar(req.user.id));
  const relations = new Set(await toutesRelationsBloquees(req.user.id));

  const fetched = await prisma.message.findMany({
    where: {
      conversationId: { in: allowedIds },
      createdAt: { gt: since },
      ...visibles,
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: DELTA_SYNC_PAGE + 1,
  });

  /*
   * Page pleine : le curseur renvoyé est la date du DERNIER message livré, pas
   * « maintenant ». Renvoyer `Date.now()` faisait sauter définitivement tous
   * les messages au-delà de la page à un client resté longtemps hors ligne.
   *
   * On ne coupe jamais au milieu d'un groupe de messages de même milliseconde :
   * le curseur est strict (`gt`), un message laissé de l'autre côté de la
   * coupure ne reviendrait pas.
   */
  let rows = fetched;
  let hasMore = false;
  if (fetched.length > DELTA_SYNC_PAGE) {
    hasMore = true;
    rows = fetched.slice(0, DELTA_SYNC_PAGE);
    const borne = rows[rows.length - 1].createdAt.getTime();
    const premierApres = fetched[DELTA_SYNC_PAGE].createdAt.getTime();
    if (premierApres === borne) {
      rows = rows.filter((m) => m.createdAt.getTime() < borne);
      // Cas extrême : toute la page partage la même milliseconde.
      if (rows.length === 0) {
        rows = await prisma.message.findMany({
          where: { conversationId: { in: allowedIds }, createdAt: new Date(borne), ...visibles },
          orderBy: { id: 'asc' },
        });
      }
    }
  }
  const serverTimestamp = hasMore ? rows[rows.length - 1].createdAt.getTime() : now;

  const participantsParFil = new Map(allowedConvs.map((c) => [c.id, c.participantOrgIds]));
  const signes = [];
  for (const [filId, participants] of participantsParFil) {
    const duFil = rows.filter((m) => m.conversationId === filId);
    if (duFil.length) signes.push(...(await signerPiecesJointes(duFil, participants)));
  }
  const urlsParMessage = new Map(signes.map((m) => [m.id, m.attachmentUrls]));

  const mapped = rows.map((m) => ({
    id: m.id,
    server_id: m.id,
    local_temp_id: m.id,
    room_id: m.conversationId,
    sender_id: m.senderId,
    sender_org_id: m.senderOrgId,
    type: m.attachments?.some((a) => /\.(webm|m4a|mp3|ogg|wav)$/i.test(a)) ? 'AUDIO' : m.attachments?.length ? 'DOCUMENT' : 'TEXT',
    content: m.body,
    remote_media_url: m.attachments?.[0] ?? null,
    attachments: m.attachments ?? [],
    // URL signées de courte durée, pour l'affichage uniquement : ne pas les
    // stocker comme identité du média (`remote_media_url` reste la clé stable).
    attachment_urls: urlsParMessage.get(m.id) ?? [],
    read_by: (m.readBy ?? []).filter((id) => !relations.has(id)),
    created_at: new Date(m.createdAt).getTime(),
    updated_at: new Date(m.createdAt).getTime(),
    deleted_at: null,
  }));

  return {
    created: mapped,
    updated: [],
    deleted: [],
    serverTimestamp,
    hasMore,
  };
};

/* ───────── Fiche contact d'une conversation (en-tête de l'écran de discussion) ───────── */

/** Rôles professionnels affichables publiquement (jamais les rôles d'administration). */
export const ROLES_PROFESSIONNELS = ['FARMER', 'AGRONOMIST', 'RESEARCHER', 'STUDENT', 'PROFESSOR', 'COOPERATIVE_ADMIN', 'COOPERATIVE_MEMBER', 'AGRICULTURAL_COMPANY', 'BUYER', 'SUPPLIER', 'TRANSPORTER', 'LAB_PARTNER'];

/**
 * Interlocuteurs d'une conversation : nom, type, pays, métiers. Réservé aux
 * participants ; aucune donnée de contact (e-mail, téléphone) n'est exposée.
 * L'organisation d'un tiers n'est pas lisible par `GET /organizations/:id`
 * (réservé à ses membres) : c'est la seule vue autorisée sur un interlocuteur.
 */
export const getConversationPeers = async (conversationId, req) => {
  const conversation = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: { id: true, participantOrgIds: true, subjectType: true },
  });
  const monEspace = espaceDansConversation(conversation?.participantOrgIds, req);
  if (!conversation || !monEspace) {
    throw ApiError.notFound('Conversation introuvable');
  }
  const idsPairs = conversation.participantOrgIds.filter((id) => id !== monEspace);
  const [organisations, membres] = await Promise.all([organisationsAnnuaire(idsPairs), membresActifs(idsPairs)]);
  const parId = new Map(organisations.map((o) => [o.id, {
    ...o,
    // Au plus 20 membres par organisation, les plus anciens d'abord (comme avant).
    memberships: membres.filter((m) => m.organizationId === o.id).slice(0, 20)
      .map((m) => ({ roles: m.roles, user: { firstName: m.firstName, lastName: m.lastName, avatarUrl: m.avatarUrl } })),
  }]));
  return {
    conversationId: conversation.id,
    isGroup: conversation.subjectType === 'GROUP',
    peers: idsPairs.map((id) => {
      const o = parId.get(id);
      if (!o) return { organizationId: id, name: 'Membre', type: 'INDIVIDUAL', countryCode: null, slug: null, roles: [], avatarUrl: null, memberSince: null };
      const premier = o.memberships[0]?.user ?? null;
      const roles = [...new Set(o.memberships.flatMap((m) => m.roles))].filter((r) => ROLES_PROFESSIONNELS.includes(r));
      return {
        organizationId: o.id,
        name: o.name,
        type: o.type,
        countryCode: o.countryCode,
        slug: o.slug,
        roles,
        // Compte individuel : la photo de la personne ; organisation : aucune (pas de logo en V1).
        avatarUrl: o.type === 'INDIVIDUAL' || o.type === TYPE_ESPACE_PERSONNEL ? (premier?.avatarUrl ?? null) : null,
        memberSince: o.createdAt,
      };
    }),
  };
};
