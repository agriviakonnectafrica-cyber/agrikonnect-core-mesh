import test from 'node:test';
import assert from 'node:assert/strict';

import { verifierConfigEmail, verifierConfigMessagerie } from '../src/config/messagingConfig.js';
import { isLocalUrl } from '../src/shared/urlLocale.js';

/**
 * Unité pure — validation de la configuration de messagerie sortante (e-mail).
 *
 * Aucune base, aucun réseau : ces fonctions ne lisent que l'objet qu'on leur
 * donne. Le SMS sortant (Twilio) a quitté COMP-05 le 2026-12-16 : il relève de
 * COMP-06 / CORE-INT-01, ses contrôles sont donc retirés de ce fichier.
 */

/* ──────────────────── shared/urlLocale ──────────────────── */

test('isLocalUrl : localhost, boucle locale et réseaux privés sont détectés', () => {
  for (const u of [
    'http://localhost:4000',
    'http://127.0.0.1:4000',
    'http://[::1]:4000',
    'https://api.localhost',
    'http://192.168.1.10',
    'http://10.0.0.5',
    'http://172.16.0.1',
  ]) {
    assert.equal(isLocalUrl(u), true, u);
  }
});

test('isLocalUrl : une URL publique n’est pas locale', () => {
  for (const u of [
    'https://mon-tunnel.ngrok.app',
    'https://api.agrikonnect.africa',
    'https://172.100.0.1',
    'https://11.0.0.1',
  ]) {
    assert.equal(isLocalUrl(u), false, u);
  }
});

test('isLocalUrl : une URL invalide ne lève pas et n’est pas déclarée locale', () => {
  assert.equal(isLocalUrl('pas-une-url'), false);
  assert.equal(isLocalUrl(''), false);
  assert.equal(isLocalUrl(undefined), false);
});


/* ──────────────────── e-mail ──────────────────── */

test('e-mail : provider console n’exige rien', () => {
  assert.deepEqual(verifierConfigEmail({ EMAIL_PROVIDER: 'console' }).erreurs, []);
});

test('e-mail : resend sans clé bloque, en expliquant la conséquence', () => {
  const r = verifierConfigEmail({ EMAIL_PROVIDER: 'resend', EMAIL_FROM: 'n@agrikonnect.africa' });
  assert.equal(r.erreurs.length, 1);
  assert.match(r.erreurs[0], /EMAIL_API_KEY est requis/);
  assert.match(r.erreurs[0], /inscription/);
});

test('e-mail : sendgrid sans clé bloque aussi', () => {
  assert.match(
    verifierConfigEmail({ EMAIL_PROVIDER: 'sendgrid', EMAIL_FROM: 'n@agrikonnect.africa' }).erreurs[0],
    /EMAIL_API_KEY est requis quand EMAIL_PROVIDER=sendgrid/,
  );
});

test('e-mail : expéditeur absent ou malformé bloque', () => {
  assert.match(
    verifierConfigEmail({ EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 'k', EMAIL_FROM: '' }).erreurs[0],
    /EMAIL_FROM est requis/,
  );
  assert.match(
    verifierConfigEmail({ EMAIL_PROVIDER: 'resend', EMAIL_API_KEY: 'k', EMAIL_FROM: 'pas-une-adresse' }).erreurs[0],
    /n’est pas une adresse valable/,
  );
});

test('e-mail : un domaine d’exemple avertit', () => {
  const r = verifierConfigEmail({
    EMAIL_PROVIDER: 'resend',
    EMAIL_API_KEY: 'k',
    EMAIL_FROM: 'n@example.com',
  });
  assert.deepEqual(r.erreurs, []);
  assert.match(r.avertissements.join(' '), /domaine vérifié/);
});

test('e-mail : EMAIL_VERIFIED_DOMAINS valide le domaine', () => {
  const r = verifierConfigEmail({
    EMAIL_PROVIDER: 'resend',
    EMAIL_API_KEY: 'k',
    EMAIL_FROM: 'n@agrikonnect.africa',
    EMAIL_VERIFIED_DOMAINS: 'agrikonnect.africa, autre.cd',
  });
  assert.deepEqual(r.avertissements, [], 'un domaine déclaré vérifié ne doit pas avertir');

  const refus = verifierConfigEmail({
    EMAIL_PROVIDER: 'resend',
    EMAIL_API_KEY: 'k',
    EMAIL_FROM: 'n@inconnu.cd',
    EMAIL_VERIFIED_DOMAINS: 'agrikonnect.africa',
  });
  assert.match(refus.avertissements.join(' '), /domaine vérifié/);
});

test('e-mail : un domaine d’exemple reste refusé même s’il est déclaré vérifié', () => {
  /*
   * `EMAIL_VERIFIED_DOMAINS` ne peut pas blanchir `example.com` : personne ne
   * reçoit un e-mail de vérification crédible depuis ce domaine, et permettre de
   * le déclarer rendrait le contrôle contournable par une simple variable.
   */
  const r = verifierConfigEmail({
    EMAIL_PROVIDER: 'resend',
    EMAIL_API_KEY: 'k',
    EMAIL_FROM: 'n@example.com',
    EMAIL_VERIFIED_DOMAINS: 'example.com',
  });
  assert.match(r.avertissements.join(' '), /domaine vérifié/);
});

test('e-mail : webhook sans URL bloque, URL locale avertit', () => {
  assert.match(
    verifierConfigEmail({ EMAIL_PROVIDER: 'webhook' }).erreurs[0],
    /EMAIL_WEBHOOK_URL est requis/,
  );
  const locale = verifierConfigEmail({
    EMAIL_PROVIDER: 'webhook',
    EMAIL_WEBHOOK_URL: 'http://localhost:9000',
  });
  assert.deepEqual(locale.erreurs, []);
  assert.match(locale.avertissements.join(' '), /injoignable/);
});


/* ──────────────────── consolidation ──────────────────── */

test('messagerie : le rapport consolidé reprend les erreurs e-mail', () => {
  const r = verifierConfigMessagerie({ EMAIL_PROVIDER: 'resend' });
  assert.ok(r.erreurs.some((e) => /EMAIL_API_KEY/.test(e)));
});

test('messagerie : les anciennes variables SMS/Twilio sont sans effet (SMS hors COMP-05)', () => {
  const r = verifierConfigMessagerie({ SMS_PROVIDER: 'twilio', EMAIL_PROVIDER: 'console' });
  assert.deepEqual(r.erreurs, []);
  assert.deepEqual(r.avertissements, []);
});

test('messagerie : aucun message ne contient une valeur de secret', () => {
  // `EMAIL_API_KEY` donne un accès complet au compte e-mail : jamais dans un message.
  const secretEmail = 're_cle_ultra_secrete_7b2c';
  const r = verifierConfigMessagerie({
    EMAIL_PROVIDER: 'resend',
    EMAIL_API_KEY: secretEmail,
    EMAIL_FROM: 'n@example.com',
  });
  const tout = [...r.erreurs, ...r.avertissements].join('\n');
  assert.ok(tout.length > 0, 'le domaine d’exemple doit au moins avertir');
  assert.equal(tout.includes(secretEmail), false, 'la clé e-mail apparaît dans un message');
});
