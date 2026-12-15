import { Redirect } from 'expo-router';

/**
 * Ancien lien profond du consentement SMS : le réglage (opt-in, retrait,
 * heures silencieuses) vit désormais dans les Préférences de communication.
 */
export default function SmsConsentRedirection() {
  return <Redirect href="/notifications/preferences" />;
}
