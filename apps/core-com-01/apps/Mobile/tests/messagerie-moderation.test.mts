import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  actionsPossibles,
  construireSignalement,
  discussionOuverte,
  libelleDiscussionFermee,
  libelleStatutDeclarant,
  MOTIFS_SIGNALEMENT,
  nomBloque,
  peutBloquer,
  peutSignaler,
  PRECISION_MAX,
} from '../src/features/messaging/moderation.ts';

/**
 * AG-02 (audit global V1) — signalement d'un message et archivage d'une
 * discussion depuis l'application Mobile, sur les routes serveur EXISTANTES.
 */
const lire = (chemin: string) => readFileSync(new URL(chemin, import.meta.url), 'utf8');

describe('AG-02 — règles partagées', () => {
  it('P-02 R-3 : six motifs normalisés, corps { reason, details? } ; « Autre motif » exige une précision', () => {
    assert.deepEqual(MOTIFS_SIGNALEMENT.map((m) => m.code), ['SPAM', 'HARASSMENT', 'FRAUD', 'INAPPROPRIATE_CONTENT', 'FALSE_INFORMATION', 'OTHER']);
    assert.deepEqual(construireSignalement('SPAM'), { reason: 'SPAM' });
    assert.equal(construireSignalement('OTHER'), null);
    assert.deepEqual(construireSignalement('OTHER', 'Usurpation'), { reason: 'OTHER', details: 'Usurpation' });
    assert.equal(construireSignalement('SPAM', 'x'.repeat(2000))?.details?.length, PRECISION_MAX);
    assert.equal(construireSignalement('FRAUDE' as never), null, 'aucun ancien code envoyé (D-5)');
  });

  it('P-02 : blocage d’un autre seulement ; DN-9 ; DN-8 ; actions § 4.6', () => {
    assert.equal(peutBloquer('b', 'a'), true);
    assert.equal(peutBloquer('a', 'a'), false);
    assert.equal(nomBloque({ firstName: '', lastName: null }, 'Utilisateur'), 'Utilisateur');
    assert.equal(libelleStatutDeclarant('ESCALATED', true), 'En cours d’examen');
    assert.deepEqual(actionsPossibles('OPEN', ['MODERATOR']), ['REVIEWING']);
    assert.deepEqual(actionsPossibles('ESCALATED', ['MODERATOR']), []);
  });

  it('signalement : seulement le message d’un autre, connu du serveur ; discussion fermée hors OPEN', () => {
    assert.equal(peutSignaler({ senderId: 'b', serverId: 'm1' }, 'a'), true);
    assert.equal(peutSignaler({ senderId: 'a', serverId: 'm1' }, 'a'), false);
    assert.equal(peutSignaler({ senderId: 'b', serverId: null }, 'a'), false);
    assert.equal(discussionOuverte('OPEN'), true);
    assert.equal(discussionOuverte('ARCHIVED'), false);
    assert.match(libelleDiscussionFermee('BLOCKED', true) ?? '', /modération/);
  });

  it('parité stricte avec le Web : même module, au commentaire d’en-tête près', () => {
    const sansEntete = (s: string) => s.replace(/copie identique : apps\/\w+\/src/, '');
    assert.equal(
      sansEntete(lire('../src/features/messaging/moderation.ts')),
      sansEntete(lire('../../web/src/features/messaging/moderation.ts')),
    );
  });
});

describe('AG-02 / P-02 — câblage de l’écran de discussion', () => {
  const ecran = lire('../src/features/messaging/conversation/EcranConversation.tsx');
  const bulle = lire('../src/features/messaging/conversation/components/ElementsFil.tsx');
  const feuille = lire('../src/features/messaging/conversation/components/FeuilleBlocage.tsx');

  it('appui long sur une bulle reçue → feuille d’actions ; aucun signalement vers une route non montée', () => {
    assert.match(bulle, /onLongPress=\{signalable \? signaler : undefined\}/);
    assert.match(bulle, /const signalable = !mien && Boolean\(serverId\)/);
    assert.match(ecran, /onSignaler=\{canWrite \? signaler : undefined\}/);
    assert.match(ecran, /<FeuilleBlocage/);
    assert.doesNotMatch(ecran + feuille, /reportMessage|\/report\b/);
  });

  it('archivage confirmé puis route existante ; saisie remplacée par une bannière si fermée', () => {
    assert.match(ecran, /messagingApi\.archive\(conversationId\)/);
    assert.match(ecran, /style: 'destructive', onPress: \(\) => archivage\.mutate\(\)/);
    assert.match(ecran, /bandeauFermee \?/);
  });

  it('P-02 : blocage individuel par \`POST /messaging/blocks\`, jamais par la route de modération des conversations', () => {
    assert.doesNotMatch(ecran + feuille, /messagingApi\.block\(/);
    assert.match(feuille, /blocksApi\.block\(senderId as string\)/);
    assert.match(feuille, /style: 'destructive', onPress: \(\) => blocage\.mutate\(\)/, 'blocage confirmé');
    assert.match(bulle, /onSignaler\?\.\(serverId, message\.content, message\.sender_id\)/);
  });

  it('P-02 : liste des bloqués sans en-tête d’organisation (ARB-01) ; aucune API de signalement', () => {
    const api = lire('../src/services/api/endpoints.ts');
    assert.match(api, /'\/messaging\/blocks', \{ params: cleanQuery\(params\), sansOrganisation: true \}/);
    assert.doesNotMatch(api, /\/reports\/me|reportMessage/);
    assert.match(lire('../src/services/api/http.ts'), /config\.sansOrganisation \? null : getActiveOrganizationId\(\)/);
  });
});
