import crypto from 'node:crypto';

import { prisma } from '../config/prisma.js';
import { logger } from './http/logger.js';
import { sendEmail } from '../integrations/email.js';
import { emitToUser } from '../realtime/bus.js';
import { envoyerAuxAppareils } from '../integrations/push.js';
import { envoyerSmsNotification } from './smsNotification.js';
import { DEFAULT_LOCALE, normalizeLocale, translateMessage } from './i18n/index.js';
import { langues as languesAnnuaire } from '../ports/directoryPort.js';

/** Langue du destinataire dans l'annuaire de communication (repli : français). */
const recipientLocale = async (userId) => {
  try {
    const parId = await languesAnnuaire([userId]);
    return normalizeLocale(parId.get(userId)) ?? DEFAULT_LOCALE;
  } catch {
    return DEFAULT_LOCALE;
  }
};

/**
 * P-02 / DN-2 (AC-5, RO-2, Q-14, QC-9) — correspondance explicite entre le type
 * de préférence écrit par les clients (`message.new`) et le type émis par le
 * serveur (`message.received`). Les deux noms désignent la même préférence,
 * évaluée canal par canal : un canal est coupé dès que l'un des deux types y est
 * explicitement désactivé. Aucune préférence ni catégorie nouvelle.
 */
export const ALIAS_PREFERENCES = Object.freeze({
  'message.received': ['message.received', 'message.new'],
  'message.new': ['message.new', 'message.received'],
});
export const typesDePreference = (type) => ALIAS_PREFERENCES[type] ?? [type];

/**
 * Modèle d'événements central (NOTIF-02) : un événement → N canaux,
 * avec déduplication par `dedupeKey`.
 *
 * Les préférences utilisateur (canal × type) sont respectées : un canal
 * désactivé ne reçoit rien, y compris le SMS.
 */
