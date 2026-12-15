/**
 * Numéro de téléphone au format E.164 — MÊME règle que l'envoi SMS du serveur
 * (`backend/src/integrations/twilio.js`, `validateE164`). L'alignement des
 * trois implémentations est vérifié par `backend/tests/phoneE164Alignment.test.mjs`.
 */
const E164 = /^\+[1-9]\d{6,14}$/;

export const isValidE164 = (phone?: string | null): boolean => E164.test(String(phone ?? '').trim());

/**
 * Consentement SMS : l'accord ne s'active que sur un numéro valide ; le
 * retrait reste TOUJOURS possible (jamais captif d'un canal qu'on veut quitter).
 */
export const etatConsentementSms = (phone: string | null | undefined, accorde: boolean) => {
  const canGrant = isValidE164(phone);
  return { canGrant, canAct: accorde || canGrant };
};
