/**
 * Types publics du SDK CORE-MESH.
 *
 * Contrat de résultat imposé par la directive (étape 4) : un appel ne LÈVE
 * jamais ; il renvoie soit `{ status: 'OK', data }`, soit
 * `{ status: 'NON_DISPONIBLE', reason }`. L'appelant (une version V1..V10)
 * décide alors de son repli local, sans try/catch ni connaissance du transport.
 */
import type { SourceBloc, SourceVersion } from './topologie';

/** Problème HTTP normalisé RFC 9457 (les membres D08 éventuels sont conservés). */
export interface ProblemeHttp {
  type: string;
  title: string;
  status: number;
  detail?: string;
  instance?: string;
  /** Code machine stable (membre D08 `code`). */
  code?: string;
  /** Indication serveur : la même requête peut-elle réussir plus tard ? */
  retryable?: boolean;
  correlationId?: string;
}

/**
 * Raisons de non-disponibilité, stables et lisibles par machine.
 *  - DESACTIVE      : interrupteur coupé (équivalent de COREMESH_COMM_ENABLED=false)
 *  - NON_CONFIGURE  : adresse ou identité de service absente
 *  - CIRCUIT_OUVERT : trop d'échecs récents, appels suspendus pour protéger le service
 *  - DELAI          : délai dépassé après toutes les reprises
 *  - RESEAU         : service injoignable après toutes les reprises
 *  - SATURE         : 429/503 persistants (le service demande de ralentir)
 *  - REFUSE         : refus définitif (4xx) — aucune reprise n'y changera rien
 *  - ERREUR_SERVEUR : 5xx persistant
 *  - REPONSE_INVALIDE : réponse 2xx illisible (JSON invalide)
 */
export type RaisonNonDisponible =
  | 'DESACTIVE'
  | 'NON_CONFIGURE'
  | 'CIRCUIT_OUVERT'
  | 'DELAI'
  | 'RESEAU'
  | 'SATURE'
  | 'REFUSE'
  | 'ERREUR_SERVEUR'
  | 'REPONSE_INVALIDE';

export interface ResultatOk<T> {
  status: 'OK';
  data: T;
  httpStatus: number;
  correlationId: string;
}

export interface ResultatNonDisponible {
  status: 'NON_DISPONIBLE';
  reason: RaisonNonDisponible;
  correlationId: string;
  httpStatus?: number;
  problem?: ProblemeHttp;
  /** Nombre de tentatives réellement envoyées (0 si coupé avant le réseau). */
  tentatives: number;
}

export type Resultat<T> = ResultatOk<T> | ResultatNonDisponible;

/** Source d'une valeur sensible : constante ou fonction (rotation de jeton sans recréer le client). */
export type SourceValeur = string | (() => string | Promise<string>);

export interface OptionsReprise {
  /** Nombre maximal de NOUVELLES tentatives après la première (défaut 2). */
  maxReprises?: number;
  /** Base de l'attente exponentielle en ms (défaut 200). */
  baseMs?: number;
  /** Plafond d'une attente en ms, `Retry-After` compris (défaut 5000). */
  plafondMs?: number;
}

export interface OptionsCoupeCircuit {
  /** Échecs consécutifs (rejouables) avant ouverture (défaut 5). */
  seuilEchecs?: number;
  /** Durée d'ouverture avant un essai de rétablissement, en ms (défaut 30000). */
  dureeOuvertureMs?: number;
}

export interface OptionsClient {
  /** Adresse de base de la passerelle CORE-MESH (ex. https://core.example). */
  baseUrl: string;
  sourceBloc: SourceBloc;
  sourceVersion: SourceVersion;
  /** Interrupteur global (défaut true). `false` : aucun appel réseau, résultat DESACTIVE. */
  active?: boolean;
  /** Jeton porteur (JWT) de l'utilisateur ou du service. */
  jeton?: SourceValeur;
  /** Clé d'API de service (`X-Service-Api-Key`), pour les appels de service à service. */
  cleApiService?: SourceValeur;
  /** Organisation par défaut (`X-Organization-Id`), surchargeable par appel. */
  organisationId?: string;
  /** Délai d'une tentative en ms (défaut 5000). */
  delaiMs?: number;
  reprise?: OptionsReprise;
  coupeCircuit?: OptionsCoupeCircuit;
  /** Injection pour les tests et les plateformes sans `fetch` global. */
  fetch?: typeof fetch;
  /** Générateur d'identifiants (défaut : crypto.randomUUID). */
  genererId?: () => string;
  /** Horloge en ms (défaut : Date.now). */
  maintenant?: () => number;
  /** Attente (défaut : setTimeout). */
  attendre?: (ms: number) => Promise<void>;
  /** Tirage aléatoire [0,1) pour la gigue (défaut : Math.random). */
  aleatoire?: () => number;
  /** Journal facultatif : ne reçoit JAMAIS de jeton ni de clé. */
  journal?: (entree: EntreeJournal) => void;
}

export interface EntreeJournal {
  niveau: 'info' | 'warn';
  evenement: 'tentative_echouee' | 'circuit_ouvert' | 'circuit_referme' | 'appel_coupe';
  methode: string;
  chemin: string;
  correlationId: string;
  httpStatus?: number;
  raison?: RaisonNonDisponible;
  tentative?: number;
}

export interface OptionsAppel {
  methode?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  chemin: string;
  corps?: unknown;
  /** Obligatoire de fait pour les écritures : généré si absent, CONSTANT entre reprises. */
  cleIdempotence?: string;
  organisationId?: string;
  correlationId?: string;
  /** Requête de query string (valeurs encodées par le SDK). */
  query?: Readonly<Record<string, string | number | boolean | undefined>>;
  /** Délai propre à cet appel (sinon `delaiMs` du client). */
  delaiMs?: number;
}
