/**
 * EventPublisherPort — publication des événements de communication.
 *
 * Charte § 8.2 / § 8.4 : événements versionnés, Outbox transactionnelle côté
 * producteur, livraison au moins une fois, consommateurs idempotents. Nommage
 * `domaine.entite.action.vN` (ex. `comm.message.sent.v1`).
 *
 * Enveloppe (compatible avec le registre CORE-EVT-01 et le relais CORE-EVT-02) :
 *   { event_id, event_type, schema_version, occurred_at, producer,
 *     correlation_id, causation_id, tenant: { organization_id },
 *     resource: { type, id }, actor_id, classification, payload }
 *
 * Règles :
 *  - le `payload` ne porte QUE des identifiants et des champs techniques :
 *    jamais de nom, de téléphone, d'e-mail ni de contenu de message ;
 *  - chaque type est déclaré dans `CATALOGUE_EVENEMENTS` ; son JSON Schema est
 *    publié dans `backend/contracts/events/<type>.schema.json`
 *    (`node scripts/generate-event-schemas.mjs`) ;
 *  - adaptateur choisi par `EVENT_PUBLISHER` :
 *      `outbox` (défaut) : ligne `comm_outbox_events` (Outbox PROPRE, pas celle de V1) écrite dans la transaction
 *                          métier ; un échec annule l'opération ;
 *      `http`            : POST vers le relais CORE-EVT-02 après validation,
 *                          `Idempotency-Key = event_id`, 3 tentatives ;
 *      `log` / `none`    : journal seulement / rien (développement).
 */
import crypto from 'node:crypto';

import { env } from '../config/env.js';
import { logger } from '../shared/http/logger.js';

// COMP-NUMEROTATION-001 : la communication est COMP-05 (CORE-COM-01), distincte de
// COMP-06 (CORE-INT-01, intégrations externes). Ancien libellé : core-int-01.communication.
export const PRODUCTEUR = 'core-com-01.communication';
export const MOTIF_TYPE_EVENEMENT = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.v([1-9]\d*)$/;

/** Clés interdites dans un payload (données personnelles ou contenu). */
const CLES_INTERDITES = new Set(['phone', 'email', 'firstName', 'lastName', 'name', 'body', 'text', 'content', 'token']);

const ID = { type: 'string', minLength: 1, maxLength: 128 };
const IDS = { type: 'array', items: ID, maxItems: 500 };

/**
 * Catalogue des événements publiés (contrat versionné). Ajouter un type est
 * additif ; changer le sens d'un type existant exige un nouveau `.vN`.
 */
export const CATALOGUE_EVENEMENTS = Object.freeze({
  'comm.conversation.opened.v1': {
    description: 'Conversation ouverte (directe, groupe ou rattachée à un sujet métier par contrat).',
    ressource: 'conversation',
    proprietes: { conversationId: ID, subjectType: ID, subjectId: ID, participantOrgIds: IDS, requestedBy: ID },
    requis: ['conversationId', 'subjectType', 'participantOrgIds'],
  },
  'comm.message.sent.v1': {
    description: 'Message accepté par le serveur (après rejeu idempotent éventuel du localTempId).',
    ressource: 'message',
    proprietes: {
      conversationId: ID, messageId: ID, senderOrganizationId: ID,
      attachmentCount: { type: 'integer', minimum: 0, maximum: 10 }, viaOfflineSync: { type: 'boolean' },
    },
    requis: ['conversationId', 'messageId', 'senderOrganizationId', 'attachmentCount'],
  },
  'comm.call.started.v1': {
    description: 'Appel AUDIO créé (sonnerie). Aucune vidéo.',
    ressource: 'call',
    proprietes: {
      callId: ID, conversationId: ID, kind: { type: 'string', enum: ['DIRECT', 'GROUP'] },
      media: { type: 'string', enum: ['AUDIO'] }, inviteeCount: { type: 'integer', minimum: 1 },
    },
    requis: ['callId', 'conversationId', 'kind', 'media', 'inviteeCount'],
  },
  'comm.call.ended.v1': {
    description: 'Appel terminé, refusé, annulé ou expiré (statut final).',
    ressource: 'call',
    proprietes: {
      callId: ID, conversationId: ID,
      status: { type: 'string', enum: ['ENDED', 'DECLINED', 'CANCELLED', 'MISSED', 'FAILED'] },
      reason: { type: ['string', 'null'], maxLength: 80 },
    },
    requis: ['callId', 'status'],
  },
  'comm.notification.requested.v1': {
    description: 'Notification demandée par un service consommateur (API d’intégration).',
    ressource: 'notification',
    proprietes: {
      notificationType: ID, recipientCount: { type: 'integer', minimum: 1 },
      channels: { type: 'array', items: { type: 'string', enum: ['IN_APP', 'PUSH', 'SMS', 'EMAIL'] } },
      requestedBy: ID,
    },
    requis: ['notificationType', 'recipientCount', 'channels', 'requestedBy'],
  },
  'comm.status.published.v1': {
    description: 'Statut éphémère publié (24 h). Ni texte, ni légende, ni média dans l’événement.',
    ressource: 'status',
    proprietes: {
      statusId: ID, authorOrganizationId: ID,
      kind: { type: 'string', enum: ['TEXT', 'IMAGE', 'AUDIO'] },
      privacy: { type: 'string', enum: ['ALL_CONTACTS', 'SELECTED'] },
      selectedAudienceCount: { type: 'integer', minimum: 0, maximum: 500 },
      expiresAt: { type: 'string', format: 'date-time' },
      viaOfflineSync: { type: 'boolean' },
    },
    requis: ['statusId', 'authorOrganizationId', 'kind', 'privacy', 'expiresAt'],
  },
  'comm.push.dispatched.v1': {
    description: 'Envoi Push traité pour un destinataire (bilan par appareil, jamais de jeton ni de texte).',
    ressource: 'push_dispatch',
    proprietes: {
      recipientId: ID,
      notificationType: ID,
      genre: { type: 'string', enum: ['NOTIFICATION', 'APPEL_ENTRANT', 'APPEL_TERMINE'] },
      devicesTargeted: { type: 'integer', minimum: 0 },
      sent: { type: 'integer', minimum: 0 },
      failed: { type: 'integer', minimum: 0 },
      revoked: { type: 'integer', minimum: 0 },
      skipped: { type: 'integer', minimum: 0 },
      quietHours: { type: 'boolean' },
    },
    requis: ['recipientId', 'notificationType', 'genre', 'devicesTargeted', 'sent', 'failed'],
  },
});

