import { Server } from 'socket.io';
import { prisma } from '../config/prisma.js';
import { postMessage } from '../modules/messaging/messaging.service.js';
import { env } from '../config/env.js';
import { isOriginAllowed } from '../config/cors.js';
import { logger } from '../shared/http/logger.js';
import { contexteEnvoi, sendMessageSchema } from './sendGuard.js';
import { estRequeteLocale, profilDeveloppementVise } from '../middleware/auth.js';
import { portIdentite } from '../ports/identityPort.js';
import { membresActifs, synchroniserContexte } from '../ports/directoryPort.js';
import { toutesRelationsBloquees } from '../shared/userBlocks.js';
import { visibiliteDerniereVue } from '../modules/commProfile/accusesLecture.js';
import {
  organisationsLisibles,
  empreinteJeton,
  sessionIdJeton,
  passageFilet,
  setIo,
  roomForOrganization,
  roomForConversation,
  roomForUser,
  realtimeStats,
  journaliserEchecRealtime,
} from './bus.js';

/**
 * Couche temps réel (CDC V2 §8.7) — Socket.IO.
 *
 * Principes :
 *  - **Les écritures passent par l'API REST** : validation Zod, permissions,
 *    audit et idempotence restent centralisés. Le WebSocket ne sert qu'à
 *    pousser les nouveautés et les indicateurs de saisie.
 *  - **Authentification identique au REST** : jeton Supabase dans
 *    `handshake.auth.token`. Aucun accès anonyme.
 *  - **Cloisonnement** : chaque socket rejoint une room par organisation et
 *    une room par conversation à laquelle son organisation participe. Aucun
 *    message n'est diffusé en dehors de ces rooms.
 */

/** Durée de validité d'un indicateur de saisie (côté client). */
export const TYPING_TTL_MS = 5000;

/**
 * Profil ACTIF et adhésions ACTIVES — même requête que `authenticate` (REST).
 *
 * Relue à chaque action sensible (`send_message`, `conversation:join`) et pas
 * seulement à la connexion : sinon un compte suspendu, une adhésion retirée ou
 * un rôle révoqué continuait d'agir par WebSocket jusqu'à la reconnexion,
 * alors que le REST le refusait déjà.
 */
export const chargerProfilActif = async (userId, { jeton = null } = {}) => {
  if (!userId) return null;
  // IdentityContextPort : identité de développement / annuaire (local_dev) ou V1 par HTTP avec le jeton de la session.
  const profile = await portIdentite().resoudreUtilisateur(userId, { jeton });
  if (!profile || profile.status !== 'ACTIVE' || profile.deletedAt) return null;
  return profile;
};

const adhesionsDe = (profile) =>
  profile.memberships.map((m) => ({ organizationId: m.organizationId, roles: m.roles ?? [], permissions: m.permissions ?? [], organization: m.organization }));

const estVerifie = (profile) => Boolean(profile.emailVerifiedAt || profile.phoneVerifiedAt);

/** Charge l'utilisateur applicatif à partir du jeton Supabase. */
const authenticateSocket = async (token) => {
  if (!token) return null;

  const resolu = await portIdentite().resoudreJeton(token).catch(() => null);
  const profile = resolu?.profil;
  return profile && profile.status === 'ACTIVE' && !profile.deletedAt ? profile : null;
};

/**
 * Enregistre un écouteur Socket.IO protégé.
 *
 * Socket.IO (4.8) appelle les écouteurs dans un `process.nextTick` SANS
 * try/catch : une exception synchrone y devient une `uncaughtException`, que
 * `server.js` traite par un arrêt du serveur. Il suffisait donc qu'un client
 * authentifié émette `typing` avec `null` (la valeur par défaut `= {}` ne
 * s'applique pas à `null`), ou `ping:app` avec un argument qui n'est pas une
 * fonction, pour arrêter l'API de tous les utilisateurs.
 *
 * Ici : charge utile ramenée à un objet, accusé de réception ramené à une
 * fonction, erreurs synchrones et asynchrones capturées et journalisées.
 */
