/**
 * Topologie AgriKonnect servie par CORE-MESH : 3 Blocs, 10 versions.
 *
 * Source : directive « STABILISATION UNIFIÉE CORE-MESH » (2026-12-15).
 *   - Bloc 1 (BLOC1_DB)            : V1, V2, V6, V7, V8
 *   - Bloc 2 (BLOC2_DB, PostGIS)   : V3, V4, V5
 *   - Bloc 3                       : V9, V10
 *
 * Le SDK refuse dès sa construction un couple (Bloc, version) incohérent :
 * un appelant mal configuré échoue immédiatement, jamais en production.
 */

/** Identifiant de Bloc, tel qu'il circule dans l'en-tête `X-Source-Bloc`. */
export type SourceBloc = 'BLOC1' | 'BLOC2' | 'BLOC3';

/** Identifiant de version, tel qu'il circule dans l'en-tête `X-Source-Version`. */
export type SourceVersion = 'V1' | 'V2' | 'V3' | 'V4' | 'V5' | 'V6' | 'V7' | 'V8' | 'V9' | 'V10';

/** Répartition officielle des versions par Bloc (gelée : toute évolution passe par ce fichier). */
export const TOPOLOGIE: Readonly<Record<SourceBloc, readonly SourceVersion[]>> = Object.freeze({
  BLOC1: Object.freeze(['V1', 'V2', 'V6', 'V7', 'V8'] as const),
  BLOC2: Object.freeze(['V3', 'V4', 'V5'] as const),
  BLOC3: Object.freeze(['V9', 'V10'] as const)
});

/** Les six composants CORE-MESH et leur préfixe d'API (COMP-01 à COMP-06). */
export const COMPOSANTS = Object.freeze({
  'COMP-01': Object.freeze({ nom: 'CORE-OBS', description: 'Observabilité et audit HMAC' }),
  'COMP-02': Object.freeze({ nom: 'CORE-MDM', description: 'Données de référence et correspondances' }),
  'COMP-03': Object.freeze({ nom: 'CORE-EVT', description: 'Registre et relais d’événements' }),
  'COMP-04': Object.freeze({ nom: 'CORE-PAY', description: 'Connecteur et webhooks de paiement' }),
  'COMP-05': Object.freeze({ nom: 'CORE-COM', description: 'Communication et hors ligne' }),
  'COMP-06': Object.freeze({ nom: 'CORE-INT', description: 'Intégrations externes' })
} as const);

export type Composant = keyof typeof COMPOSANTS;

/** Vrai si la version appartient bien au Bloc indiqué. */
export function versionDuBloc(bloc: SourceBloc, version: SourceVersion): boolean {
  return TOPOLOGIE[bloc]?.includes(version) ?? false;
}

/** Renvoie le Bloc propriétaire d'une version (ou `null` si la version est inconnue). */
export function blocDeVersion(version: string): SourceBloc | null {
  for (const bloc of Object.keys(TOPOLOGIE) as SourceBloc[]) {
    if ((TOPOLOGIE[bloc] as readonly string[]).includes(version)) return bloc;
  }
  return null;
}

/** Valide un couple (Bloc, version) ; lève une erreur explicite sinon. */
export function assertTopologie(bloc: string, version: string): asserts bloc is SourceBloc {
  if (!Object.prototype.hasOwnProperty.call(TOPOLOGIE, bloc)) {
    throw new Error(`sourceBloc inconnu « ${bloc} » : attendu BLOC1, BLOC2 ou BLOC3.`);
  }
  if (!versionDuBloc(bloc as SourceBloc, version as SourceVersion)) {
    const attendu = blocDeVersion(version);
    throw new Error(
      attendu
        ? `sourceVersion ${version} appartient à ${attendu}, pas à ${bloc}.`
        : `sourceVersion inconnue « ${version} » : attendu V1 à V10.`
    );
  }
}
