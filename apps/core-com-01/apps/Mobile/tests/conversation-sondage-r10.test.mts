import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  doitSonderConversation,
  INTERVALLE_SONDAGE_CONVERSATION_MS,
} from '../src/features/messaging/conversation/sondage.ts';

/**
 * Audit R10 (Lot C, Phase 2 V1) — conversation Mobile ouverte sans temps réel :
 * un message entrant doit apparaître en 5 s au plus, sans quitter l'écran.
 */
describe('R10 — décision d’interrogation de la conversation ouverte', () => {
  it('table de vérité complète (temps réel × état de l’application × requête en cours)', () => {
    const etats = ['active', 'background', 'inactive', 'unknown', null, undefined];
    for (const tempsReelConnecte of [true, false]) {
      for (const etatApplication of etats) {
        for (const requeteEnCours of [true, false]) {
          const attendu = !tempsReelConnecte && etatApplication === 'active' && !requeteEnCours;
          assert.equal(
            doitSonderConversation({ tempsReelConnecte, etatApplication, requeteEnCours }),
            attendu,
            JSON.stringify({ tempsReelConnecte, etatApplication, requeteEnCours }),
          );
        }
      }
    }
  });

  it('cas de production (DM-5) : temps réel absent, premier plan, aucune requête → on interroge', () => {
    assert.equal(doitSonderConversation({ tempsReelConnecte: false, etatApplication: 'active', requeteEnCours: false }), true);
  });

  it('temps réel connecté : les événements suffisent, aucune interrogation', () => {
    assert.equal(doitSonderConversation({ tempsReelConnecte: true, etatApplication: 'active', requeteEnCours: false }), false);
  });

  it('arrière-plan : aucune interrogation (batterie, données)', () => {
    assert.equal(doitSonderConversation({ tempsReelConnecte: false, etatApplication: 'background', requeteEnCours: false }), false);
  });

  it('cadence : 5 s au plus, alignée sur le Web', () => {
    assert.equal(INTERVALLE_SONDAGE_CONVERSATION_MS, 5_000);
  });

  it('useConversation branche l’interrogation : minuterie, page serveur, nettoyage', () => {
    const source = readFileSync(new URL('../src/features/messaging/conversation/useConversation.ts', import.meta.url), 'utf8');
    assert.match(source, /import \{ doitSonderConversation, INTERVALLE_SONDAGE_CONVERSATION_MS \} from '\.\/sondage';/);
    assert.match(source, /tempsReelConnecte: realtime\.connected/);
    assert.match(source, /etatApplication: AppState\.currentState/);
    assert.match(source, /tirerPageServeur\(conversationId\)/);
    assert.match(source, /\}, INTERVALLE_SONDAGE_CONVERSATION_MS\);\s*return \(\) => clearInterval\(minuterie\);/);
  });
});