/**
 * Journal d'ERREUR structuré d'un signal temps réel retenu faute de pouvoir
 * lire les blocages ou les membres. Ni identifiant, ni jeton, ni message
 * d'erreur brut : l'opération, le type et le code de l'erreur seulement.
 */
const journaliserEchecSignal = (operation, erreur) => {
  logger.error('[realtime] signal retenu (lecture impossible)', {
    evenement: 'realtime.signal_retenu',
    operation,
    erreur: typeof erreur?.name === 'string' ? erreur.name : 'Error',
    // `codeErreur` et non `code` : le journaliseur masque toute clé `code` (codes OTP).
    codeErreur: typeof erreur?.code === 'string' || typeof erreur?.code === 'number' ? erreur.code : null,
  });
};

export const ecouteurProtege = (evenement, handler) => (...args) => {
  const dernier = args[args.length - 1];
  const ack = typeof dernier === 'function' ? dernier : () => {};
  const premier = args[0];
  const payload = premier && typeof premier === 'object' && !Array.isArray(premier) ? premier : {};
  // `evenement` vient de la liste fermée des écouteurs (jamais du client).
  const journaliser = (erreur) => journaliserEchecRealtime(`evenement:${evenement}`, erreur);
  try {
    const resultat = handler(payload, ack);
    if (resultat && typeof resultat.catch === 'function') resultat.catch(journaliser);
  } catch (erreur) {
    journaliser(erreur);
  }
};

/**
 * Présence « Vu récemment » : dernière déconnexion connue par organisation,
 * en mémoire de CETTE instance (aucune migration ; perdue au redémarrage, et
 * limitée à l'instance sans adaptateur partagé).
 */
const derniereVueOrganisation = new Map();
/** Dernière vue d'une organisation : `{ at, userId }` (qui s'est déconnecté en dernier). */
export const presenceDerniereVueDetaillee = (organizationId) => derniereVueOrganisation.get(organizationId) ?? null;
export const presenceDerniereVue = (organizationId) => presenceDerniereVueDetaillee(organizationId)?.at ?? null;

/**
 * Profil de communication — « vu à » (pure) : `NOBODY` masque la dernière vue
 * de cette personne, et (réciprocité) celle des autres pour qui l'a masquée.
 * `CONTACTS` : les membres d'un même fil sont des contacts, donc visibles.
 */
export const derniereVueVisible = ({ visibiliteCible = 'CONTACTS', visibiliteLecteur = 'CONTACTS' }) =>
  visibiliteCible !== 'NOBODY' && visibiliteLecteur !== 'NOBODY';

/** Conversations ouvertes de l'utilisateur (par organisation). */
const loadConversationRooms = async (organizationIds) => {
  if (organizationIds.length === 0) return [];

  const conversations = await prisma.conversation.findMany({
    where: {
      participantOrgIds: { hasSome: organizationIds },
      status: { in: ['OPEN', 'BLOCKED'] },
    },
    select: { id: true },
    take: 500,
    orderBy: { updatedAt: 'desc' },
  });

  return conversations.map((c) => c.id);
};

/**
 * Lit `exp` d'un JWT déjà vérifié par Supabase (`getUser`) : sert uniquement à
 * COMPTER les sockets au jeton expiré (aucune coupure à ce stade, voir bus.js).
 */
const expirationJeton = (jeton) => {
  try {
    const charge = JSON.parse(Buffer.from(String(jeton).split('.')[1] ?? '', 'base64url').toString('utf8'));
    return Number.isFinite(charge?.exp) ? charge.exp : null;
  } catch {
    return null;
  }
};