/** JSON Schema (draft 2020-12) de l'enveloppe complète d'un type du catalogue. */
export const schemaJson = (type) => {
  const def = CATALOGUE_EVENEMENTS[type];
  if (!def) throw new Error(`Événement inconnu du catalogue : ${type}`);
  const version = Number(MOTIF_TYPE_EVENEMENT.exec(type)[1]);
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: `urn:agrikonnect:core-mesh:events:${type}`,
    title: type,
    description: def.description,
    type: 'object',
    additionalProperties: false,
    required: ['event_id', 'event_type', 'schema_version', 'occurred_at', 'producer', 'correlation_id', 'resource', 'classification', 'payload'],
    properties: {
      event_id: { type: 'string', format: 'uuid' },
      event_type: { const: type },
      schema_version: { const: version },
      occurred_at: { type: 'string', format: 'date-time' },
      producer: { const: PRODUCTEUR },
      correlation_id: { type: 'string', minLength: 1, maxLength: 128 },
      causation_id: { type: ['string', 'null'], maxLength: 128 },
      tenant: { type: 'object', additionalProperties: false, properties: { organization_id: { type: ['string', 'null'] } } },
      resource: {
        type: 'object', additionalProperties: false, required: ['type', 'id'],
        properties: { type: { const: def.ressource }, id: ID },
      },
      actor_id: { type: ['string', 'null'] },
      classification: { enum: ['internal'] },
      payload: { type: 'object', additionalProperties: false, required: def.requis, properties: def.proprietes },
    },
  };
};

/** Vérifie un payload contre le catalogue (sans dépendance JSON Schema). Renvoie les écarts. */
export const ecartsPayload = (type, payload) => {
  const def = CATALOGUE_EVENEMENTS[type];
  if (!def) return [`type non déclaré : ${type}`];
  const ecarts = [];
  for (const cle of def.requis) if (payload?.[cle] === undefined || payload?.[cle] === null) ecarts.push(`champ requis absent : ${cle}`);
  for (const cle of Object.keys(payload ?? {})) {
    if (CLES_INTERDITES.has(cle)) ecarts.push(`champ interdit (donnée personnelle ou contenu) : ${cle}`);
    else if (!def.proprietes[cle]) ecarts.push(`champ non déclaré : ${cle}`);
  }
  return ecarts;
};

/** Construit l'enveloppe d'un événement ; lève si le contrat n'est pas respecté. */
export const construireEnveloppe = ({
  type, resourceId, organizationId = null, actorId = null, payload = {},
  correlationId = null, causationId = null, maintenant = new Date(),
}) => {
  if (!MOTIF_TYPE_EVENEMENT.test(type)) throw new Error(`Type d'événement hors convention domaine.entite.action.vN : ${type}`);
  const ecarts = ecartsPayload(type, payload);
  if (ecarts.length) throw new Error(`Événement ${type} non conforme : ${ecarts.join(' ; ')}`);
  const eventId = crypto.randomUUID();
  return {
    event_id: eventId,
    event_type: type,
    schema_version: Number(MOTIF_TYPE_EVENEMENT.exec(type)[1]),
    occurred_at: maintenant.toISOString(),
    producer: PRODUCTEUR,
    correlation_id: correlationId || eventId,
    causation_id: causationId,
    tenant: { organization_id: organizationId },
    resource: { type: CATALOGUE_EVENEMENTS[type].ressource, id: String(resourceId) },
    actor_id: actorId,
    classification: 'internal',
    payload,
  };
};

