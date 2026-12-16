import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { appelsIndisponibles, messageAppelIndisponible, texteAppelsIndisponibles } from '../src/features/calls/indisponibilite.ts';

/**
 * Onglet Appels : un serveur qui coupe les appels (503 CALLS_UNAVAILABLE,
 * ou CALLS_DISABLED) donne un encart neutre avec « Réessayer » ; toute autre
 * erreur garde le bloc d'erreur standard (requestId pour le support).
 */
describe('Appels audio temporairement indisponibles', () => {
  it('reconnaît les codes serveur d’appels coupés, et eux seuls', () => {
    assert.equal(appelsIndisponibles({ status: 503, code: 'CALLS_UNAVAILABLE' }), true);
    assert.equal(appelsIndisponibles({ status: 403, code: 'CALLS_DISABLED' }), true);
    assert.equal(appelsIndisponibles({ status: 503, code: 'SERVICE_UNAVAILABLE' }), false);
    assert.equal(appelsIndisponibles({ status: 500 }), false);
    assert.equal(appelsIndisponibles(new Error('réseau')), false);
    assert.equal(appelsIndisponibles(null), false);
    assert.equal(appelsIndisponibles(undefined), false);
  });

  it('textes neutres en français et en anglais, avec « Réessayer »', () => {
    assert.deepEqual(texteAppelsIndisponibles('fr'), {
      titre: 'Les appels audio sont temporairement indisponibles',
      description: 'Vos discussions restent accessibles. Réessayez dans quelques instants.',
      action: 'Réessayer',
    });
    assert.equal(texteAppelsIndisponibles('en').action, 'Retry');
  });

  it('l’onglet Appels affiche l’encart (EmptyState + Réessayer) avant le bloc d’erreur générique', () => {
    const ecran = readFileSync(new URL('../src/app/messages/index.tsx', import.meta.url), 'utf8');
    const encart = ecran.indexOf('callsQuery.isError && appelsIndisponibles(callsQuery.error)');
    const generique = ecran.indexOf('<ErrorState error={callsQuery.error}');
    assert.ok(encart > 0, 'encart des appels indisponibles absent');
    assert.ok(generique > encart, 'le bloc d’erreur générique doit rester après l’encart');
    assert.match(ecran.slice(encart, generique), /onPress: \(\) => void callsQuery\.refetch\(\)/);
  });
});

describe('Alerte « Appel audio indisponible » : français clair, zéro code technique', () => {
  const CODES = /CALLS_ENABLED_FALSE|LIVEKIT_NOT_CONFIGURED|MODULE_DISABLED_BY_ADMIN|EXPO_PUBLIC|LiveKit|WebRTC|CALLS_/;
  const cas = [
    { expoGo: true, modulesNatifs: false, config: null },
    { expoGo: false, modulesNatifs: false, config: null },
    { expoGo: false, modulesNatifs: true, config: { enabled: false, reasons: ['CALLS_ENABLED_FALSE', 'LIVEKIT_NOT_CONFIGURED'] } },
    { expoGo: false, modulesNatifs: true, config: { enabled: false, reasons: ['MODULE_DISABLED_BY_ADMIN'] } },
    { expoGo: false, modulesNatifs: true, config: null },
  ];

  it('aucun message n’affiche un code serveur ni un nom technique', () => {
    for (const c of cas) {
      for (const langue of ['fr', 'en']) assert.doesNotMatch(messageAppelIndisponible(c, langue), CODES, JSON.stringify(c));
    }
  });

  it('serveur coupé : message neutre en français', () => {
    assert.equal(
      messageAppelIndisponible(cas[2], 'fr'),
      'Les appels audio sont momentanément indisponibles. Vos discussions restent accessibles ; réessayez un peu plus tard.',
    );
  });

  it('le bouton d’appel rapide n’affiche plus config.reasons', () => {
    const code = readFileSync(new URL('../src/features/messaging/conversation/useAppelRapide.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(code, /reasons/);
    assert.match(code, /messageAppelIndisponible\(/);
  });
});
