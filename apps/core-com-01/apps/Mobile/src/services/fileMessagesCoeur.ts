/**
 * File d'envoi des messages hors ligne — branchée sur le moteur UNIQUE
 * `@agrikonnect/offline-core` (le même que le Web et que les autres versions).
 *
 * Avant : une file FIFO propre à l'application (outbox_queue + boucle maison).
 * Maintenant : le moteur partagé `SyncEngine` gère états, reprise après
 * coupure, réessais et conflits ; ce module ne fournit que les deux pièces
 * propres à la plateforme mobile :
 *  - un MAGASIN d'opérations (persistance injectée : SQLite en vrai, mémoire en test) ;
 *  - un TRANSPORT HTTP vers `POST /messaging/conversations/:id/messages`.
 *
 * Règle d'identité : `opId = localTempId`. L'identifiant local du message est
 * l'identifiant d'opération client (clientOpId) ; le serveur le journalise dans
 * `core_offline_sync` et dédoublonne un renvoi (DUPLICATE, jamais un doublon).
 *
 * Ce fichier ne dépend d'aucun module React Native : il est testé tel quel
 * par `node --test` (tests/file-messages-coeur.test.mts).
 */
import {
  SyncEngine,
  buildOperation,
  newOpId,
  type ConflictEntry,
  type Operation,
  type ServerOutcome,
  type SyncStore,
  type SyncTransport,
  type WireOperation,
} from '@agrikonnect/offline-core';

/** Entité du contrat partagé (identique au registre serveur). */
export const ENTITE_MESSAGE = 'comm.message';

/** Nouvel identifiant local de message = identifiant d'opération client (UUID). */
export const nouvelIdentifiantLocal = (): string => newOpId();

/** Persistance minimale des opérations (une ligne par opération). */
export interface PersistanceOperations {
  lire(opId: string): Promise<Operation | null>;
  ecrire(op: Operation): Promise<void>;
  toutes(): Promise<Operation[]>;
}

/** Effets sur l'affichage local (table `messages`) déclenchés par le moteur. */
export interface EffetsLocaux {
  /** Échec temporaire : le message passe « en échec », réessai planifié. */
  echecTemporaire(localTempId: string, tentatives: number, message: string): Promise<void>;
  /** Refus définitif du serveur : le message reste en échec, sans réessai. */
  refusDefinitif(localTempId: string, motif: string): Promise<void>;
}

/** États encore à traiter par le moteur (voir offline-core/operation.js). */
const A_TRAITER = new Set(['LOCAL_ONLY', 'PENDING_SYNC', 'SYNCING', 'SYNC_FAILED']);

/**
 * Magasin conforme à l'interface `SyncStore` du moteur.
 * Le tirage des messages reste le delta `/messaging/sync` de l'application :
 * le moteur n'a donc ni enregistrement serveur à appliquer ni curseur.
 */
export function creerMagasinMessages(persistance: PersistanceOperations, effets: EffetsLocaux): SyncStore {
  return {
    async listPending() {
      return (await persistance.toutes()).filter((op) => A_TRAITER.has(op.state));
    },
    async put(op) {
      await persistance.ecrire(op);
      if (op.state === 'SYNC_FAILED' && op.lastError) {
        await effets.echecTemporaire(op.opId, op.attempts, op.lastError.message);
      }
    },
    get: (opId) => persistance.lire(opId),
    all: () => persistance.toutes(),
    async applyServerRecord() { /* tirage géré par le delta /messaging/sync */ },
    async recordConflict(entree: ConflictEntry) {
      await effets.refusDefinitif(entree.opId, entree.reason);
    },
    async markSynced(opId, serverVersion, syncedAt) {
      const op = await persistance.lire(opId);
      if (!op) return;
      await persistance.ecrire({ ...op, state: 'SYNCED', serverVersion, syncedAt, lastError: null });
    },
    async setCursor() { /* sans objet : voir applyServerRecord */ },
    async getCursor() { return null; },
    async stats() {
      const ops = await persistance.toutes();
      const compte = (etat: string) => ops.filter((o) => o.state === etat).length;
      return {
        pending: ops.filter((o) => A_TRAITER.has(o.state) && o.state !== 'SYNC_FAILED').length,
        synced: compte('SYNCED'),
        failed: compte('SYNC_FAILED'),
        conflicts: compte('CONFLICT'),
      };
    },
  };
}

