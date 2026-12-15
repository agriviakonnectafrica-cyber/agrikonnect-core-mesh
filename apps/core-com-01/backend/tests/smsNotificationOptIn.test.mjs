/**
 * Canal SMS des notifications — OPT-IN et chemin gardé unique.
 *
 * Avant correctif : `notify` envoyait au numéro trouvé dans la charge utile
 * (`payload.phone`), sans consentement, sans numéro vérifié, sans silence ni
 * plafond. Désormais :
 *  - sans préférence SMS explicitement ACTIVÉE, aucun SMS n'est tenté ;
 *  - le numéro vient de l'ANNUAIRE de communication (projection de
 *    l'IdentityContext ; jamais de la charge utile, jamais d'une table V1) ;
 *  - l'envoi passe par `sendAlertSms` : numéro vérifié puis consentement.
 */
import './helpers/pinTestEnv.mjs';

import test from 'node:test';
import assert from 'node:assert/strict';

import { prisma } from '../src/config/prisma.js';
import { notify } from '../src/shared/events.js';
import { envoyerSmsNotification } from '../src/shared/smsNotification.js';
import { withFakePrisma } from './helpers/fakePrisma.mjs';

const USER = '44444444-4444-4444-8444-444444444444';
const ORG = 'org_sms_1';
const TELEPHONE = '+243810000001';

const base = (personne = {}) => ({
  commDirectoryUser: [{ userId: USER, firstName: 'A', lastName: 'B', locale: 'fr', phone: TELEPHONE, phoneVerifiedAt: null, status: 'ACTIVE', ...personne }],
  commDirectoryMembership: [{ userId: USER, organizationId: ORG, roles: ['FARMER'], permissions: [], status: 'ACTIVE' }],
  commDirectoryOrganization: [{ id: ORG, name: 'Org', active: true }],
  notification: [],
  notificationPreference: [],
  smsConsent: [],
  smsMessage: [],
});

/** Espionne les lectures du numéro dans l'annuaire : la marque d'une tentative SMS. */
const espionnerTentativesSms = () => {
  const tentatives = [];
  const original = prisma.commDirectoryUser.findUnique;
  prisma.commDirectoryUser.findUnique = (args) => {
    if (args?.select?.phone) tentatives.push(args);
    return original(args);
  };
  return tentatives;
};

test('SMS opt-in : sans préférence SMS activée, aucune tentative (même avec payload.phone)', async () => {
  const { fake, restore } = await withFakePrisma(prisma, base());
  try {
    const tentatives = espionnerTentativesSms();
    await notify({ userId: USER, type: 'message.received', title: 'Nouveau message', channels: ['IN_APP', 'SMS'], payload: { phone: '+243899999999' } });
    assert.equal(tentatives.length, 0, 'aucune lecture du numéro : aucun SMS tenté');
    assert.equal(fake._store.smsMessage.length, 0);
    assert.equal(fake._store.notification.filter((n) => n.channel === 'IN_APP' && n.userId === USER).length, 1, 'IN_APP inchangé');
    assert.equal(fake._store.notification.filter((n) => n.channel === 'SMS').length, 0, 'aucune notification SMS sans opt-in');
  } finally {
    restore();
  }
});

test('SMS opt-in : préférence explicitement activée ⇒ chemin gardé (numéro de l’annuaire)', async () => {
  const initial = base();
  initial.notificationPreference.push({ id: 'p1', userId: USER, type: 'message.received', channel: 'SMS', enabled: true });
  const { restore } = await withFakePrisma(prisma, initial);
  try {
    const tentatives = espionnerTentativesSms();
    await notify({ userId: USER, type: 'message.received', title: 'Nouveau message', channels: ['SMS'], sms: { organizationIds: [ORG] } });
    assert.ok(tentatives.length >= 1, 'le numéro est lu dans l’annuaire de communication');
    assert.ok(tentatives.every((a) => a.where?.userId === USER));
  } finally {
    restore();
  }
});

test('SMS : numéro non vérifié refusé, puis consentement exigé (sendAlertSms)', async () => {
  let monte = await withFakePrisma(prisma, base({ phoneVerifiedAt: null }));
  try {
    const r = await envoyerSmsNotification({ userId: USER, texte: 'Nouveau message', organizationIds: [ORG] });
    assert.equal(r.sent, false);
    assert.equal(r.skipReason, 'PHONE_UNVERIFIED');
  } finally {
    monte.restore();
  }

  monte = await withFakePrisma(prisma, base({ phoneVerifiedAt: new Date('2026-01-01T00:00:00Z') }));
  try {
    const r = await envoyerSmsNotification({ userId: USER, texte: 'Nouveau message', organizationIds: [ORG] });
    assert.equal(r.sent, false);
    assert.equal(r.skipReason, 'NO_CONSENT', 'aucun consentement enregistré');
    assert.equal(monte.fake._store.smsMessage.length, 0);
  } finally {
    monte.restore();
  }
});

test('SMS : sans numéro ou sans adhésion active, rien n’est envoyé et rien ne lève', async () => {
  let monte = await withFakePrisma(prisma, base({ phone: null }));
  try {
    assert.equal((await envoyerSmsNotification({ userId: USER, texte: 'x' })).skipReason, 'NO_PHONE');
  } finally {
    monte.restore();
  }
  const sansAdhesion = base();
  sansAdhesion.commDirectoryMembership = [];
  monte = await withFakePrisma(prisma, sansAdhesion);
  try {
    assert.equal((await envoyerSmsNotification({ userId: USER, texte: 'x' })).skipReason, 'NO_ORGANIZATION');
  } finally {
    monte.restore();
  }
});
