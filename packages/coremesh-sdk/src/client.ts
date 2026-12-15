/**
 * Client CORE-MESH — point d'entrée UNIQUE des 10 versions vers les 6 composants.
 *
 * Garanties :
 *  1. Ne lève jamais : `{ status: 'OK', data }` ou `{ status: 'NON_DISPONIBLE', reason }`.
 *  2. En-têtes standard sur chaque appel : `Authorization: Bearer`, `X-Organization-Id`,
 *     `X-Service-Api-Key`, `Idempotency-Key` (écritures), `X-Correlation-Id`, plus la
 *     provenance `X-Source-Bloc` / `X-Source-Version`.
 *  3. Délai par tentative, reprises bornées avec gigue, `Retry-After` respecté.
 *  4. Clé d'idempotence CONSTANTE d'une tentative à l'autre : une reprise ne
 *     double jamais une écriture.
 *  5. Coupe-circuit : CORE-MESH en panne ⇒ réponse immédiate, sans attente cumulée.
 *  6. Aucun secret (jeton, clé) dans les résultats ni dans le journal.
 *  7. Aucune dépendance Node : fonctionne côté serveur, Web et Mobile (React Native).
 */
import { CoupeCircuit } from './coupe-circuit';
import { normaliserProbleme } from './probleme';
import { STATUTS_REJOUABLES, STATUTS_SATURATION, attenteGigue, lireRetryAfter } from './reprise';
import { assertTopologie } from './topologie';
import type {
  EntreeJournal,
  OptionsAppel,
  OptionsClient,
  ProblemeHttp,
  RaisonNonDisponible,
  Resultat,
  SourceValeur
} from './types';

/** Méthodes qui modifient l'état : elles portent toujours une clé d'idempotence. */
const ECRITURES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/** Hôtes autorisés en HTTP clair (développement local uniquement). */
const HOTES_LOCAUX = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Résout une valeur sensible (constante ou fonction, éventuellement asynchrone). */
async function resoudre(source: SourceValeur | undefined): Promise<string | undefined> {
  if (source === undefined) return undefined;
  const valeur = typeof source === 'function' ? await source() : source;
  return typeof valeur === 'string' && valeur.length > 0 ? valeur : undefined;
}

/** Générateur d'identifiants par défaut (Web Crypto, disponible Node ≥ 19, navigateurs, Expo). */
function generateurParDefaut(): () => string {
  const cryptoGlobal = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof cryptoGlobal?.randomUUID !== 'function') {
    throw new Error('crypto.randomUUID indisponible : fournir `genererId` (ex. expo-crypto sur mobile).');
  }
  return () => cryptoGlobal.randomUUID!();
}

/** Valide l'adresse de base : HTTPS obligatoire hors poste local (aucun jeton en clair sur le réseau). */
function validerBaseUrl(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(`baseUrl invalide : « ${baseUrl} ».`);
  }
  const local = HOTES_LOCAUX.has(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('baseUrl doit être en HTTPS (HTTP toléré uniquement sur localhost).');
  }
  return url.toString().replace(/\/+$/, '');
}

/** Contrôle qu'une option numérique est un entier dans un intervalle. */
function entier(nom: string, valeur: number, min: number, max: number): number {
  if (!Number.isInteger(valeur) || valeur < min || valeur > max) {
    throw new Error(`${nom} doit être un entier entre ${min} et ${max}.`);
  }
  return valeur;
}

export class CoreMeshClient {
  private readonly baseUrl: string;
  private readonly delaiMs: number;
  private readonly maxReprises: number;
  private readonly baseMs: number;
  private readonly plafondMs: number;
  private readonly circuit: CoupeCircuit;
  private readonly fetchImpl: typeof fetch;
  private readonly genererId: () => string;
  private readonly maintenant: () => number;
  private readonly attendre: (ms: number) => Promise<void>;
  private readonly aleatoire: () => number;
  private readonly journal: ((entree: EntreeJournal) => void) | undefined;

