// CORE-MESH-PREPROD-FINISH-001, point 1 : aucun nom de variable serveur, de clé
// ou de jeton n'est montré à l'utilisateur (parité avec le Mobile).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { estMessageTechnique, messagePourUtilisateur } from '../src/lib/message-utilisateur';
import { uiEn } from '../src/i18n/ui.en';
import { uiFr } from '../src/i18n/ui.fr';

const RACINE = path.resolve(__dirname, '..');
const REPLI = 'Ce service est momentanément indisponible. Réessayez plus tard.';

/** Toutes les chaînes d'un catalogue imbriqué. */
const chaines = (o: unknown): string[] =>
  typeof o === 'string' ? [o] : o && typeof o === 'object' ? Object.values(o).flatMap(chaines) : [];

describe('Messages d’erreur montrés à l’utilisateur', () => {
  it('remplace un message serveur qui contient un nom de variable ou de clé', () => {
    for (const recu of [
      'Stockage des médias indisponible (SUPABASE_SERVICE_ROLE_KEY absente)',
      'LIVEKIT_API_SECRET manquant',
      'VITE_API_BASE_URL non défini',
    ]) {
      expect(estMessageTechnique(recu)).toBe(true);
      expect(messagePourUtilisateur(recu, REPLI)).toBe(REPLI);
    }
  });

  it('une valeur métier (APNS_VOIP, canal push d’appel) n’est pas un nom technique ; une vraie variable APNS_ l’est', () => {
    expect(estMessageTechnique('APNS_VOIP')).toBe(false);
    expect(estMessageTechnique('appareil APNS_VOIP enregistré')).toBe(false);
    expect(estMessageTechnique('APNS_KEY_ID absente')).toBe(true);
    expect(estMessageTechnique('APNS_VOIP sans APNS_PRIVATE_KEY')).toBe(true);
  });

  it('garde un message propre, et donne le repli si le message est vide', () => {
    expect(messagePourUtilisateur('Conversation archivée', REPLI)).toBe('Conversation archivée');
    expect(messagePourUtilisateur('Rôle SUPER_ADMIN requis', REPLI)).toBe('Rôle SUPER_ADMIN requis');
    expect(messagePourUtilisateur('', REPLI)).toBe(REPLI);
  });

  it('le client HTTP passe tout message serveur par le filtre', () => {
    const http = readFileSync(path.join(RACINE, 'src/services/http.ts'), 'utf8');
    expect(http).toMatch(/messagePourUtilisateur\(body\.message \?\? error\.message, tr\('errors\.serviceUnavailable'\)\)/);
  });

  it('aucun texte des catalogues ne contient un nom de variable serveur ou de clé', () => {
    const fuites = [...chaines(uiFr), ...chaines(uiEn)].filter(estMessageTechnique);
    for (const langue of ['fr', 'en']) {
      const source = readFileSync(path.join(RACINE, `src/i18n/${langue}.ts`), 'utf8');
      expect(source).toContain('serviceUnavailable:');
      fuites.push(...source.split('\n').filter(estMessageTechnique));
    }
    expect(fuites).toEqual([]);
  });

  it('aucune chaîne littérale des écrans ne nomme une variable serveur', () => {
    const lister = (d: string): string[] => readdirSync(d).flatMap((n) => {
      const c = path.join(d, n);
      return statSync(c).isDirectory() ? lister(c) : /\.tsx?$/.test(n) ? [c] : [];
    });
    const fuites: string[] = [];
    for (const f of ['src/pages', 'src/components', 'src/features'].map((d) => path.join(RACINE, d)).flatMap(lister)) {
      const sansCommentaires = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      for (const m of sansCommentaires.matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)) {
        if (estMessageTechnique(m[2])) fuites.push(`${path.relative(RACINE, f)} : ${m[2]}`);
      }
    }
    expect(fuites).toEqual([]);
  });
});
