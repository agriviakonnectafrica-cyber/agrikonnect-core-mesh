import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  CANAL_APPELS,
  CANAL_MESSAGES,
  CATEGORIE_APPEL_ENTRANT,
  canalPourDonnees,
  configurerCanaux,
  definitionsCanaux,
  SON_SYSTEME,
} from '../src/services/canauxNotifications.ts';
import { actionSonnerie, creerSonnerie, delaiExpiration, MARGE_EXPIRATION_MS, VIBRATION_SONNERIE, type PiloteSonnerie } from '../src/features/calls/sonnerie.ts';

/** Valeurs réelles d'expo-notifications (AndroidImportance / AndroidNotificationVisibility). */
const ENUMS = {
  AndroidImportance: { HIGH: 4, MAX: 5 },
  AndroidNotificationVisibility: { PUBLIC: 1, PRIVATE: 0 },
};

describe('canaux Android — configuration', () => {
  const [messages, appels] = definitionsCanaux(ENUMS);

  it('agrikonnect-messages : importance HAUTE, son système (clé sound absente), vibration [0,250,250,250]', () => {
    assert.equal(messages.id, 'agrikonnect-messages');
    assert.equal(messages.config.importance, ENUMS.AndroidImportance.HIGH);
    assert.equal('sound' in messages.config, false, 'son système : clé absente');
    assert.equal(messages.config.enableVibrate, true);
    assert.deepEqual(messages.config.vibrationPattern, [0, 250, 250, 250]);
    assert.equal(messages.config.bypassDnd, false);
  });

  it('agrikonnect-calls : importance MAX, écran verrouillé PUBLIC, Ne pas déranger traversé', () => {
    assert.equal(appels.id, 'agrikonnect-calls');
    assert.equal(appels.config.importance, ENUMS.AndroidImportance.MAX);
    assert.equal('sound' in appels.config, false, 'son système : clé absente');
    assert.equal(appels.config.enableVibrate, true);
    assert.deepEqual(appels.config.vibrationPattern, [0, 500, 300, 500, 300, 500]);
    assert.equal(appels.config.lockscreenVisibility, ENUMS.AndroidNotificationVisibility.PUBLIC);
    assert.equal(appels.config.bypassDnd, true);
  });

  it('configurerCanaux crée les deux canaux sur Android et la catégorie incoming-call', async () => {
    const canaux: string[] = [];
    const categories: string[] = [];
    const faux = {
      ...ENUMS,
      setNotificationChannelAsync: async (id: string) => { canaux.push(id); },
      setNotificationCategoryAsync: async (id: string) => { categories.push(id); },
    };
    await configurerCanaux(faux, 'android');
    assert.deepEqual(canaux, [CANAL_MESSAGES, CANAL_APPELS]);
    assert.deepEqual(categories, [CATEGORIE_APPEL_ENTRANT]);

    canaux.length = 0;
    await configurerCanaux(faux, 'ios');
    assert.deepEqual(canaux, [], 'pas de canal hors Android');
  });

  it('un échec de création est signalé, jamais levé', async () => {
    const erreurs: unknown[] = [];
    await configurerCanaux({ ...ENUMS, setNotificationChannelAsync: async () => { throw new Error('module'); } }, 'android', (e) => erreurs.push(e));
    assert.equal(erreurs.length, 1);
  });

  it('canal d’une notification locale selon les données du push', () => {
    assert.equal(canalPourDonnees({ channelId: 'agrikonnect-calls' }), CANAL_APPELS);
    assert.equal(canalPourDonnees({ genre: 'APPEL_ENTRANT' }), CANAL_APPELS);
    assert.equal(canalPourDonnees({ type: 'CONTACT_MESSAGE_NEW' }), CANAL_MESSAGES);
    assert.equal(canalPourDonnees({ channelId: 'inconnu' }), CANAL_MESSAGES, 'identifiant inconnu → canal messages');
    assert.equal(canalPourDonnees(undefined), CANAL_MESSAGES);
  });

  it('identifiants identiques au backend (push.js)', () => {
    const backend = readFileSync(new URL('../../../backend/src/integrations/push.js', import.meta.url), 'utf8');
    assert.match(backend, /CANAL_ANDROID_MESSAGES = 'agrikonnect-messages'/);
    assert.match(backend, /CANAL_ANDROID_APPELS = 'agrikonnect-calls'/);
    assert.match(backend, /CATEGORIE_APPEL_ENTRANT = 'incoming-call'/);
  });
});

