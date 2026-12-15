/**
 * OfflineSyncPort — journal du MÉCANISME de synchronisation hors-ligne.
 *
 * COMP-05 (CORE-COM) s'appuie sur le moteur canonique @agrikonnect/offline-core
 * et sur le schéma `core_offline_sync` d'AGRIKONNECT_DB_02 (décision du
 * fondateur : mécanisme dans DB_02, métier chez le propriétaire).
 *
 * Rôle exact du port :
 *  - le MESSAGE reste la propriété de CORE-COM (table `messages`, identifiant =
 *    `localTempId` = `clientOpId` : une seule clé pour toute la file) ;
 *  - le port tient le JOURNAL de chaque opération reçue : premier passage,
 *    rejeu, identifiant réutilisé, issue finale. Il n'y écrit AUCUN contenu,
 *    seulement l'empreinte SHA-256 du payload.
 *
 * Adaptateur choisi par `OFFLINE_SYNC_PROVIDER` :
 *  - `none` (défaut) : aucun journal ; l'idempotence métier par `localTempId`
 *    reste entière (rejeu = message d'origine, jamais de doublon) ;
 *  - `core_offline_sync` : journal réel dans DB_02, rôle runtime limité à
 *    EXECUTE sur l'API SQL. Indisponibilité = 503 : le client hors-ligne
 *    garde le message en file et réessaie, rien n'est perdu ni doublé.
 *
 * Zéro confiance : l'organisation passée au mécanisme est toujours l'espace
 * VÉRIFIÉ par le serveur (jamais une valeur du client). Un espace personnel
 * `perso-<userId>` est journalisé sous l'identifiant de son unique membre.
 */
import { createHash } from 'node:crypto';

import { PrismaClient } from '@prisma/client';

import { env } from '../config/env.js';
import { ApiError } from '../shared/errors/ApiError.js';
import { logger } from '../shared/http/logger.js';
import { userIdDeLEspace } from '../shared/espacesPersonnels.js';

export const FOURNISSEURS_SYNCHRO = Object.freeze(['none', 'core_offline_sync']);

/** Entité déclarée dans `core_offline_sync.sync_entity_registry`. */
export const ENTITE_MESSAGE = 'comm.message';

const MOTIF_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Vrai si la valeur est un UUID (format exigé par `client_op_id`). */
export const estUuid = (valeur) => typeof valeur === 'string' && MOTIF_UUID.test(valeur);

/**
 * Locataire du journal pour un espace de communication vérifié : l'UUID de
 * l'organisation, ou celui du seul membre d'un espace personnel. `null` si
 * l'espace n'a pas de forme UUID (le message part, sans journal).
 */
export const locataireDeSynchro = (espaceId) => {
  const candidat = userIdDeLEspace(espaceId) ?? espaceId;
  return estUuid(candidat) ? candidat.toLowerCase() : null;
};

/**
 * Empreinte stable du contenu d'un message (ordre de clés fixe). Elle permet
 * au mécanisme de distinguer un rejeu légitime d'un identifiant réutilisé
 * pour un AUTRE contenu, sans jamais stocker ce contenu.
 */
export const empreinteMessage = ({ conversationId, body, attachments }) =>
  createHash('sha256')
    .update(JSON.stringify({ conversationId, body, attachments: [...(attachments ?? [])] }))
    .digest('hex');

/** Identifiant d'appareil facultatif (en-tête `X-Device-Id`), borné et neutralisé. */
export const appareilDeLaRequete = (req) => {
  const brut = req?.headers?.['x-device-id'];
  return typeof brut === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(brut) ? brut : null;
};

/**
 * Raison machine d'un refus métier définitif (le reçu est clos REJECTED).
 * Une erreur serveur (5xx) n'en a pas : le reçu reste ouvert pour le rejeu.
 */
export const raisonDeRefus = (erreur) => {
  if (!(erreur instanceof ApiError) || erreur.status >= 500) return null;
  if (erreur.status === 403) return 'FORBIDDEN';
  if (erreur.status === 404) return 'NOT_FOUND';
  if (erreur.status === 409) return 'CONFLICT_STATE';
  return 'INVALID_PAYLOAD';
};

/** Adaptateur inactif : aucune écriture, décision neutre. */
export const creerAdaptateurAucun = () => Object.freeze({
  nom: 'none',
  actif: false,
  async enregistrer() { return { decision: 'NON_JOURNALISE', status: null, reason: null, serverVersion: null }; },
  async clore() { return null; },
});

/**
 * Adaptateur `core_offline_sync`. `client` expose `$queryRaw` (PrismaClient
 * ouvert sur DB_02 avec le rôle runtime) ; injectable pour les tests.
 */
export const creerAdaptateurCoreOfflineSync = ({ client }) => {
  const indisponible = (erreur, etape) => {
    // Aucune URL, aucun identifiant de connexion dans le journal : le seul nom de l'étape.
    logger.warn(`[synchro hors-ligne] ${etape} impossible : ${erreur?.name ?? 'Erreur'}`);
    return new ApiError(503, 'Synchronisation momentanément indisponible, le message reste en file', { code: 'OFFLINE_SYNC_UNAVAILABLE' });
  };
  return Object.freeze({
    nom: 'core_offline_sync',
    actif: true,
    async enregistrer({ clientOpId, organizationId, userId, deviceId, entityId, payloadSha256, correlationId }) {
      let lignes;
      try {
        lignes = await client.$queryRaw`
          SELECT decision, status, reason, server_version
            FROM core_offline_sync.register_operation(
              ${clientOpId}::uuid, ${organizationId}::uuid, ${userId}::uuid, ${deviceId}::text,
              ${ENTITE_MESSAGE}::text, ${entityId}::text, 'create', NULL::integer, ${payloadSha256}::text, ${correlationId}::text)`;
      } catch (erreur) {
        throw indisponible(erreur, 'enregistrement');
      }
      const [ligne] = lignes;
      return { decision: ligne.decision, status: ligne.status, reason: ligne.reason, serverVersion: ligne.server_version };
    },
    async clore({ clientOpId, organizationId, statut, raison = null, versionServeur = null }) {
      try {
        await client.$queryRaw`
          SELECT core_offline_sync.complete_operation(
            ${clientOpId}::uuid, ${organizationId}::uuid, ${statut}::text, ${raison}::text, ${versionServeur}::integer, NULL::text)`;
        return statut;
      } catch (erreur) {
        // Le message est déjà enregistré : un échec de clôture laisse le reçu
        // ouvert ; le prochain rejeu (RETRY) le clôt. Jamais d'erreur au client.
        logger.warn(`[synchro hors-ligne] clôture différée : ${erreur?.name ?? 'Erreur'}`);
        return null;
      }
    },
  });
};

let portCourant = null;

/** Port actif, construit à la première utilisation selon l'environnement. */
export const portSynchro = () => {
  if (portCourant) return portCourant;
  if (env.OFFLINE_SYNC_PROVIDER === 'core_offline_sync') {
    const client = new PrismaClient({ datasourceUrl: env.OFFLINE_SYNC_DATABASE_URL });
    portCourant = creerAdaptateurCoreOfflineSync({ client });
  } else {
    portCourant = creerAdaptateurAucun();
  }
  return portCourant;
};

/** Remplace l'adaptateur (tests, ou câblage explicite au démarrage). */
export const definirPortSynchro = (adaptateur) => { portCourant = adaptateur; };
