import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { estMessageTechnique, messagePourUtilisateur } from '../src/lib/message-utilisateur.ts';

/**
 * CORE-MESH-PREPROD-FINISH-001, point 1 : aucun nom de variable serveur, de clé
 * ou de jeton n'est montré à l'utilisateur (RCA : note vocale affichant
 * « SUPABASE_SERVICE_ROLE_KEY absente »).
 */
const RACINE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPLI = 'Ce service est momentanément indisponible. Réessayez plus tard.';

describe('Messages d’erreur montrés à l’utilisateur', () => {
  it('remplace un message serveur qui contient un nom de variable ou de clé', () => {
    for (const recu of [
      'Stockage des médias indisponible (SUPABASE_SERVICE_ROLE_KEY absente)',
      'LIVEKIT_API_SECRET manquant',
      'DATABASE_URL invalide',
      'clé service_role absente',
    ]) {
      assert.equal(estMessageTechnique(recu), true, recu);
      assert.equal(messagePourUtilisateur(recu, REPLI), REPLI);
    }
  });

  it('une valeur métier (APNS_VOIP, canal push d’appel) n’est pas un nom technique ; une vraie variable APNS_ l’est', () => {
    assert.equal(estMessageTechnique('APNS_VOIP'), false);
    assert.equal(estMessageTechnique('appareil APNS_VOIP enregistré'), false);
    assert.equal(estMessageTechnique('APNS_KEY_ID absente'), true);
    assert.equal(estMessageTechnique('APNS_VOIP sans APNS_PRIVATE_KEY'), true);
  });

  it('garde un message serveur propre, et donne le repli si le message est vide', () => {
    assert.equal(
      messagePourUtilisateur('Envoi de fichiers momentanément indisponible, réessaie plus tard', REPLI),
      'Envoi de fichiers momentanément indisponible, réessaie plus tard',
    );
    assert.equal(messagePourUtilisateur('Rôle SUPER_ADMIN requis', REPLI), 'Rôle SUPER_ADMIN requis');
    assert.equal(messagePourUtilisateur('', REPLI), REPLI);
    assert.equal(messagePourUtilisateur(undefined, REPLI), REPLI);
  });

  it('le client HTTP passe tout message serveur par le filtre', () => {
    const http = readFileSync(path.join(RACINE, 'src/services/api/http.ts'), 'utf8');
    assert.match(http, /messagePourUtilisateur\(body\.message \?\? error\.message, tr\('errors\.serviceUnavailable'\)\)/);
  });

  it('le message neutre existe en français et en anglais, sans nom technique', async () => {
    for (const langue of ['fr', 'en']) {
      const source = readFileSync(path.join(RACINE, `src/i18n/${langue}.ts`), 'utf8');
      const ligne = source.split('\n').find((l) => l.trim().startsWith('serviceUnavailable:'));
      assert.ok(ligne, `errors.serviceUnavailable absent (${langue})`);
      assert.equal(estMessageTechnique(ligne), false);
    }
  });

  it('aucun texte des catalogues de traduction ne contient un nom de variable serveur ou de clé', () => {
    const fichiers = readdirSync(path.join(RACINE, 'src/i18n'))
      .filter((n) => /^(fr|en|ui\.fr|ui\.en)\.ts$/.test(n))
      .map((n) => path.join(RACINE, 'src/i18n', n));
    assert.equal(fichiers.length, 4);
    const fuites: string[] = [];
    for (const f of fichiers) {
      readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
        if (estMessageTechnique(l)) fuites.push(`${path.basename(f)}:${i + 1}`);
      });
    }
    assert.deepEqual(fuites, []);
  });

  it('aucune chaîne littérale affichée par les écrans ne nomme une variable serveur', () => {
    // Écrans et composants : les textes visibles ne doivent jamais citer une variable.
    const dossiers = ['src/app', 'src/components', 'src/features'].map((d) => path.join(RACINE, d));
    const lister = (d: string): string[] => readdirSync(d).flatMap((n) => {
      const c = path.join(d, n);
      return statSync(c).isDirectory() ? lister(c) : /\.tsx?$/.test(n) ? [c] : [];
    });
    const fuites: string[] = [];
    for (const f of dossiers.flatMap(lister)) {
      const sansCommentaires = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      for (const m of sansCommentaires.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)) {
        // Une lecture de configuration (process.env.X) n'est pas un texte affiché.
        if (estMessageTechnique(m[2]) && !/^process\.env/.test(m[2])) fuites.push(`${path.relative(RACINE, f)} : ${m[2]}`);
      }
    }
    assert.deepEqual(fuites, []);
  });
});