export const notify = async ({
  userId,
  type,
  title,
  body = null,
  channels = ['IN_APP'],
  payload = null,
  dedupeKey = null,
  email = null,
  /**
   * Canal PUSH (FCM / APNs, src/integrations/push.js) : `genre` APPEL_ENTRANT
   * (sonnerie : FCM priorité haute, VoIP iOS), APPEL_TERMINE ou NOTIFICATION
   * (défaut) ; `ttlSecondes`, `collapseId` facultatifs.
   */
  push = null,
  /**
   * Canal SMS : `organizationIds` facultatif — organisations candidates pour
   * imputer l'envoi (ex. participants d'un fil). Jamais stocké ni transmis.
   */
  sms = null,
}) => {
  const created = [];

  /*
   * I18N-01 — une notification est écrite dans la langue du **destinataire**
   * (`Profile.locale`), pas dans celle de la requête qui l'a déclenchée. Les
   * textes source restent français ; repli français si la langue est inconnue.
   */
  const locale = await recipientLocale(userId);
  title = translateMessage(title, locale);
  body = body ? translateMessage(body, locale) : body;

  for (const channel of channels) {
    // Préférence explicite : si désactivée, on n'envoie pas sur ce canal.
    const prefs = await prisma.notificationPreference.findMany({
      where: { userId, type: { in: typesDePreference(type) }, channel },
    }).catch(() => []);

    if ((prefs ?? []).some((pref) => pref.enabled === false)) continue;
    // SMS : OPT-IN — envoyé seulement si le destinataire a explicitement activé ce canal.
    if (channel === 'SMS' && !(prefs ?? []).some((pref) => pref.enabled === true)) continue;

    let creee = false;
    try {
      const notification = await prisma.notification.create({
        data: {
          id: `ntf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
          userId,
          type,
          title,
          body,
          channel,
          payload: payload ?? undefined,
          // La clé est unique par utilisateur et par canal : deux destinataires
          // du même événement doivent chacun recevoir leur notification.
          dedupeKey: dedupeKey ? `${dedupeKey}:${userId}:${channel}` : null,
        },
      });
      created.push(notification);
      creee = true;

      // Temps réel : la pastille de notification se met à jour sans polling
      emitToUser(userId, 'notification:new', {
        id: notification.id,
        type,
        channel,
      });
    } catch (error) {
      // P2002 = doublon de dedupeKey : comportement attendu, on ignore.
      if (error.code !== 'P2002') logger.warn('Notification :', error.message);
    }

    if (channel === 'EMAIL' && email) {
      await sendEmail({ to: email, subject: title, text: body ?? title });
    }

    // Push : seulement pour une notification NOUVELLE (un doublon dédupliqué ne resonne pas).
    if (channel === 'PUSH' && creee) {
      await envoyerAuxAppareils(userId, {
        genre: push?.genre ?? 'NOTIFICATION',
        type,
        titre: title,
        corps: body ?? title,
        donnees: payload ?? {},
        ttlSecondes: push?.ttlSecondes,
        collapseId: push?.collapseId,
      }).catch((erreur) => logger.warn('Push :', erreur.message));
    }

    // SMS : chemin gardé unique (consentement, numéro vérifié, silence, plafond).
    if (channel === 'SMS' && creee) {
      await envoyerSmsNotification({ userId, texte: body ?? title, organizationIds: sms?.organizationIds ?? null });
    }
  }

  return created;
};

/** Audit F-04 — taille d'un lot d'insertion de notifications. */
export const TAILLE_LOT_NOTIFICATIONS = 500;
/** Audit F-04 — envois externes (push, e-mail, SMS) menés en parallèle, au plus. */
export const CONCURRENCE_ENVOIS = 10;

/**
 * Identifiant de notification pour un lot : même préfixe que `notify`, mais
 * 64 bits aléatoires (des milliers de lignes peuvent naître dans la même
 * milliseconde ; une collision serait ignorée en silence par `skipDuplicates`).
 */
const idNotificationLot = () => `ntf_${Date.now().toString(36)}_${crypto.randomBytes(8).toString('hex')}`;

/** Exécute `fn` sur chaque élément, `limite` à la fois ; une erreur est propagée. */
const parPaquets = async (elements, limite, fn) => {
  for (let i = 0; i < elements.length; i += limite) {
    // eslint-disable-next-line no-await-in-loop
    await Promise.all(elements.slice(i, i + limite).map(fn));
  }
};

/**
 * Diffuse un événement métier à plusieurs utilisateurs.
 *
 * Audit F-04 (Lot C, Phase 2 V1) — auparavant, `notify` était appelée en SÉRIE
 * pour chaque destinataire : 1 lecture de langue + (1 lecture de préférence +
 * 1 insertion) par canal, soit ~15 000 requêtes séquentielles pour une annonce
 * à 5 000 profils, dans la requête HTTP. Désormais, à résultat fonctionnel égal :
 *   - 1 lecture des langues et 1 lecture des préférences pour tout le lot ;
 *   - traduction une fois par langue (et non par destinataire) ;
 *   - insertion par lots de 500 (`createMany` + `skipDuplicates`), puis relecture
 *     des lignes réellement créées (identifiants générés ici) : un doublon de
 *     `dedupeKey` est ignoré comme avant (P2002), sans resonner en push ;
 *   - temps réel, e-mail, push et SMS déclenchés comme dans `notify`, avec une
 *     concurrence bornée.
 * Un lot en échec retombe sur la création unitaire (comportement historique).
 * Un seul destinataire : chemin `notify` inchangé.
 */
export const notifyMany = async (userIds, event) => {
  const destinataires = userIds.filter(Boolean);
  if (destinataires.length <= 1) {
    return destinataires.length ? notify({ ...event, userId: destinataires[0] }) : [];
  }

  const {
    type, title, body = null, channels = ['IN_APP'], payload = null, dedupeKey = null, email = null, push = null, sms = null,
  } = event;
  const uniques = [...new Set(destinataires)];

  // I18N-01 — langue de chaque destinataire (repli : français), en une requête.
  const langues = new Map();
  try {
    const parId = await languesAnnuaire(uniques);
    for (const [id, locale] of parId) langues.set(id, normalizeLocale(locale) ?? DEFAULT_LOCALE);
  } catch {
    /* repli français pour tous, comme `recipientLocale` */
  }
  const textes = new Map();
  const texteEn = (userId) => {
    const locale = langues.get(userId) ?? DEFAULT_LOCALE;
    if (!textes.has(locale)) {
      textes.set(locale, { title: translateMessage(title, locale), body: body ? translateMessage(body, locale) : body });
    }
    return textes.get(locale);
  };

  // Préférences explicitement désactivées (canal × type), en une requête.
  const desactives = new Set();
  // SMS : OPT-IN — seuls les destinataires ayant explicitement activé le canal.
  const smsActives = new Set();
  try {
    const preferences = await prisma.notificationPreference.findMany({
      where: { userId: { in: uniques }, type: { in: typesDePreference(type) }, channel: { in: channels } },
    });
    for (const p of preferences) if (p.enabled === false) desactives.add(`${p.userId}|${p.channel}`);
    for (const p of preferences) if (p.channel === 'SMS' && p.enabled === true) smsActives.add(p.userId);
  } catch {
    /* préférence illisible : canal considéré actif, comme `notify` (SMS : jamais) */
  }

  const created = [];
  for (const channel of channels) {
    const cibles = destinataires.filter((userId) =>
      !desactives.has(`${userId}|${channel}`) && (channel !== 'SMS' || smsActives.has(userId)));
    const lignes = cibles.map((userId) => {
      const t = texteEn(userId);
      return {
        id: idNotificationLot(),
        userId,
        type,
        title: t.title,
        body: t.body,
        channel,
        payload: payload ?? undefined,
        dedupeKey: dedupeKey ? `${dedupeKey}:${userId}:${channel}` : null,
      };
    });

    const creeesCanal = [];
    for (let i = 0; i < lignes.length; i += TAILLE_LOT_NOTIFICATIONS) {
      const lot = lignes.slice(i, i + TAILLE_LOT_NOTIFICATIONS);
      try {
        // eslint-disable-next-line no-await-in-loop
        await prisma.notification.createMany({ data: lot, skipDuplicates: true });
        // eslint-disable-next-line no-await-in-loop
        const inserees = await prisma.notification.findMany({ where: { id: { in: lot.map((l) => l.id) } } });
        const rang = new Map(lot.map((l, k) => [l.id, k]));
        creeesCanal.push(...inserees.sort((a, b) => rang.get(a.id) - rang.get(b.id)));
      } catch (error) {
        logger.warn('Notification (lot) — repli unitaire :', error.message);
        for (const ligne of lot) {
          try {
            // eslint-disable-next-line no-await-in-loop
            creeesCanal.push(await prisma.notification.create({ data: ligne }));
          } catch (erreur) {
            if (erreur.code !== 'P2002') logger.warn('Notification :', erreur.message);
          }
        }
      }
    }
    created.push(...creeesCanal);

    // Temps réel : la pastille se met à jour sans polling.
    for (const n of creeesCanal) emitToUser(n.userId, 'notification:new', { id: n.id, type, channel });

    if (channel === 'EMAIL' && email) {
      await parPaquets(cibles, CONCURRENCE_ENVOIS, (userId) => {
        const t = texteEn(userId);
        return sendEmail({ to: email, subject: t.title, text: t.body ?? t.title });
      });
    }

    // Push : seulement pour une notification NOUVELLE (un doublon dédupliqué ne resonne pas).
    if (channel === 'PUSH') {
      await parPaquets(creeesCanal, CONCURRENCE_ENVOIS, (n) =>
        envoyerAuxAppareils(n.userId, {
          genre: push?.genre ?? 'NOTIFICATION',
          type,
          titre: n.title,
          corps: n.body ?? n.title,
          donnees: payload ?? {},
          ttlSecondes: push?.ttlSecondes,
          collapseId: push?.collapseId,
        }).catch((erreur) => logger.warn('Push :', erreur.message)));
    }

    // SMS : chemin gardé unique (consentement, numéro vérifié, silence, plafond).
    if (channel === 'SMS') {
      await parPaquets(creeesCanal, CONCURRENCE_ENVOIS, (n) =>
        envoyerSmsNotification({
          userId: n.userId,
          texte: n.body ?? n.title,
          organizationIds: sms?.organizationIds ?? null,
        }));
    }
  }

  return created;
};
