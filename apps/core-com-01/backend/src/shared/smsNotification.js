import { logger } from './http/logger.js';
import { enSilenceUtilisateur } from './silenceUtilisateur.js';
import { coordonneesSms } from '../ports/directoryPort.js';

/**
 * Canal SMS des notifications (`notify` / `notifyMany`).
 *
 * Avant : `sendSms(payload?.phone ?? null, …)` — envoi vers un numéro pris
 * dans la charge utile (généralement absent), SANS consentement, SANS numéro
 * vérifié, SANS fenêtre de silence et SANS plafond quotidien.
 *
 * Désormais chaque SMS de notification emprunte `sendAlertSms`
 * (`modules/smsDelivery`), le seul chemin gardé :
 *   1. numéro du destinataire dans l'annuaire de communication (projection de
 *      l'IdentityContext), confirmé par son titulaire ;
 *   2. consentement explicite et non retiré ;
 *   3. préférence SMS non coupée ;
 *   4. fenêtre de silence (`SMS_QUIET_*`), puis heures de silence PERSONNELLES
 *      du profil de communication (`comm_profiles`) ;
 *   5. plafond quotidien, enregistrement, envoi Twilio avec repli d'expéditeur
 *      (`TWILIO_FALLBACK_FROM`) et suivi de remise.
 *
 * L'organisation imputée est une adhésion ACTIVE du destinataire, choisie
 * parmi `organizationIds` quand l'appelant les connaît (participants d'un fil).
 * Un échec n'interrompt JAMAIS l'action qui a déclenché la notification.
 */
export const envoyerSmsNotification = async ({ userId, texte, organizationIds = null }) => {
  try {
    // Annuaire de communication (projection propre) — plus de lecture de `profiles`.
    const profil = await coordonneesSms(userId, { organizationIds: Array.isArray(organizationIds) ? organizationIds : null });
    const organizationId = profil?.organizationId ?? null;
    if (!profil?.phone) return { sent: false, skipReason: 'NO_PHONE' };
    if (!organizationId) return { sent: false, skipReason: 'NO_ORGANIZATION' };
    if (await enSilenceUtilisateur(userId)) return { sent: false, skipReason: 'USER_QUIET_HOURS' };

    const { sendAlertSms } = await import('../modules/smsDelivery/smsDelivery.service.js');
    return await sendAlertSms({ organizationId, userId, phone: profil.phone, body: texte });
  } catch (erreur) {
    logger.warn('SMS (notification) :', erreur?.message ?? erreur);
    return { sent: false, error: erreur?.message ?? String(erreur) };
  }
};