/** Réponse HTTP minimale attendue du client API de l'application. */
export interface ReponseMessage { id: string; createdAt?: string }

/** Erreur HTTP minimale : `status` 0 = réseau (mode avion, délai dépassé). */
export interface ErreurHttp { status?: number; message?: string; code?: string | null }

/**
 * Motif de refus DÉFINITIF pour un statut HTTP, null pour une panne à retenter.
 * Mêmes catégories que le serveur (backend/src/ports/offlineSyncPort.js).
 * 401 n'est pas définitif : le client rafraîchit la session puis réessaie.
 * 408 et 429 sont des refus de charge : on réessaie.
 */
export function motifDeRefus(status: number | undefined): string | null {
  if (!status || status >= 500 || status === 401 || status === 408 || status === 429) return null;
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT_STATE';
  if (status >= 400) return 'INVALID_PAYLOAD';
  return null;
}

/**
 * Transport conforme à `SyncTransport` : une opération = un envoi REST.
 * `surAccuse` reçoit l'identifiant serveur (mise à jour de l'affichage local).
 * Une panne réseau ou serveur est LEVÉE (le moteur la compte et réessaie) ;
 * un refus définitif est renvoyé en REJECTED (le moteur l'archive en conflit).
 */
export function creerTransportMessages(deps: {
  poster: (conversationId: string, corps: { localTempId: string; body: string; attachments: string[] }) => Promise<ReponseMessage>;
  surAccuse: (localTempId: string, serverId: string, horodatage: number) => Promise<void>;
}): SyncTransport {
  return {
    async push(operations: WireOperation[]) {
      const resultats: ServerOutcome[] = [];
      for (const op of operations) {
        const charge = op.payload as { conversation_id: string; body?: string; attachments?: string[] };
        try {
          const reponse = await deps.poster(charge.conversation_id, {
            localTempId: op.op_id,
            body: charge.body ?? '',
            attachments: charge.attachments ?? [],
          });
          const horodatage = reponse.createdAt ? new Date(reponse.createdAt).getTime() : Date.now();
          await deps.surAccuse(op.op_id, reponse.id, horodatage);
          resultats.push({ status: 'APPLIED', server_version: reponse.id });
        } catch (erreur) {
          const motif = motifDeRefus((erreur as ErreurHttp)?.status);
          if (motif === null) throw erreur;
          resultats.push({ status: 'REJECTED', reason: motif });
        }
      }
      return { results: resultats };
    },
    async pull() {
      return {};
    },
  };
}

/** Opération d'envoi d'un message (contrôlée par le contrat AVANT stockage). */
export function operationMessage(entree: {
  localTempId: string;
  conversationId: string;
  body: string;
  attachments: string[];
  userId: string;
  deviceId?: string | null;
}): Operation {
  return buildOperation({
    opId: entree.localTempId,
    entity: ENTITE_MESSAGE,
    kind: 'create',
    entityId: entree.localTempId,
    payload: { conversation_id: entree.conversationId, body: entree.body, attachments: entree.attachments },
    userId: entree.userId,
    deviceId: entree.deviceId ?? null,
  });
}

/** Moteur de messages : construit une fois par application. */
export function creerMoteurMessages(deps: {
  persistance: PersistanceOperations;
  effets: EffetsLocaux;
  poster: Parameters<typeof creerTransportMessages>[0]['poster'];
  surAccuse: Parameters<typeof creerTransportMessages>[0]['surAccuse'];
  onEvent?: (e: { type: string; [cle: string]: unknown }) => void;
}) {
  const store = creerMagasinMessages(deps.persistance, deps.effets);
  const moteur = new SyncEngine({
    store,
    transport: creerTransportMessages({ poster: deps.poster, surAccuse: deps.surAccuse }),
    onEvent: deps.onEvent,
  });
  return {
    moteur,
    store,
    /**
     * Met un message en file (idempotent : une opération déjà connue n'est
     * jamais recréée, quel que soit son état — un message envoyé ne repart pas).
     */
    async enfiler(entree: Parameters<typeof operationMessage>[0]): Promise<Operation> {
      const existante = await store.get(entree.localTempId);
      if (existante) return existante;
      return moteur.enqueue(operationMessage(entree));
    },
    /** Passe d'envoi (le tirage reste le delta de l'application). */
    envoyer: () => moteur.sync(),
  };
}