  constructor(private readonly options: OptionsClient) {
    assertTopologie(options.sourceBloc, options.sourceVersion);
    this.baseUrl = validerBaseUrl(options.baseUrl);
    this.delaiMs = entier('delaiMs', options.delaiMs ?? 5_000, 100, 120_000);
    this.maxReprises = entier('reprise.maxReprises', options.reprise?.maxReprises ?? 2, 0, 10);
    this.baseMs = entier('reprise.baseMs', options.reprise?.baseMs ?? 200, 1, 60_000);
    this.plafondMs = entier('reprise.plafondMs', options.reprise?.plafondMs ?? 5_000, 1, 300_000);
    this.maintenant = options.maintenant ?? (() => Date.now());
    this.circuit = new CoupeCircuit(
      entier('coupeCircuit.seuilEchecs', options.coupeCircuit?.seuilEchecs ?? 5, 1, 1_000),
      entier('coupeCircuit.dureeOuvertureMs', options.coupeCircuit?.dureeOuvertureMs ?? 30_000, 0, 3_600_000),
      this.maintenant
    );
    const fetchGlobal = (globalThis as { fetch?: typeof fetch }).fetch;
    const fetchChoisi = options.fetch ?? fetchGlobal;
    if (!fetchChoisi) throw new Error('fetch indisponible : fournir `fetch` dans les options.');
    this.fetchImpl = fetchChoisi;
    this.genererId = options.genererId ?? generateurParDefaut();
    this.attendre = options.attendre ?? ((ms) => new Promise((resolve) => { setTimeout(resolve, ms); }));
    this.aleatoire = options.aleatoire ?? Math.random;
    this.journal = options.journal;
  }

  /** Interrupteur : équivalent SDK de `COREMESH_COMM_ENABLED`. */
  estActif(): boolean {
    return this.options.active !== false;
  }

  /** État du coupe-circuit (supervision, tableaux de bord). */
  etatCircuit(): 'FERME' | 'OUVERT' | 'SEMI_OUVERT' {
    return this.circuit.etat;
  }

  get<T>(chemin: string, appel: Omit<OptionsAppel, 'methode' | 'chemin' | 'corps'> = {}): Promise<Resultat<T>> {
    return this.appeler<T>({ ...appel, methode: 'GET', chemin });
  }

  post<T>(chemin: string, corps: unknown, appel: Omit<OptionsAppel, 'methode' | 'chemin' | 'corps'> = {}): Promise<Resultat<T>> {
    return this.appeler<T>({ ...appel, methode: 'POST', chemin, corps });
  }

  patch<T>(chemin: string, corps: unknown, appel: Omit<OptionsAppel, 'methode' | 'chemin' | 'corps'> = {}): Promise<Resultat<T>> {
    return this.appeler<T>({ ...appel, methode: 'PATCH', chemin, corps });
  }

