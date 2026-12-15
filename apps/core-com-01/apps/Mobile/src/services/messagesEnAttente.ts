import { useEffect, useState } from 'react';

import { localDb } from '@/db/database';
import type { LocalMessage } from '@/db/models';
import { offlineSyncEngine } from '@/services/OfflineSyncEngine';

/**
 * Messages gardés sur le téléphone et pas encore acceptés par le serveur
 * (file SQLite de l'OfflineSyncEngine). Relu à chaque changement de la base
 * locale ; `roomId` restreint à un fil.
 */
export function useMessagesEnAttente(roomId?: string): LocalMessage[] {
  const [messages, setMessages] = useState<LocalMessage[]>([]);
  useEffect(() => {
    let actif = true;
    const relire = () => {
      void localDb.getUnsentMessages().then((liste) => {
        if (actif) setMessages(roomId ? liste.filter((m) => m.room_id === roomId) : liste);
      }).catch(() => {});
    };
    relire();
    const desabonner = localDb.subscribe(relire);
    return () => {
      actif = false;
      desabonner();
    };
  }, [roomId]);
  return messages;
}

/** Bilan affichable : en attente (dont envoi de média) et en échec. */
export const resumeMessages = (messages: readonly LocalMessage[]) => ({
  enAttente: messages.filter((m) => m.sync_status === 'PENDING' || m.sync_status === 'UPLOADING').length,
  echecs: messages.filter((m) => m.sync_status === 'FAILED').length,
});

/** « Renvoyer » : remet le message en tête de file et relance la synchronisation. */
export async function renvoyerMessage(localTempId: string): Promise<void> {
  await localDb.retryNow(localTempId);
  await offlineSyncEngine.triggerSync();
}
