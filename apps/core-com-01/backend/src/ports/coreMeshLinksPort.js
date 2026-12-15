/**
 * Port « liens serveur CORE-MESH » de COMP-05 (CORE-COM-01).
 *
 * Une seule implémentation des liens existe : le paquet TypeScript/NestJS
 * `@agrikonnect/core-com-links` (packages/core-com-links du dépôt unifié).
 * Ce port le charge et l'expose au serveur Express actuel :
 *  - secrets d'exécution lus dans Vault KV v2 (au démarrage) ;
 *  - origine (Bloc, version) de chaque appel, validée par la topologie ;
 *  - émission d'audit signée HMAC vers COMP-01 (CORE-OBS-01).
 *
 * Le paquet est chargé par son chemin dans le dépôt unifié (aucune copie,
 * aucune dépendance publiée) ; `CORE_COM_LINKS_MODULE` permet de pointer une
 * autre construction (image de déploiement). Les réglages viennent du fichier
 * `CORE_COM_LINKS_RUNTIME` : adresses et chemins Vault, JAMAIS de secret.
 *
 * Tant que rien n'est chargé (tests, fournisseurs à `none`), le port est inerte.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Construction du paquet dans le dépôt unifié (backend → apps → racine). */
export const MODULE_PAR_DEFAUT = new URL('../../../../../packages/core-com-links/dist/index.js', import.meta.url);

let charge = null;

/** Lit et contrôle le fichier de réglages (forme minimale, aucun secret attendu). */
export function lireReglagesLiens(chemin) {
  const reglages = JSON.parse(readFileSync(chemin, 'utf8'));
  for (const cle of ['vault', 'audit', 'origine', 'secretsPath']) {
    if (!reglages[cle]) throw new Error(`Réglages des liens CORE-MESH incomplets : « ${cle} » manquant.`);
  }
  return reglages;
}

/**
 * Charge le paquet et construit les liens (une seule fois par processus).
 * Toute erreur remonte : un démarrage qui exige les liens échoue fermé.
 */
export async function chargerLiensCoreMesh({
  runtimeFile = process.env.CORE_COM_LINKS_RUNTIME,
  modulePath = process.env.CORE_COM_LINKS_MODULE,
} = {}) {
  if (charge) return charge;
  if (!runtimeFile) throw new Error('CORE_COM_LINKS_RUNTIME absent : réglages des liens CORE-MESH introuvables.');
  const reglages = lireReglagesLiens(runtimeFile);
  const cible = modulePath ? pathToFileURL(modulePath).href : MODULE_PAR_DEFAUT.href;
  const imported = await import(cible);
  const paquet = imported.default && !imported.creerLiensCom ? imported.default : imported;
  const liens = paquet.creerLiensCom({ vault: reglages.vault, audit: reglages.audit, origine: reglages.origine });
  charge = Object.freeze({ paquet, liens, reglages });
  return charge;
}

/** Liens déjà chargés, ou null (accès synchrone pour les middlewares). */
export const liensCoreMesh = () => charge;

/** Pour les tests : injecter des liens (doublures) ou tout décharger (null). */
export const definirLiensCoreMesh = (valeur) => {
  charge = valeur ? Object.freeze(valeur) : null;
};
