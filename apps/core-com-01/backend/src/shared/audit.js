/**
 * Exigences CDC couvertes : SEC-10.
 *
 * Chaque identifiant renvoie à la règle appliquée dans ce fichier ; la preuve
 * exécutable correspondante est référencée dans `tests/` (voir docs/TRACEABILITY.md).
 */
import { prisma } from '../config/prisma.js';
import { logger } from './http/logger.js';

/**
 * Journal d'audit immuable des actions sensibles (SEC-09) — table PROPRE à la
 * communication `comm_audit_events` (append-only). Ce n'est plus l'AuditLog
 * de V1 (`audit_logs`) : aucune écriture vers une table V1. Cible CORE-MESH :
 * CORE-OBS-01 (Audit Event).
 *
 * Un module n'écrit jamais directement dans la table : il passe par ce
 * service, ce qui garantit un format homogène (qui, quoi, ressource, quand,
 * IP, appareil, ancienne/nouvelle valeur).
 */
export const audit = async ({
  actorId = null,
  actingFor = null,
  action,
  resource,
  resourceId = null,
  req = null,
  oldValue = null,
  newValue = null,
  /** Client Prisma : transactionnel pour un audit atomique avec l'opération (idempotence). */
  db = prisma,
}) => {
  /*
   * TX1-RC4 — dans une transaction, l'échec de l'audit DOIT remonter : un
   * INSERT en échec annule la transaction PostgreSQL, et l'avaler laisserait
   * Prisma « valider » une transaction déjà annulée sans rien signaler.
   * Hors transaction (`db === prisma`), l'audit reste non bloquant.
   */
  const strict = db !== prisma;
  try {
    /*
     * Audit M4 (2026-12-02) — `req.ip` (résolu par Express avec `trust proxy`)
     * et non le premier élément de X-Forwarded-For, que le client choisit
     * librement : le journal d'audit ne doit pas enregistrer une IP falsifiée.
     */
    const ip = req?.ip ?? null;

    await db.commAuditEvent.create({
      data: {
        actorId,
        actingFor,
        action,
        resource,
        resourceId,
        ip,
        device: req?.headers?.['user-agent'] ?? null,
        oldValue: oldValue ?? undefined,
        newValue: newValue ?? undefined,
        // Origine CORE-MESH validée (middleware origineCoreMesh), relayée vers OBS.
        sourceBloc: req?.coreMeshOrigine?.declaree ? req.coreMeshOrigine.sourceBloc : undefined,
        sourceVersion: req?.coreMeshOrigine?.declaree ? req.coreMeshOrigine.sourceVersion : undefined,
      },
    });
  } catch (error) {
    // Hors transaction, l'audit ne doit jamais faire échouer l'action métier,
    // mais l'échec doit être visible dans les logs d'exploitation.
    // Zéro PII (mission V1-COREMESH) : le message brut d'une erreur Prisma peut
    // contenir des valeurs (identifiants, adresses) ; seuls nom, code et action
    // sont journalisés.
    logger.error('Échec de l\'écriture du journal d\'audit', {
      evenement: 'audit.ecriture_echec',
      action,
      erreur: typeof error?.name === 'string' ? error.name : 'Error',
      codeErreur: typeof error?.code === 'string' || typeof error?.code === 'number' ? error.code : null,
    });
    if (strict) throw error;
  }
};

/** Raccourci : audit d'une action effectuée par l'utilisateur courant. */
export const auditAs = (req, params) =>
  audit({
    actorId: req.user?.id ?? null,
    actingFor: params.actingFor ?? null,
    req,
    ...params,
  });
