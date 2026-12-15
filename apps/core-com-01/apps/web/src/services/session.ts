import type { PublicUser, Session } from './types';

/**
 * Détenteur unique de la session.
 *
 * - les jetons vivent en mémoire + `sessionStorage` UNIQUEMENT (audit WM-M1) :
 *   jamais dans `localStorage` (qui survit à la fermeture du navigateur et
 *   ferait d'une injection de script une prise de session durable), jamais
 *   dans le state Zustand, donc jamais sérialisés dans un log ou un snapshot ;
 *   conséquence assumée : fermer l'onglet ferme la session ;
 * - le refresh est rotatif (AUTH-05) : chaque rafraîchissement remplace les
 *   deux jetons. Un seul refresh à la fois — les 401 simultanés attendent la
 *   même promesse (`pendingRefresh`).
 */

const ACCESS_KEY = 'agrikonnect.accessToken';
const REFRESH_KEY = 'agrikonnect.refreshToken';
const PROFILE_KEY = 'agrikonnect.profile';
const MFA_PROOF_KEY = 'agrikonnect.mfaProof';

/**
 * Audit C-03 — preuve de second facteur délivrée par l'API après un code
 * valide. Liée à la session Supabase (`session_id`, stable au refresh) : elle
 * survit au rafraîchissement des jetons et disparaît à la déconnexion.
 */
let mfaProof: string | null = null;

let accessToken: string | null = null;
let refreshToken: string | null = null;
let expiresAt: number | null = null;
let pendingRefresh: Promise<string | null> | null = null;
let refreshHandler: ((token: string) => Promise<Session | null>) | null = null;

/** Clés de session : jamais persistées dans `localStorage`. */
export const CLES_SESSION = [ACCESS_KEY, REFRESH_KEY, PROFILE_KEY, MFA_PROOF_KEY] as const;

/**
 * Migration unique des versions antérieures, qui écrivaient AUSSI dans
 * `localStorage` : la valeur est reprise dans `sessionStorage` (la session en
 * cours n'est pas coupée), puis la copie persistante est EFFACÉE.
 */
export function migrerStockageHerite(): void {
  try {
    for (const cle of CLES_SESSION) {
      const herite = localStorage.getItem(cle);
      if (herite === null) continue;
      if (sessionStorage.getItem(cle) === null) sessionStorage.setItem(cle, herite);
      localStorage.removeItem(cle);
    }
  } catch {
    // stockage désactivé : rien à migrer
  }
}

function readStorage(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // quota dépassé ou stockage désactivé : la session reste en mémoire
  }
}

function removeStorage(key: string): void {
  try {
    sessionStorage.removeItem(key);
    localStorage.removeItem(key); // reliquat éventuel d'une version antérieure
  } catch {
    // ignore
  }
}

export const sessionStore = {
  get accessToken() {
    return accessToken;
  },
  get refreshToken() {
    return refreshToken;
  },
  get expiresAt() {
    return expiresAt;
  },
  get mfaProof() {
    return mfaProof;
  },

  /** Enregistre la preuve délivrée par `mfa/confirm` ou `mfa/verify`. */
  setMfaProof(proof: string | null | undefined): void {
    if (!proof) return;
    mfaProof = proof;
    writeStorage(MFA_PROOF_KEY, proof);
  },

  /** Jeton encore valable avec une marge de 30 s (l'accès dure ≤ 15 min côté serveur). */
  isFresh(): boolean {
    if (!accessToken || !expiresAt) return false;
    return Date.now() < expiresAt - 30_000;
  },

  set(session: Session): void {
    accessToken = session.accessToken;
    refreshToken = session.refreshToken;
    expiresAt = Date.now() + Number(session.expiresIn ?? 900) * 1000;
    writeStorage(ACCESS_KEY, session.accessToken);
    if (session.refreshToken) writeStorage(REFRESH_KEY, session.refreshToken);
    // Connexion à second facteur : nouvelle preuve. Un refresh n'en porte pas : on garde l'actuelle.
    if (session.mfaProof) sessionStore.setMfaProof(session.mfaProof);
  },

  async restore(): Promise<{ accessToken: string | null; refreshToken: string | null }> {
    migrerStockageHerite();
    const storedAccess = readStorage(ACCESS_KEY);
    const storedRefresh = readStorage(REFRESH_KEY);
    accessToken = storedAccess;
    refreshToken = storedRefresh;
    mfaProof = readStorage(MFA_PROOF_KEY);
    expiresAt = null; // inconnu jusqu'au premier refresh
    return { accessToken: storedAccess, refreshToken: storedRefresh };
  },

  async clear(): Promise<void> {
    accessToken = null;
    refreshToken = null;
    expiresAt = null;
    pendingRefresh = null;
    mfaProof = null;
    removeStorage(ACCESS_KEY);
    removeStorage(REFRESH_KEY);
    removeStorage(MFA_PROOF_KEY);
  },

  /** Enregistré par le store d'authentification : appelé au premier 401. */
  setRefreshHandler(handler: ((token: string) => Promise<Session | null>) | null): void {
    refreshHandler = handler;
  },

  /** Un seul refresh en vol ; les autres appelants réutilisent la même promesse. */
  async refresh(): Promise<string | null> {
    if (pendingRefresh) return pendingRefresh;
    if (!refreshToken || !refreshHandler) return null;

    const token = refreshToken;
    pendingRefresh = (async () => {
      try {
        const next = await refreshHandler?.(token);
        if (!next) {
          await sessionStore.clear();
          return null;
        }
        sessionStore.set(next);
        return next.accessToken;
      } catch {
        await sessionStore.clear();
        return null;
      } finally {
        pendingRefresh = null;
      }
    })();

    return pendingRefresh;
  },
};

export const profileStorage = {
  async save(user: PublicUser): Promise<void> {
    try {
      sessionStorage.setItem(PROFILE_KEY, JSON.stringify(user));
    } catch {
      // ignore
    }
  },
  async load(): Promise<PublicUser | null> {
    const raw = readStorage(PROFILE_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as PublicUser;
    } catch {
      return null;
    }
  },
  async clear(): Promise<void> {
    removeStorage(PROFILE_KEY);
  },
};
