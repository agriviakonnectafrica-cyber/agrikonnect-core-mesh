/**
 * Garde-fou COMP-05-ANDROID-DEVBUILD-VERIFICATION-001 : la file d'envoi des
 * messages est UNIQUEMENT celle du moteur partagé @agrikonnect/offline-core
 * (table SQLite `sync_operations`, clé localTempId = clientOpId).
 *
 * L'ancienne file `outbox_queue`, héritée du dossier d'origine
 * « message-appel-ofline, push », ne doit plus être créée, lue ni écrite.
 * Ce test échoue si elle réapparaît dans le schéma ou dans une requête SQL.
 *
 * Décision du fondateur (2026-12-16) : la file d'écritures dormante
 * (ecrituresHorsLigne / fileEcritures), la file des statuts (status_outbox,
 * statutsHorsLigne) et le cache des statuts sont SUPPRIMÉS. Toute écriture
 * hors ligne passe exclusivement par `sync_operations`. Les anciennes tables
 * locales sont détruites à l'ouverture sur un appareil déjà installé.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';

import { CREATE_TABLES_SQL } from '../src/db/schema.ts';

/** Retire les commentaires `//` et `/* … *\/` : seules les instructions comptent. */
const sansCommentaires = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const lire = (chemin: string): string => sansCommentaires(readFileSync(new URL(chemin, import.meta.url), 'utf8'));

describe('File des messages : moteur unique seulement', () => {
  it('le schéma crée sync_operations et aucune autre file ni cache de statuts', () => {
    const schema = CREATE_TABLES_SQL.join('\n');
    assert.match(schema, /CREATE TABLE IF NOT EXISTS sync_operations/);
    for (const table of ['outbox_queue', 'status_outbox', 'status_cache']) {
      // Plus jamais créée…
      assert.doesNotMatch(schema, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}\\b`), table);
      // …et détruite sur les installations existantes.
      assert.match(schema, new RegExp(`DROP TABLE IF EXISTS ${table};`), table);
    }
    assert.doesNotMatch(schema, /idx_status_outbox/);
  });

  it('les fichiers des files dormantes et des statuts sont supprimés', () => {
    for (const fichier of [
      '../src/services/ecrituresHorsLigne.ts',
      '../src/services/fileEcritures.ts',
      '../src/services/statutsHorsLigne.ts',
      '../src/app/status',
      '../src/features/status',
      '../src/app/notifications/sms-consent.tsx',
    ]) {
      assert.equal(existsSync(new URL(fichier, import.meta.url)), false, fichier);
    }
  });

  it('aucun code applicatif ne référence une file supprimée ni le SMS', () => {
    // Parcours récursif de src/ (fichiers .ts et .tsx), commentaires retirés.
    const sources: string[] = [];
    const parcourir = (dossier: URL) => {
      for (const nom of readdirSync(dossier)) {
        const url = new URL(nom, dossier);
        if (statSync(url).isDirectory()) parcourir(new URL(`${nom}/`, dossier));
        else if (/\.tsx?$/.test(nom) && !/^ui\.(fr|en)\.ts$/.test(nom)) sources.push(url.href);
      }
    };
    parcourir(new URL('../src/', import.meta.url));
    const interdit = /ecrituresHorsLigne|fileEcritures|statutsHorsLigne|status_outbox|StatusOutbox|enqueueStatus|rejouerEcritures|smsApi|'\/sms|'\/statuses|'SMS'/;
    for (const source of sources) {
      const code = sansCommentaires(readFileSync(new URL(source), 'utf8'));
      // Seules les lignes DROP du schéma peuvent nommer status_outbox.
      const utile = source.endsWith('/db/schema.ts') ? code.replace(/DROP TABLE IF EXISTS \w+;/g, '') : code;
      assert.doesNotMatch(utile, interdit, source);
    }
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
