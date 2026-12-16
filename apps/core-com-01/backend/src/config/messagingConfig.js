/**
 * Validation de la configuration de messagerie sortante de COMP-05 : l'E-MAIL.
 *
 * Le SMS sortant ne fait plus partie de COMP-05 (décision du fondateur,
 * 2026-12-16) : il relève de COMP-06 / CORE-INT-01. Sa validation (Twilio,
 * identifiant d'expéditeur, URL de rappel) a donc été retirée avec lui.
 *
 * La règle reste : **une configuration qui ne peut pas fonctionner doit empêcher
 * le démarrage**, avec un message qui nomme la variable à renseigner.
 *
 * - **Bloquant** : une valeur absente ou de forme impossible.
 * - **Avertissement** : une valeur valide mais injoignable depuis l'Internet
 *   (URL en `localhost`), légitime en développement.
 *
 * Les messages citent le **nom** des variables, jamais leur valeur.
 */

import { isLocalUrl } from '../shared/urlLocale.js';

/** Fournisseurs e-mail pour lesquels une configuration réelle est exigée. */
const EMAIL_REELS = new Set(['resend', 'sendgrid']);

/**
 * @typedef {object} RapportConfig
 * @property {string[]} erreurs    Bloquantes : le démarrage doit être refusé.
 * @property {string[]} avertissements  Non bloquantes : à lire avant de déployer.
 */

/**
 * Valide la configuration e-mail.
 *
 * @param {object} v
 * @returns {RapportConfig}
 */
export const verifierConfigEmail = (v) => {
  const rapport = { erreurs: [], avertissements: [] };
  const fournisseur = v.EMAIL_PROVIDER ?? 'console';

  if (fournisseur === 'console') return rapport;

  if (fournisseur === 'webhook') {
    if (!v.EMAIL_WEBHOOK_URL) {
      rapport.erreurs.push('EMAIL_WEBHOOK_URL est requis quand EMAIL_PROVIDER=webhook.');
    } else if (isLocalUrl(v.EMAIL_WEBHOOK_URL)) {
      rapport.avertissements.push(
        `EMAIL_WEBHOOK_URL pointe vers ${v.EMAIL_WEBHOOK_URL} : injoignable hors de cette machine.`,
      );
    }
    return rapport;
  }

  if (EMAIL_REELS.has(fournisseur)) {
    if (!v.EMAIL_API_KEY) {
      rapport.erreurs.push(
        `EMAIL_API_KEY est requis quand EMAIL_PROVIDER=${fournisseur}. `
        + 'Sans elle, aucun e-mail de vérification ne part et l’inscription '
        + 'reste bloquée à l’étape de confirmation.',
      );
    }
    const from = String(v.EMAIL_FROM ?? '').trim();
    if (!from) {
      rapport.erreurs.push('EMAIL_FROM est requis : un envoi sans expéditeur est refusé par le fournisseur.');
    } else if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(from)) {
      rapport.erreurs.push(`EMAIL_FROM n’est pas une adresse valable (reçu : ${from}).`);
    } else if (!isDomaineAutorise(from, v)) {
      rapport.avertissements.push(
        `EMAIL_FROM (${from}) n’utilise pas un domaine vérifié chez le fournisseur : `
        + 'l’envoi sera probablement refusé ou classé comme indésirable.',
      );
    }
  }

  return rapport;
};

/**
 * Le domaine de l'expéditeur doit être vérifié chez Resend ou SendGrid.
 *
 * On ne peut pas le vérifier sans appeler l'API, donc on se contente de refuser
 * les domaines d'exemple et les domaines publics : personne ne reçoit un e-mail
 * de vérification crédible depuis `example.com`.
 */
const isDomaineAutorise = (from, v) => {
  const domaine = from.split('@')[1]?.toLowerCase() ?? '';
  const INTERDITS = ['example.com', 'example.org', 'example.net', 'localhost', 'test.local'];
  if (INTERDITS.includes(domaine)) return false;
  // Un domaine explicitement déclaré comme vérifié est accepté tel quel.
  const autorises = String(v.EMAIL_VERIFIED_DOMAINS ?? '')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
  return autorises.length === 0 || autorises.includes(domaine);
};

/**
 * Rapport consolidé, prêt à être affiché.
 *
 * @param {object} v
 * @returns {RapportConfig}
 */
export const verifierConfigMessagerie = (v) => {
  const email = verifierConfigEmail(v);
  return { erreurs: [...email.erreurs], avertissements: [...email.avertissements] };
};
