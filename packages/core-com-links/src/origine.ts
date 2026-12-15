/**
 * Origine d'un appel reçu par COMP-05 (CORE-COM) : quel Bloc, quelle version.
 *
 * Les clients (V1 à V10) la déclarent par les en-têtes `X-Source-Bloc` et
 * `X-Source-Version` posés par le SDK @agrikonnect/coremesh-sdk. Elle est
 * recopiée dans chaque acte d'audit envoyé à COMP-01 (CORE-OBS-01) pour que
 * l'audit dise de quelle version vient chaque opération.
 *
 * Règles (zéro confiance) :
 *  - version seule : le Bloc est DÉDUIT de la topologie officielle ;
 *  - Bloc et version : le couple doit être cohérent (V3 n'est pas en BLOC1) ;
 *  - Bloc seul, valeur inconnue, couple incohérent : refus explicite ;
 *  - aucun en-tête : origine par défaut de l'instance, marquée « non déclarée ».
 */
import { assertTopologie, blocDeVersion, type SourceBloc, type SourceVersion } from '@agrikonnect/coremesh-sdk';

export interface OrigineAppel {
  readonly sourceBloc: SourceBloc;
  readonly sourceVersion: SourceVersion;
  /** Faux quand l'origine vient du défaut de l'instance (aucun en-tête reçu). */
  readonly declaree: boolean;
}

/** Origine refusée : le message est sûr à renvoyer au client (aucune donnée interne). */
export class OrigineInvalideError extends Error {
  readonly code = 'SOURCE_INCOHERENTE';
  constructor(message: string) {
    super(message);
    this.name = 'OrigineInvalideError';
  }
}

type Entetes = Readonly<Record<string, string | readonly string[] | undefined>>;

/** Première valeur d'un en-tête, normalisée (espaces retirés, majuscules). */
function lire(entetes: Entetes, nom: string): string | null {
  const brut = entetes[nom];
  const valeur = Array.isArray(brut) ? brut[0] : brut;
  if (typeof valeur !== 'string') return null;
  const propre = valeur.trim().toUpperCase();
  return propre.length > 0 ? propre : null;
}

/** Valide l'origine par défaut de l'instance (erreur de configuration = arrêt). */
export function origineParDefaut(sourceBloc: string, sourceVersion: string): OrigineAppel {
  assertTopologie(sourceBloc, sourceVersion);
  return Object.freeze({ sourceBloc, sourceVersion: sourceVersion as SourceVersion, declaree: false });
}

/** Origine d'une requête à partir de ses en-têtes (clés en minuscules, comme Node). */
export function origineDepuisEntetes(entetes: Entetes, defaut: OrigineAppel): OrigineAppel {
  const bloc = lire(entetes, 'x-source-bloc');
  const version = lire(entetes, 'x-source-version');

  if (bloc === null && version === null) return defaut;
  if (version === null) {
    throw new OrigineInvalideError('X-Source-Version est obligatoire quand X-Source-Bloc est fourni.');
  }
  const blocAttendu = blocDeVersion(version);
  if (blocAttendu === null) {
    throw new OrigineInvalideError(`X-Source-Version inconnue « ${version} » : attendu V1 à V10.`);
  }
  if (bloc !== null) {
    try {
      assertTopologie(bloc, version);
    } catch (erreur) {
      throw new OrigineInvalideError(erreur instanceof Error ? erreur.message : 'Origine incohérente.');
    }
  }
  return Object.freeze({ sourceBloc: blocAttendu, sourceVersion: version as SourceVersion, declaree: true });
}