/**
 * @param {import('node:http').Server} httpServer
 * @param {{ intervalleFiletMs?: number }} [options] intervalle du filet de
 *   révocation (défaut : `REALTIME_RECHECK_MS`) ; surchargeable pour les tests.
 */
export const attachRealtime = (httpServer, { intervalleFiletMs = env.REALTIME_RECHECK_MS } = {}) => {
  const io = new Server(httpServer, {
    path: '/realtime',
    cors: {
      // Même règle que l'API (src/config/cors.js) : ports locaux libres en dev.
      origin: (origin, callback) => callback(null, isOriginAllowed(origin)),
      credentials: true,
    },
    // Payloads courts : on ne transporte que des identifiants et statuts.
    maxHttpBufferSize: 1e5,
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token ?? socket.handshake.headers?.authorization?.slice(7);
      /*
       * Accès ouvert de DÉVELOPPEMENT LOCAL : même règle que le REST
       * (`middleware/auth.js`) — sans jeton, connexion locale (poste ou Wi-Fi
       * privé) non relayée, identité de développement déclarée et ACTIVE.
       */
      const profilDev = !token && portIdentite().accesOuvertPermis && estRequeteLocale({
        socket: { remoteAddress: socket.conn?.remoteAddress ?? socket.handshake.address },
        headers: socket.handshake.headers ?? {},
      })
        ? profilDeveloppementVise(socket.handshake.auth?.devUserId ?? socket.handshake.headers?.['x-dev-user-id'])
        : null;
      const profile = profilDev ? await chargerProfilActif(profilDev) : await authenticateSocket(token);
      if (!profile) return next(new Error('UNAUTHORIZED'));
      // Auto-enrôlement dans l'annuaire de communication (même règle que le REST).
      await synchroniserContexte(profile, { source: profilDev ? ((await portIdentite().sourceDe?.(profile.id)) ?? 'dev') : 'identity_context' });

      socket.data.userId = profile.id;
      // Relectures (actions sensibles) : en v1_http / core_mesh, V1 revalide CE jeton. Mémoire seulement.
      socket.data.jeton = token ?? null;
      // W13 : empreinte du jeton (jamais le jeton) pour couper CETTE session à la déconnexion.
      socket.data.jetonEmpreinte = empreinteJeton(token);
      // Q16-A : session GoTrue du jeton (portée OTHERS d'une révocation V1).
      socket.data.sessionId = token ? sessionIdJeton(token) : null;
      socket.data.expiration = expirationJeton(token);
      // Instantané de connexion : sert UNIQUEMENT à choisir les rooms initiales.
      // Les actions sensibles relisent le profil (`chargerProfilActif`).
      // WH-2 : seules les organisations où l'utilisateur peut LIRE la messagerie
      // (`messages.read`) donnent accès aux rooms. Un compte sans ce droit
      // (ex. INVESTOR) recevait le contenu des fils alors que le REST le refusait.
      socket.data.organizationIds = organisationsLisibles(profile.memberships);
      return next();
    } catch (error) {
      journaliserEchecRealtime('authentification', error);
      return next(new Error('UNAUTHORIZED'));
    }
  });

  io.on('connection', async (socket) => {
    const { userId, organizationIds } = socket.data;

    socket.join(roomForUser(userId));
    organizationIds.forEach((organizationId) => socket.join(roomForOrganization(organizationId)));

    /*
     * Les écouteurs sont enregistrés AVANT toute attente : un événement reçu
     * pendant le chargement des rooms était perdu sans accusé (Socket.IO ne
     * met pas en file les événements sans écouteur). C'est précisément le cas
     * du moteur hors ligne mobile, qui vide sa file d'envoi dès la connexion.
     */
    socket.data.conversationIds = new Set();

    /*
     * P02-BLK-06 (QC-13, AC-13, V3.11 § 4.5.1 point 5) — les SIGNAUX (saisie,
     * présence, réception) suivent PR : jamais transmis aux sessions d'une
     * personne en relation bloquée avec l'émetteur, dans les deux sens. PR est
     * relu à chaque émission (aucun cache : un blocage s'applique aussitôt).
     */
    /*
     * Refus par défaut (fail-closed) : si les blocages sont illisibles (erreur
     * base autre que « table absente », déjà traitée dans userBlocks.js), on ne
     * sait pas QUI exclure. Plutôt que de diffuser vers une personne peut-être
     * bloquée, on renvoie `null` : l'appelant n'émet AUCUN signal (saisie,
     * accusé, présence) et `presence:query` répond une erreur.
     */
    const relationsBloqueesCourantes = () => toutesRelationsBloquees(userId).catch((erreur) => {
      journaliserEchecSignal('relationsBloquees', erreur);
      return null;
    });
    const versFilSaufRelations = async (conversationId) => {
      const relations = await relationsBloqueesCourantes();
      if (relations === null) return null;
      const exclus = relations.map(roomForUser);
      const cible = socket.to(roomForConversation(conversationId));
      return exclus.length > 0 ? cible.except(exclus) : cible;
    };

    /**
     * Indicateur de saisie. On vérifie l'appartenance avant diffusion :
     * un socket ne peut pas « typer » dans une conversation qui n'est pas la sienne.
     */
    socket.on('typing', ecouteurProtege('typing', async (payload) => {
      const { conversationId, isTyping = true } = payload;
      if (typeof conversationId !== 'string' || !socket.data.conversationIds.has(conversationId)) return;

      (await versFilSaufRelations(conversationId))?.emit('typing', {
        conversationId,
        userId,
        isTyping: Boolean(isTyping),
        at: new Date().toISOString(),
      });
    }));

    /**
     * Profil relu pour une action sensible. Compte suspendu ou supprimé
     * depuis la connexion : refus et coupure du socket (le REST répond déjà 403).
     */
    const profilCourant = async (ack) => {
      const profile = await chargerProfilActif(userId, { jeton: socket.data.jeton });
      if (!profile) {
        ack({ ok: false, error: 'UNAUTHORIZED' });
        socket.disconnect(true);
      }
      return profile;
    };

    /** Rejoindre un fil créé après la connexion (nouvelle commande, par ex.). */
    socket.on('conversation:join', ecouteurProtege('conversation:join', async ({ conversationId }, ack) => {
      if (typeof conversationId !== 'string' || !conversationId) return ack({ ok: false, error: 'MISSING_ID' });

      const profile = await profilCourant(ack);
      if (!profile) return undefined;
      // WH-1 : même règle qu'à la connexion (droit `messages.read`), relue maintenant.
      const organisationsActuelles = organisationsLisibles(profile.memberships);

      const conversation = await prisma.conversation
        .findUnique({ where: { id: conversationId }, select: { participantOrgIds: true } })
        .catch(() => null);

      const allowed =
        conversation && conversation.participantOrgIds.some((id) => organisationsActuelles.includes(id));

      if (!allowed) return ack({ ok: false, error: 'FORBIDDEN' });

      socket.join(roomForConversation(conversationId));
      socket.data.conversationIds.add(conversationId);
      return ack({ ok: true });
    }));

    socket.on('conversation:leave', ecouteurProtege('conversation:leave', ({ conversationId }) => {
      if (typeof conversationId !== 'string' || !conversationId) return;
      socket.leave(roomForConversation(conversationId));
      socket.data.conversationIds.delete(conversationId);
    }));

    /** Envoi temps réel idempotent via localTempId avec accusé de réception immédiat (Offline-First). */
    socket.on('send_message', ecouteurProtege('send_message', async (payload, ack) => {
      try {
        const parsed = sendMessageSchema.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: 'INVALID_PAYLOAD' });
        const { roomId, content, attachments, localTempId, organizationId: demandee } = parsed.data;

        const profile = await profilCourant(ack);
        if (!profile) return undefined;

        const conversation = await prisma.conversation.findUnique({
          where: { id: roomId },
          select: { participantOrgIds: true },
        });
        const contexte = contexteEnvoi({
          userId,
          verified: estVerifie(profile),
          memberships: adhesionsDe(profile),
          participantOrgIds: conversation?.participantOrgIds ?? [],
          organisationDemandee: demandee,
        });
        if (!contexte.ok) return ack({ ok: false, error: contexte.error });

        const created = await postMessage(
          roomId,
          { body: content, attachments, localTempId },
          contexte.req,
        );
        socket.join(roomForConversation(roomId));
        socket.data.conversationIds.add(roomId);
        return ack({
          ok: true,
          serverId: created.id,
          serverTimestamp: new Date(created.createdAt).getTime(),
        });
      } catch (err) {
        // Seules les erreurs métier (ApiError) sont renvoyées telles quelles :
        // un message Prisma ou système ne doit pas fuiter vers le client.
        if (err?.name === 'ApiError' || Number.isInteger(err?.status)) {
          return ack({ ok: false, error: err.code ?? 'SEND_FAILED', message: err.message });
        }
        journaliserEchecRealtime('send_message', err);
        return ack({ ok: false, error: 'SEND_FAILED' });
      }
    }));

    /**
     * Présence des interlocuteurs d'une conversation (en-tête « En ligne » /
     * « Vu récemment »). Réservé aux membres du fil ; un interlocuteur est en
     * ligne si au moins un socket de son organisation est connecté.
     */
    socket.on('presence:query', ecouteurProtege('presence:query', async ({ conversationId }, ack) => {
      if (typeof conversationId !== 'string' || !socket.data.conversationIds.has(conversationId)) {
        return ack({ ok: false, error: 'FORBIDDEN' });
      }
      const conversation = await prisma.conversation
        .findUnique({ where: { id: conversationId }, select: { participantOrgIds: true } })
        .catch(() => null);
      if (!conversation) return ack({ ok: false, error: 'NOT_FOUND' });
      const pairs = conversation.participantOrgIds.filter((id) => !socket.data.organizationIds.includes(id));
      // P02-BLK-06 (QC-13) — présence et `lastSeenAt` d'une personne en relation
      // bloquée masqués : ses sessions ne comptent pas, et la dernière vue d'une
      // organisation dont tous les membres actifs sont dans ce cas n'est pas donnée.
      const lues = await relationsBloqueesCourantes();
      // Blocages illisibles : aucune présence révélée (refus par défaut).
      if (lues === null) return ack({ ok: false, error: 'UNAVAILABLE' });
      const relations = new Set(lues);
      const derniers = pairs.map((id) => presenceDerniereVueDetaillee(id)?.userId).filter(Boolean);
      const visibilites = await visibiliteDerniereVue([userId, ...derniers]);
      const presence = [];
      for (const organizationId of pairs) {
        // eslint-disable-next-line no-await-in-loop
        const sockets = await io.in(roomForOrganization(organizationId)).fetchSockets();
        const online = sockets.some((s) => s.data?.userId && s.data.userId !== userId && !relations.has(s.data.userId));
        const derniere = presenceDerniereVueDetaillee(organizationId);
        let lastSeenAt = online ? null : derniere?.at ?? null;
        if (lastSeenAt && !derniereVueVisible({
          visibiliteCible: visibilites.get(derniere.userId),
          visibiliteLecteur: visibilites.get(userId),
        })) lastSeenAt = null;
        if (!online && lastSeenAt && relations.size > 0) {
          // eslint-disable-next-line no-await-in-loop
          const membres = await membresActifs([organizationId]).catch((erreur) => {
            journaliserEchecSignal('membresPresence', erreur);
            return null;
          });
          // Membres illisibles : `lastSeenAt` masqué (refus par défaut), jamais révélé.
          if (membres === null) lastSeenAt = null;
          else if (membres.length > 0 && membres.every((m) => relations.has(m.userId))) lastSeenAt = null;
        }
        presence.push({ organizationId, online, lastSeenAt });
      }
      return ack({ ok: true, presence });
    }));

    /**
     * Accusé de RÉCEPTION (coches ✓✓ grises) : l'application du destinataire
     * signale les messages arrivés sur l'appareil. Relayé aux membres du fil,
     * non persisté (aucune migration) ; la lecture reste portée par `readBy`.
     */
    socket.on('message:delivered', ecouteurProtege('message:delivered', async ({ conversationId, messageIds }) => {
      if (typeof conversationId !== 'string' || !socket.data.conversationIds.has(conversationId)) return;
      if (!Array.isArray(messageIds)) return;
      const ids = messageIds.filter((id) => typeof id === 'string' && id.length >= 10 && id.length <= 60).slice(0, 100);
      if (ids.length === 0) return;
      (await versFilSaufRelations(conversationId))?.emit('message:delivered', {
        conversationId,
        messageIds: ids,
        userId,
        at: new Date().toISOString(),
      });
    }));

    /** Battement de cœur applicatif : utile derrière un proxy mobile instable. */
    socket.on('ping:app', ecouteurProtege('ping:app', (_payload, ack) => ack({ at: new Date().toISOString() })));

    // Présence : prévenir les fils encore joints AVANT que le socket ne les quitte.
    socket.on('disconnecting', async () => {
      const maintenant = new Date().toISOString();
      socket.data.organizationIds.forEach((id) => derniereVueOrganisation.set(id, { at: maintenant, userId: socket.data.userId }));
      // Copie : le socket quitte ses salons pendant l'attente de PR.
      const fils = [...socket.data.conversationIds];
      for (const id of fils) {
        // eslint-disable-next-line no-await-in-loop
        (await versFilSaufRelations(id))?.emit('presence:update', { conversationId: id, organizationIds: socket.data.organizationIds });
      }
    });

    socket.on('disconnect', (reason) => {
      // Sans identifiant d'utilisateur (journaux sans PII ni identifiant, point 2C) : motif seul.
      logger.debug?.(`[realtime] déconnexion (${reason})`);
    });

    const conversationIds = await loadConversationRooms(organizationIds).catch(() => []);
    conversationIds.forEach((id) => {
      socket.join(roomForConversation(id));
      socket.data.conversationIds.add(id);
    });

    // Présence : les interlocuteurs déjà connectés voient « En ligne » (sauf PR).
    for (const id of conversationIds) {
      // eslint-disable-next-line no-await-in-loop
      (await versFilSaufRelations(id))?.emit('presence:update', { conversationId: id, organizationIds });
    }

    socket.emit('ready', {
      userId,
      organizations: organizationIds,
      conversations: conversationIds.length,
      at: new Date().toISOString(),
    });
  });

  setIo(io);

  /*
   * Filet de révocation (W11/W12) : relit périodiquement les droits des sockets
   * de CETTE instance. Couvre les modifications hors API et les autres instances
   * (aucun adaptateur partagé) ; délai maximal = intervalle.
   */
  let filetEnCours = false;
  const minuterieFilet = setInterval(async () => {
    if (filetEnCours) return;
    filetEnCours = true;
    try {
      await passageFilet();
    } catch (error) {
      // Un filet qui échoue n'est plus un simple avertissement.
      journaliserEchecRealtime('filetRevocation', error, 'error');
    } finally {
      filetEnCours = false;
    }
  }, intervalleFiletMs);
  minuterieFilet.unref?.();
  const fermer = io.close.bind(io);
  io.close = (...args) => {
    clearInterval(minuterieFilet);
    return fermer(...args);
  };
  logger.info(`[realtime] Socket.IO actif sur le chemin /realtime (${realtimeStats().connections} connexion(s))`);

  return io;
};

export { realtimeStats };