/* ───────────────────────────── Adaptateurs ───────────────────────────── */

const adaptateurOutbox = (prismaParDefaut) => ({
  nom: 'outbox',
  /** Dans `db` transactionnel : un échec remonte et annule l'opération métier. */
  async publier(enveloppe, { db } = {}) {
    const client = db ?? prismaParDefaut ?? (await import('../config/prisma.js')).prisma;
    await client.commOutboxEvent.create({
      data: {
        id: enveloppe.event_id,
        type: enveloppe.event_type,
        schemaVersion: enveloppe.schema_version,
        aggregateType: enveloppe.resource.type,
        aggregateId: enveloppe.resource.id,
        organizationId: enveloppe.tenant.organization_id,
        actorId: enveloppe.actor_id,
        envelope: enveloppe,
        occurredAt: new Date(enveloppe.occurred_at),
      },
    });
  },
});

export const adaptateurHttp = ({ url, jeton, fetchImpl = globalThis.fetch, tentatives = 3, delaiMs = 3000, attente = (ms) => new Promise((r) => setTimeout(r, ms)) }) => ({
  nom: 'http',
  /** Livraison au moins une fois : même `Idempotency-Key` à chaque tentative. */
  async publier(enveloppe) {
    let derniere = null;
    for (let essai = 1; essai <= tentatives; essai += 1) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const reponse = await fetchImpl(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${jeton}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': enveloppe.event_id,
            'X-Correlation-Id': enveloppe.correlation_id,
          },
          body: JSON.stringify(enveloppe),
          signal: AbortSignal.timeout(delaiMs),
        });
        if (reponse.ok || reponse.status === 409) return;
        derniere = new Error(`relais CORE-EVT-02 : HTTP ${reponse.status}`);
        if (reponse.status < 500 && reponse.status !== 429) break;
      } catch (erreur) {
        derniere = erreur;
      }
      // eslint-disable-next-line no-await-in-loop
      if (essai < tentatives) await attente(200 * 2 ** (essai - 1));
    }
    throw derniere;
  },
});

const adaptateurJournal = { nom: 'log', async publier(e) { logger.info(`[événement] ${e.event_type} ${e.resource.type}:${e.resource.id}`); } };
const adaptateurNul = { nom: 'none', async publier() {} };

export const creerPublieur = (mode = env.EVENT_PUBLISHER, { prismaClient = null, ...http } = {}) => {
  switch (mode) {
    case 'outbox': return adaptateurOutbox(prismaClient);
    case 'http': return adaptateurHttp({ url: env.CORE_EVT_RELAY_URL, jeton: env.CORE_EVT_RELAY_TOKEN, ...http });
    case 'log': return adaptateurJournal;
    case 'none': return adaptateurNul;
    default: throw new Error(`EVENT_PUBLISHER inconnu : ${mode}`);
  }
};

let publieurCourant = null;
export const publieurEvenements = () => {
  publieurCourant ??= creerPublieur();
  return publieurCourant;
};
/** Tests uniquement. */
export const definirPublieur = (p) => {
  publieurCourant = p;
};

/**
 * Publie un événement du catalogue.
 *  - `db` transactionnel + `outbox` : ligne écrite DANS la transaction ; un échec annule l'opération ;
 *  - `db` transactionnel + autre adaptateur : rien n'est envoyé avant le commit ; l'enveloppe
 *    est rendue marquée `differe`, à passer à `confirmerEvenements` APRÈS la transaction
 *    (jamais d'événement pour une écriture annulée) ;
 *  - sans `db` : envoi immédiat ; un échec est journalisé sans interrompre l'action validée.
 */
export const publierEvenement = async (evenement, { db = null, req = null } = {}) => {
  const enveloppe = construireEnveloppe({
    correlationId: req?.headers?.['x-correlation-id'] ?? req?.id ?? null,
    ...evenement,
  });
  const publieur = publieurEvenements();
  const transactionnel = Boolean(db) && publieur.nom === 'outbox';
  if (db && !transactionnel) return { ...enveloppe, differe: true };
  try {
    await publieur.publier(enveloppe, { db });
    return enveloppe;
  } catch (erreur) {
    logger.error(`Publication de ${enveloppe.event_type} (${enveloppe.resource.id}) en échec : ${erreur.message}`);
    if (transactionnel) throw erreur;
    return null;
  }
};

/** Après le commit : envoie les enveloppes différées (adaptateurs hors Outbox). Jamais bloquant. */
export const confirmerEvenements = async (enveloppes = []) => {
  for (const enveloppe of enveloppes) {
    if (!enveloppe?.differe) continue;
    const { differe: _differe, ...propre } = enveloppe;
    try {
      // eslint-disable-next-line no-await-in-loop
      await publieurEvenements().publier(propre);
    } catch (erreur) {
      logger.error(`Publication de ${propre.event_type} (${propre.resource.id}) en échec : ${erreur.message}`);
    }
  }
};
