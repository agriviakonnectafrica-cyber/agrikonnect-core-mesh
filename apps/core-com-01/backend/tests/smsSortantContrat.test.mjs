/**
 * Q2-C — contrat SMS_OUTBOUND (CORE-COM-ADD-02) vérifié sur le schéma publié
 * et sur un puits de test : aucun SMS réel, aucun appel réseau.
 *   SO-1 l'exemple du contrat est accepté ; les 9 cas négatifs SMS sont rejetés ;
 *   SO-2 puits : la demande émise est conforme, clé d'idempotence = requestId,
 *        stable au rejeu ; aucune donnée du destinataire dans les journaux ;
 *   SO-3 sans transport défini : refus 503 explicite, rien n'est émis.
 */
import './helpers/pinTestEnv.mjs';

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { logger } from '../src/shared/http/logger.js';
import {
  demandeSmsSortantSchema, construireDemandeSmsSortant, creerPortSmsSortant, CODE_TRANSPORT_INDEFINI,
} from '../src/integrations/smsSortant.js';

const ici = path.dirname(fileURLToPath(import.meta.url));
const CONTRAT = path.resolve(ici, '../../../../contracts/CORE-COM-ADD-02');
const lire = (f) => JSON.parse(readFileSync(path.join(CONTRAT, f), 'utf8'));

test('SO-1 — exemple du contrat accepté ; tous les cas négatifs SMS rejetés', () => {
  assert.equal(demandeSmsSortantSchema.safeParse(lire('examples/outbound-sms-request.json')).success, true);
  const negatifs = lire('tests/negative-cases.json').cas.filter((c) => c.schema === 'outbound-sms-request.v1.schema.json');
  assert.ok(negatifs.length >= 9, `cas négatifs SMS trouvés : ${negatifs.length}`);
  for (const cas of negatifs) {
    assert.equal(demandeSmsSortantSchema.safeParse(cas.instance).success, false, `${cas.id} (${cas.description}) doit être rejeté`);
  }
});

test('SO-2 — puits de test : demande conforme, idempotence par requestId, journaux sans destinataire', async () => {
  const recus = [];
  const port = creerPortSmsSortant({ emettre: async (demande, options) => { recus.push({ demande, options }); return { accepted: true }; } });
  const champs = {
    organizationId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
    recipientRef: 'usr_destinataire01',
    templateCode: 'COMM_MISSED_CALL',
    templateVersion: 1,
    locale: 'fr',
    parameters: { callerRef: 'usr_appelant0001' },
  };
  await port.envoyer(champs);
  const { demande, options } = recus[0];
  assert.equal(demandeSmsSortantSchema.safeParse(demande).success, true);
  assert.equal(demande.integrationType, 'SMS_OUTBOUND');
  assert.equal(demande.sourceService, 'CORE-COM-01');
  assert.equal(options.idempotencyKey, demande.requestId);

  // Rejeu avec le même requestId : même clé (le puits dédoublonnera).
  await port.envoyer({ ...champs, requestId: demande.requestId });
  assert.equal(recus[1].options.idempotencyKey, demande.requestId);

  // Numéro ou texte libre : refus 422 local, rien n'est émis, valeur jamais renvoyée.
  for (const fautif of [{ ...champs, phone: '+243810000000' }, { ...champs, text: 'Bonjour' }, { ...champs, recipientRef: '+243810000000' }]) {
    // eslint-disable-next-line no-await-in-loop
    await assert.rejects(() => port.envoyer(fautif), (e) => e.status === 422 && !JSON.stringify(e.errors).includes('+243'));
  }
  assert.equal(recus.length, 2);

  // Puits en panne : journal sans destinataire ni paramètres.
  const lignes = [];
  const original = logger.warn;
  logger.warn = (...a) => lignes.push(JSON.stringify(a));
  try {
    const enPanne = creerPortSmsSortant({ emettre: async () => { throw Object.assign(new Error('usr_destinataire01'), { code: 'PANNE' }); } });
    await assert.rejects(() => enPanne.envoyer(champs));
  } finally {
    logger.warn = original;
  }
  const brut = lignes.join('\n');
  assert.equal(brut.includes('usr_destinataire01') || brut.includes('usr_appelant0001'), false);
});

test('SO-3 — transport COMP-06 non défini : refus 503 explicite', async () => {
  const port = creerPortSmsSortant();
  const lignes = [];
  const original = logger.warn;
  logger.warn = (...a) => lignes.push(a);
  try {
    await assert.rejects(
      () => port.envoyer({ organizationId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f', recipientRef: 'usr_banc0001', templateCode: 'COMM_MISSED_CALL', templateVersion: 1, locale: 'fr' }),
      (e) => e.status === 503 && e.code === CODE_TRANSPORT_INDEFINI,
    );
  } finally {
    logger.warn = original;
  }
  assert.equal(construireDemandeSmsSortant({ organizationId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f', recipientRef: 'usr_banc0001', templateCode: 'ABC', templateVersion: 1, locale: 'en' }).integrationType, 'SMS_OUTBOUND');
});
