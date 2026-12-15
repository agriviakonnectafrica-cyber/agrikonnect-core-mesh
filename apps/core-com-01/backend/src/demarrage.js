/**
 * Point d'entrée de production de CORE-COM (COMP-05).
 *
 * Ordre imposé : les secrets doivent être dans l'environnement AVANT que
 * `config/env.js` ne soit lu (il valide la configuration au chargement).
 *  1. Si SECRETS_PROVIDER=vault : lecture du document Vault KV v2 désigné par
 *     les réglages des liens (liste blanche de noms ; en production Vault fait
 *     foi et écrase l'environnement ; ailleurs l'environnement local prime).
 *  2. Si CORE_AUDIT_PROVIDER=core_obs_01 : chargement des liens (origine des
 *     appels + audit signé) pour les middlewares et le relais planifié.
 *  3. Démarrage du serveur (`server.js`, import dynamique, donc APRÈS 1 et 2).
 *
 * Toute erreur aux étapes 1-2 arrête le processus (échec fermé) : un service
 * configuré pour Vault ne démarre jamais avec des secrets incomplets. Les
 * journaux ne contiennent que des NOMS de variables, jamais de valeurs.
 */
import { chargerLiensCoreMesh } from './ports/coreMeshLinksPort.js';

const avecVault = process.env.SECRETS_PROVIDER === 'vault';
const avecAudit = process.env.CORE_AUDIT_PROVIDER === 'core_obs_01';

try {
  if (avecVault || avecAudit) {
    const { paquet, liens, reglages } = await chargerLiensCoreMesh();
    if (avecVault) {
      const rapport = await paquet.appliquerSecretsCom(liens.vault, reglages.secretsPath, {
        ecraser: process.env.NODE_ENV === 'production',
      });
      console.info(`[vault] secrets appliqués : ${rapport.appliques.join(', ') || 'aucun'} ; conservés : ${rapport.conserves.join(', ') || 'aucun'} ; ignorés : ${rapport.ignores.length}`);
    }
  }
} catch (erreur) {
  console.error(`❌ Liens CORE-MESH indisponibles au démarrage (${erreur?.name ?? 'Erreur'}) : ${erreur?.message ?? ''}`);
  process.exit(1);
}

await import('./server.js');