  /** Appel générique. Ne lève jamais (toute exception interne devient NON_DISPONIBLE). */
  async appeler<T>(appel: OptionsAppel): Promise<Resultat<T>> {
    const methode = appel.methode ?? 'GET';
    let correlationId: string;
    try {
      correlationId = appel.correlationId ?? this.genererId();
    } catch {
      return { status: 'NON_DISPONIBLE', reason: 'NON_CONFIGURE', correlationId: '', tentatives: 0 };
    }
    const nonDisponible = (reason: RaisonNonDisponible, tentatives: number, extra: { httpStatus?: number; problem?: ProblemeHttp } = {}): Resultat<T> =>
      ({ status: 'NON_DISPONIBLE', reason, correlationId, tentatives, ...extra });

    if (!this.estActif()) return nonDisponible('DESACTIVE', 0);
    if (!appel.chemin.startsWith('/') || appel.chemin.startsWith('//')) return nonDisponible('NON_CONFIGURE', 0);

    let jeton: string | undefined;
    let cleApi: string | undefined;
    try {
      jeton = await resoudre(this.options.jeton);
      cleApi = await resoudre(this.options.cleApiService);
    } catch {
      return nonDisponible('NON_CONFIGURE', 0);
    }
    if (!jeton && !cleApi) return nonDisponible('NON_CONFIGURE', 0);

    if (!this.circuit.autoriser()) {
      this.tracer({ niveau: 'warn', evenement: 'appel_coupe', methode, chemin: appel.chemin, correlationId, raison: 'CIRCUIT_OUVERT' });
      return nonDisponible('CIRCUIT_OUVERT', 0);
    }

    // Clé d'idempotence calculée UNE fois : identique pour toutes les reprises.
    const cleIdempotence = ECRITURES.has(methode) ? appel.cleIdempotence ?? this.genererId() : undefined;
    const url = this.construireUrl(appel.chemin, appel.query);
    const entetes: Record<string, string> = {
      Accept: 'application/json, application/problem+json',
      'X-Correlation-Id': correlationId,
      'X-Source-Bloc': this.options.sourceBloc,
      'X-Source-Version': this.options.sourceVersion
    };
    if (jeton) entetes.Authorization = `Bearer ${jeton}`;
    if (cleApi) entetes['X-Service-Api-Key'] = cleApi;
    const organisationId = appel.organisationId ?? this.options.organisationId;
    if (organisationId) entetes['X-Organization-Id'] = organisationId;
    if (cleIdempotence) entetes['Idempotency-Key'] = cleIdempotence;
    const avecCorps = appel.corps !== undefined && methode !== 'GET';
    if (avecCorps) entetes['Content-Type'] = 'application/json';
    const delai = appel.delaiMs ?? this.delaiMs;

    let derniereRaison: RaisonNonDisponible = 'RESEAU';
    let dernierStatut: number | undefined;
    let dernierProbleme: ProblemeHttp | undefined;

    for (let tentative = 0; tentative <= this.maxReprises; tentative += 1) {
      const controleur = new AbortController();
      const minuterie = setTimeout(() => controleur.abort(), delai);
      let attenteServeur: number | null = null;
      try {
        // eslint-disable-next-line no-await-in-loop
        const reponse = await this.fetchImpl(url, {
          method: methode,
          headers: entetes,
          ...(avecCorps ? { body: JSON.stringify(appel.corps) } : {}),
          signal: controleur.signal
        });
        // eslint-disable-next-line no-await-in-loop
        const texteCorps = await reponse.text();

        if (reponse.ok) {
          let data: unknown = null;
          if (texteCorps.length > 0) {
            try {
              data = JSON.parse(texteCorps);
            } catch {
              this.circuit.neutre();
              return nonDisponible('REPONSE_INVALIDE', tentative + 1, { httpStatus: reponse.status });
            }
          }
          if (this.circuit.succes()) {
            this.tracer({ niveau: 'info', evenement: 'circuit_referme', methode, chemin: appel.chemin, correlationId });
          }
          return { status: 'OK', data: data as T, httpStatus: reponse.status, correlationId };
        }

        let corpsErreur: unknown = null;
        try { corpsErreur = texteCorps ? JSON.parse(texteCorps) : null; } catch { corpsErreur = null; }
        dernierProbleme = normaliserProbleme(reponse.status, corpsErreur);
        dernierStatut = reponse.status;

        if (!STATUTS_REJOUABLES.has(reponse.status)) {
          // Refus définitif : le service a répondu, il est donc disponible.
          this.circuit.neutre();
          return nonDisponible('REFUSE', tentative + 1, { httpStatus: reponse.status, problem: dernierProbleme });
        }
        derniereRaison = STATUTS_SATURATION.has(reponse.status) ? 'SATURE' : 'ERREUR_SERVEUR';
        attenteServeur = lireRetryAfter(reponse.headers.get('retry-after'), this.maintenant(), this.plafondMs);
      } catch (erreur) {
        derniereRaison = (erreur as { name?: string })?.name === 'AbortError' ? 'DELAI' : 'RESEAU';
        dernierStatut = undefined;
        dernierProbleme = undefined;
      } finally {
        clearTimeout(minuterie);
      }

      this.tracer({
        niveau: 'warn', evenement: 'tentative_echouee', methode, chemin: appel.chemin, correlationId,
        raison: derniereRaison, tentative: tentative + 1, ...(dernierStatut !== undefined ? { httpStatus: dernierStatut } : {})
      });
      if (tentative < this.maxReprises) {
        // eslint-disable-next-line no-await-in-loop
        await this.attendre(attenteServeur ?? attenteGigue(tentative, this.baseMs, this.plafondMs, this.aleatoire));
      }
    }

    if (this.circuit.echec()) {
      this.tracer({ niveau: 'warn', evenement: 'circuit_ouvert', methode, chemin: appel.chemin, correlationId, raison: derniereRaison });
    }
    return nonDisponible(derniereRaison, this.maxReprises + 1, {
      ...(dernierStatut !== undefined ? { httpStatus: dernierStatut } : {}),
      ...(dernierProbleme ? { problem: dernierProbleme } : {})
    });
  }

  /** Concatène base + chemin + query encodée (aucune valeur brute injectée). */
  private construireUrl(chemin: string, query: OptionsAppel['query']): string {
    const url = new URL(`${this.baseUrl}${chemin}`);
    for (const [cle, valeur] of Object.entries(query ?? {})) {
      if (valeur !== undefined) url.searchParams.set(cle, String(valeur));
    }
    return url.toString();
  }

  /** Journalise sans jamais transmettre jeton ni clé (les entrées n'en contiennent pas par construction). */
  private tracer(entree: EntreeJournal): void {
    try { this.journal?.(entree); } catch { /* un journal défaillant ne casse jamais un appel */ }
  }
}

/** Fabrique conviviale. */
export function createCoreMeshClient(options: OptionsClient): CoreMeshClient {
  return new CoreMeshClient(options);
}
