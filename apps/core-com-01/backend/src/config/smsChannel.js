/**
 * Paramètres de fonctionnement du canal SMS (interface `sendSms()`).
 *
 * Extraits À L'IDENTIQUE de l'ancien `config/hardware.js` (section `sms`,
 * version 1.0.0 révisée le 2026-10-22) : le reste de ce fichier décrivait le
 * matériel des modules V1 retirés (capteurs LoRaWAN, drones, GPR, satellite)
 * et n'a plus d'usage ici.
 *
 * Le fournisseur actif et les secrets restent dans `.env`. Aucune valeur n'est
 * inventée : un délai non fixé reste `null` (« à confirmer ») et n'est alors
 * pas appliqué.
 */
const TO_CONFIRM = 'à confirmer';

export const smsChannel = Object.freeze({
  /** Fournisseurs derrière l'interface unique `sendSms()` (`integrations/sms.js`). */
  providers: Object.freeze(['console', 'twilio', 'africastalking', 'webhook']),
  /** Variable d'environnement portant le fournisseur actif. */
  providerEnvVar: 'SMS_PROVIDER',
  /** Variables portant les secrets. Jamais de valeur ici. */
  secretEnvVars: Object.freeze(['SMS_API_KEY', 'SMS_WEBHOOK_URL', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN']),
  /** Délai maximal d'attente d'une réponse de la passerelle. */
  requestTimeout: Object.freeze({
    value: null,
    unit: 'ms',
    source: `${TO_CONFIRM} — à fixer d’après le SLA de la passerelle SMS retenue.`,
  }),
  /** Nombre de tentatives avant abandon. */
  maxAttempts: 3,
  /** Délai entre deux tentatives. */
  retryDelay: Object.freeze({
    value: null,
    unit: 'ms',
    source: `${TO_CONFIRM} — à fixer d’après les limites de débit de la passerelle retenue.`,
  }),
});
