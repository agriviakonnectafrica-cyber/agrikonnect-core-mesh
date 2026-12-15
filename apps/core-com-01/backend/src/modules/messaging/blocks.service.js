/**
 * P-02 — blocage individuel entre deux utilisateurs (cadrage V3.11, § 4.1).
 *
 * Décisions appliquées : DEC-A, DC-A1 (par utilisateur, jamais par
 * organisation), DC-A6 (`messages.write`), DC-A8 (aucun motif, aucun accès
 * modérateur), DC-A9 (500 au maximum), DC-A10 / DN-4.5 (AuditLog seulement),
 * DN-4.2 (liste personnelle), DN-4.3 (ligne supprimée au déblocage), DN-3
 * (sonneries annulées), D-2 (rien au déblocage), R-9 (pas d’événement Outbox).
 *
 * SUSPENDU (P02-PRE-03, noms non validés) — documenté, non implémenté :
 *  - avis neutre à la personne bloquée (P02-NOT-02) : le type et le texte de la
 *    notification ne sont pas nommés ;
 *  - ouverture/fermeture de période, instructions de retrait et marqueurs de
 *    relivraison (P02-MIG-06, P02-SYN-01) : structures non nommées.
 */
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { prisma } from '../../config/prisma.js';
import { ApiError } from '../../shared/errors/ApiError.js';
import { audit } from '../../shared/audit.js';
import { logger } from '../../shared/http/logger.js';
import { borneAttenteVerrou } from '../../shared/verrous.js';
import { MAX_BLOCAGES_ACTIFS } from '../../shared/userBlocks.js';
import { annulerSonneriesEntre } from '../calls/calls.service.js';
import { noms, utilisateurConnu } from '../../ports/directoryPort.js';

export const ACTION_BLOCAGE = 'message.user.block';
export const ACTION_DEBLOCAGE = 'message.user.unblock';
export const RESSOURCE_BLOCAGE = 'user_blocks';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** DN-9 (P02-I-6) — prénom et nom au maximum ; le libellé neutre est affiché par le client. */
const vueBlocage = (ligne) => ({
  userId: ligne.blockedId,
  firstName: ligne.blocked?.firstName ?? null,
  lastName: ligne.blocked?.lastName ?? null,
  blockedAt: ligne.createdAt,
});

/**
 * GET /messaging/blocks — liste PERSONNELLE (DN-4.2, P02-ARB-01).
 * L'identité vient exclusivement de l'authentification : aucun paramètre ne
 * permet de consulter la liste d'un autre utilisateur.
 */
export const listerBlocages = async ({ page, limit }, req) => {
  const where = { blockerId: req.user.id };
  const [lignes, total] = await Promise.all([
    prisma.userBlock.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.userBlock.count({ where }),
  ]);
  // Noms lus dans l'annuaire de communication (plus de jointure vers `profiles`).
  const parId = await noms(lignes.map((l) => l.blockedId)).catch(() => new Map());
  return { items: lignes.map((l) => vueBlocage({ ...l, blocked: parId.get(l.blockedId) ?? null })), total, page, limit };
};

/**
 * Personne cible : connue de l'annuaire de communication et non supprimée
 * (QC-14 : un compte DELETED n'a plus de relation).
 */
const profilCible = async (userId) => {
  if (!UUID.test(userId)) return null;
  return (await utilisateurConnu(userId)) ? { id: userId } : null;
};

/**
 * POST /messaging/blocks — idempotent.
 *  - soi-même : 422 ; profil inconnu ou supprimé : 404 ;
 *  - déjà bloqué : 200 `replayed: true`, aucun nouvel audit ;
 *  - 501ᵉ blocage : 409 (compté sous verrou : pas de dépassement concurrent).
 */
export const bloquer = async (userId, req) => {
  const blockerId = req.user.id;
  if (userId === blockerId) {
    throw ApiError.badRequest('Tu ne peux pas te bloquer toi-même', [{ field: 'userId', code: 'SELF_BLOCK' }]);
  }
  if (!(await profilCible(userId))) throw ApiError.notFound('Utilisateur introuvable');

  const resultat = await prisma.$transaction(async (tx) => {
    await borneAttenteVerrou(tx);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`ublock:${blockerId}`}, 0))`;

    const existant = await tx.userBlock.findUnique({
      where: { blockerId_blockedId: { blockerId, blockedId: userId } },
    });
    if (existant) return { ligne: existant, replayed: true };

    const actifs = await tx.userBlock.count({ where: { blockerId } });
    if (actifs >= MAX_BLOCAGES_ACTIFS) {
      throw ApiError.conflict(`Nombre maximal de blocages atteint (${MAX_BLOCAGES_ACTIFS})`, [
        { field: 'userId', code: 'BLOCK_LIMIT_REACHED' },
      ]);
    }

    const ligne = await tx.userBlock.create({
      data: { id: randomUUID(), blockerId, blockedId: userId },
    });
    await audit({
      db: tx,
      actorId: blockerId,
      action: ACTION_BLOCAGE,
      resource: RESSOURCE_BLOCAGE,
      resourceId: ligne.id,
      req,
      newValue: { blockedId: userId },
    });
    return { ligne, replayed: false };
  }).catch((erreur) => {
    // Course perdue sur la contrainte unique : l'autre requête a créé la ligne.
    if (erreur instanceof Prisma.PrismaClientKnownRequestError && erreur.code === 'P2002') {
      return prisma.userBlock
        .findUnique({ where: { blockerId_blockedId: { blockerId, blockedId: userId } } })
        .then((ligne) => ({ ligne, replayed: true }));
    }
    throw erreur;
  });

  if (!resultat.replayed) {
    // DN-3 — sonneries en cours entre les deux personnes : annulées (au mieux).
    await annulerSonneriesEntre(blockerId, userId).catch((erreur) =>
      logger.warn(`[blocage] annulation des sonneries : ${erreur.message}`));
  }

  return {
    userId,
    blocked: true,
    blockedAt: resultat.ligne.createdAt,
    replayed: resultat.replayed,
  };
};

/**
 * DELETE /messaging/blocks/:userId — idempotent ; ligne supprimée (DN-4.3),
 * audit `message.user.unblock`, aucune notification (D-2). Les appels
 * redeviennent possibles immédiatement (P02-I-7).
 */
export const debloquer = async (userId, req) => {
  const blockerId = req.user.id;
  if (!UUID.test(userId)) throw ApiError.notFound('Blocage introuvable');

  const supprime = await prisma.$transaction(async (tx) => {
    const existant = await tx.userBlock.findUnique({
      where: { blockerId_blockedId: { blockerId, blockedId: userId } },
    });
    if (!existant) return false;
    const { count } = await tx.userBlock.deleteMany({ where: { id: existant.id } });
    if (count !== 1) return false;
    await audit({
      db: tx,
      actorId: blockerId,
      action: ACTION_DEBLOCAGE,
      resource: RESSOURCE_BLOCAGE,
      resourceId: existant.id,
      req,
      oldValue: { blockedId: userId, blockedAt: existant.createdAt },
    });
    return true;
  });

  return { userId, blocked: false, replayed: !supprime };
};