describe('sonnerie d’appel au premier plan', () => {
  const journal = () => {
    const evenements: string[] = [];
    const pilote: PiloteSonnerie = {
      jouerEnBoucle: () => evenements.push('son'),
      couperSon: () => evenements.push('stop-son'),
      vibrer: (motif, repeter) => evenements.push(`vibre:${motif.join(',')}:${repeter}`),
      arreterVibration: () => evenements.push('stop-vibre'),
    };
    return { evenements, pilote };
  };

  it('démarre son en boucle + vibration répétée, une seule fois', () => {
    const { evenements, pilote } = journal();
    const sonnerie = creerSonnerie(pilote);
    sonnerie.demarrer();
    sonnerie.demarrer();
    assert.deepEqual(evenements, [`vibre:${VIBRATION_SONNERIE.join(',')}:true`, 'son']);
    assert.equal(sonnerie.active, true);
  });

  it('arrêt : son ET vibration coupés', () => {
    const { evenements, pilote } = journal();
    const sonnerie = creerSonnerie(pilote);
    sonnerie.demarrer();
    sonnerie.arreter();
    assert.deepEqual(evenements.slice(-2), ['stop-son', 'stop-vibre']);
    assert.equal(sonnerie.active, false);
  });

  it('lecteur audio en échec : la vibration démarre et l’arrêt reste possible', () => {
    const { evenements, pilote } = journal();
    const sonnerie = creerSonnerie({ ...pilote, jouerEnBoucle: () => { throw new Error('audio'); }, couperSon: () => { throw new Error('audio'); } });
    sonnerie.demarrer();
    sonnerie.arreter();
    assert.deepEqual(evenements, [`vibre:${VIBRATION_SONNERIE.join(',')}:true`, 'stop-vibre']);
  });

  it('transitions : sonne en « incoming », s’arrête à la réponse, au refus, à la fin, en erreur', () => {
    assert.equal(actionSonnerie('idle', 'incoming'), 'demarrer');
    assert.equal(actionSonnerie('incoming', 'incoming'), null, 'mise à jour serveur pendant la sonnerie');
    assert.equal(actionSonnerie('incoming', 'connecting'), 'arreter', 'réponse');
    assert.equal(actionSonnerie('incoming', 'ended'), 'arreter', 'refus, annulation ou appel manqué (expireRinging)');
    assert.equal(actionSonnerie('incoming', 'error'), 'arreter');
    assert.equal(actionSonnerie('outgoing', 'in_call'), null, 'l’appelant n’entend pas la sonnerie entrante');
  });

  it('expiration locale = ringExpiresAt + marge ; jamais négative ; date invalide ignorée', () => {
    const maintenant = Date.parse('2026-12-03T10:00:00.000Z');
    assert.equal(delaiExpiration('2026-12-03T10:00:30.000Z', maintenant), 30_000 + MARGE_EXPIRATION_MS);
    assert.equal(delaiExpiration('2026-12-03T09:00:00.000Z', maintenant), 0);
    assert.equal(delaiExpiration('pas-une-date', maintenant), null);
    assert.equal(delaiExpiration(null, maintenant), null);
  });

  it('useCalls n’appelle plus Vibration directement : tout passe par la sonnerie', () => {
    const source = readFileSync(new URL('../src/features/calls/useCalls.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /Vibration\./);
    for (const action of ['async accepter(', 'async refuser(', 'arreter() {', 'fermer() {']) {
      const corps = source.slice(source.indexOf(action));
      assert.ok(source.includes(action), action);
      assert.match(corps.slice(0, 400), /arreterSonnerie\(\)/, `${action} coupe la sonnerie`);
    }
  });
});

describe('permissions Android du build push', () => {
  it('VIBRATE, WAKE_LOCK, USE_FULL_SCREEN_INTENT, POST_NOTIFICATIONS ; google-services.json pris dans GOOGLE_SERVICES_JSON', async () => {
    process.env.EXPO_PUBLIC_PUSH = 'true';
    process.env.GOOGLE_SERVICES_JSON = '/eas/fichiers/google-services.json';
    process.env.GOOGLE_SERVICE_INFO_PLIST = '/eas/fichiers/GoogleService-Info.plist';
    try {
      const { default: configurer } = await import('../app.config.ts');
      const config = configurer({ config: { name: 'AgriKonnect', slug: 'agrikonnect', android: { permissions: [] } } } as never);
      const permissions = config.android?.permissions ?? [];
      for (const p of ['VIBRATE', 'WAKE_LOCK', 'USE_FULL_SCREEN_INTENT', 'POST_NOTIFICATIONS']) {
        assert.ok(permissions.includes(`android.permission.${p}`), p);
      }
      assert.equal(config.android?.googleServicesFile, '/eas/fichiers/google-services.json');
    } finally {
      delete process.env.EXPO_PUBLIC_PUSH;
      delete process.env.GOOGLE_SERVICES_JSON;
      delete process.env.GOOGLE_SERVICE_INFO_PLIST;
    }
  });
});

describe('son des notifications — aucun fichier « default » cherché', () => {
  it('notifications locales : son système (true), jamais la chaîne « default »', () => {
    assert.equal(SON_SYSTEME, true);
    for (const f of ['../src/services/pushBackground.ts', '../src/services/pushNotifications.ts', '../src/services/canauxNotifications.ts']) {
      // Commentaires retirés : seule l'instruction compte (le commentaire d'en-tête cite l'ancienne valeur).
      const code = readFileSync(new URL(f, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
      assert.doesNotMatch(code, /sound:\s*'default'/, f);
    }
  });
});
