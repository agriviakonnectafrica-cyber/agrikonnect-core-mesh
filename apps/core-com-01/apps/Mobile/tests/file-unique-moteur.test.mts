/**
 * Garde-fou COMP-05-ANDROID-DEVBUILD-VERIFICATION-001 : la file d'envoi des
 * messages est UNIQUEMENT celle du moteur partagé @agrikonnect/offline-core
 * (table SQLite `sync_operations`, clé localTempId = clientOpId).
 *
 * L'ancienne file `outbox_queue`, héritée du dossier d'origine
 * « message-appel-ofline, push », ne doit plus être créée, lue ni écrite.
 * Ce test échoue si elle réapparaît dans le schéma ou dans une requête SQL.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { CREATE_TABLES_SQL } from '../src/db/schema.ts';

/** Retire les commentaires `//` et `/* … *\/` : seules les instructions comptent. */
const sansCommentaires = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const lire = (chemin: string): string => sansCommentaires(readFileSync(new URL(chemin, import.meta.url), 'utf8'));

describe('File des messages : moteur unique seulement', () => {
  it('le schéma crée sync_operations et ne crée plus outbox_queue', () => {
    const schema = CREATE_TABLES_SQL.join('\n');
    assert.match(schema, /CREATE TABLE IF NOT EXISTS sync_operations/);
    assert.doesNotMatch(schema, /outbox_queue/);
  });

  it('aucune requête SQL ni code ne touche outbox_queue', () => {
    for (const fichier of ['../src/db/database.ts', '../src/services/OfflineSyncEngine.ts', '../src/db/models.ts']) {
      const code = lire(fichier);
      assert.doesNotMatch(code, /outbox_queue|memOutbox|OutboxQueueItem|getReadyOutboxItems|markOutboxRetry/, fichier);
    }
  });

  it("l'envoi optimiste n'écrit qu'un message local, la file est confiée au moteur", () => {
    const moteur = lire('../src/services/OfflineSyncEngine.ts');
    // Chaque chemin d'envoi passe par fileMessages.enfiler (moteur partagé).
    assert.ok((moteur.match(/fileMessages\.enfiler\(/g) ?? []).length >= 3);
    // Les réessais sont planifiés d'après les opérations du moteur.
    assert.match(moteur, /fileMessages\.store\.listPending\(\)/);
  });
});
