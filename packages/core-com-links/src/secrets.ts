/**
 * Lien COMP-05 → Vault KV v2 : secrets d'exécution de CORE-COM.
 *
 * Au démarrage, le serveur CORE-COM lit UN document KV v2 (ex.
 * `agrikonnect/<env>/core-com-01/runtime`) et en tire ses variables secrètes
 * (URL des bases, jetons des fournisseurs). Règles :
 *  - liste blanche stricte des noms admis : une clé inattendue est ignorée
 *    (jamais injectée dans l'environnement du processus) ;
 *  - valeurs chaînes non vides seulement ;
 *  - aucune valeur n'est jamais renvoyée dans un rapport ni journalisée :
 *    le rapport ne contient que des NOMS ;
 *  - par défaut une variable déjà fournie par la plateforme n'est pas écrasée
 *    (`ecraser: false`) ; en production on force Vault comme source unique.
 */
import type { VaultClient } from '@agrikonnect/core-common';

/** Variables secrètes que CORE-COM peut recevoir de Vault. */
export const SECRETS_COM_ADMIS = Object.freeze([
  'DATABASE_URL',
  'DIRECT_URL',
  'OFFLINE_SYNC_DATABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'SUPABASE_ANON_KEY',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_API_KEY_SECRET',
  'LIVEKIT_API_SECRET',
  'EMAIL_API_KEY',
  'CORE_EVT_RELAY_TOKEN',
  'INTEGRATION_SERVICE_TOKENS',
  'FIREBASE_SERVICE_ACCOUNT_JSON',
] as const);

export type NomSecretCom = (typeof SECRETS_COM_ADMIS)[number];

export interface RapportSecretsCom {
  /** Noms injectés dans l'environnement. */
  readonly appliques: readonly NomSecretCom[];
  /** Noms admis déjà présents et conservés (ecraser = false). */
  readonly conserves: readonly NomSecretCom[];
  /** Clés du document ignorées (hors liste blanche ou valeur invalide). */
  readonly ignores: readonly string[];
}

export class SecretsComIndisponiblesError extends Error {
  constructor(message = 'Secrets CORE-COM indisponibles dans Vault.') {
    super(message);
    this.name = 'SecretsComIndisponiblesError';
  }
}

/** Lecture brute du document KV v2 : chemin contrôlé, erreur sans adresse ni valeur. */
async function lireDocument(vault: Pick<VaultClient, 'readKvV2'>, chemin: string): Promise<Record<string, unknown>> {
  if (!/^[A-Za-z0-9_-][A-Za-z0-9/_-]{2,199}$/.test(chemin) || chemin.includes('//')) {
    throw new SecretsComIndisponiblesError('Chemin KV v2 invalide.');
  }
  try {
    return await vault.readKvV2(chemin);
  } catch (erreur) {
    // Le message d'origine peut citer l'adresse de Vault : on ne garde que le nom.
    throw new SecretsComIndisponiblesError(`Lecture KV v2 impossible (${erreur instanceof Error ? erreur.name : 'Erreur'}).`);
  }
}

/** Lit le document KV v2 et ne garde que les secrets admis. */
export async function lireSecretsCom(
  vault: Pick<VaultClient, 'readKvV2'>,
  chemin: string
): Promise<Partial<Record<NomSecretCom, string>>> {
  const document = await lireDocument(vault, chemin);
  const retenus: Partial<Record<NomSecretCom, string>> = {};
  for (const nom of SECRETS_COM_ADMIS) {
    const valeur = document[nom];
    if (typeof valeur === 'string' && valeur.length > 0) retenus[nom] = valeur;
  }
  return retenus;
}

/**
 * Injecte les secrets admis dans `cible` (par défaut `process.env`).
 * Renvoie un rapport de NOMS, jamais de valeurs.
 */
export async function appliquerSecretsCom(
  vault: Pick<VaultClient, 'readKvV2'>,
  chemin: string,
  { ecraser = false, cible = process.env }: { ecraser?: boolean; cible?: Record<string, string | undefined> } = {}
): Promise<RapportSecretsCom> {
  const document = await lireDocument(vault, chemin);
  const admis = new Set<string>(SECRETS_COM_ADMIS);
  const appliques: NomSecretCom[] = [];
  const conserves: NomSecretCom[] = [];
  const ignores: string[] = [];
  for (const [cle, valeur] of Object.entries(document)) {
    if (!admis.has(cle) || typeof valeur !== 'string' || valeur.length === 0) {
      ignores.push(cle.slice(0, 64));
      continue;
    }
    const nom = cle as NomSecretCom;
    if (!ecraser && typeof cible[nom] === 'string' && cible[nom] !== '') {
      conserves.push(nom);
      continue;
    }
    cible[nom] = valeur;
    appliques.push(nom);
  }
  return Object.freeze({ appliques, conserves, ignores });
}
