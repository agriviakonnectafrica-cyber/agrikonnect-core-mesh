/**
 * IdentityContextPort — d'où vient l'identité de l'utilisateur.
 *
 * Charte AgriKonnect § 2.1 et § 6.5 : V1 reste PROPRIÉTAIRE de l'identité, des
 * sessions, des adhésions et du RBAC. Ce service de communication n'en est que
 * CONSOMMATEUR. Le port isole cette dépendance derrière un contrat unique ;
 * l'adaptateur est choisi par `IDENTITY_PROVIDER` :
 *
 *  - `local_dev` : développement local autonome. Jeton Supabase vérifié par
 *    Supabase Auth ; contexte tiré des identités de développement ou de
 *    l'annuaire de communication — JAMAIS des tables V1. Accès ouvert
 *    `DEV_OPEN_ACCESS` possible (poste ou Wi-Fi local privé). Interdit en
 *    production (refus au démarrage).
 *  - `v1_http` : identité résolue par HTTP auprès de V1 (`GET /api/v1/me`, jeton
 *    de l'utilisateur relayé tel quel). AUCUNE lecture SQL des tables
 *    d'identité V1 (profiles, memberships, organizations).
 *  - `core_mesh` : même contrat, servi par la passerelle CORE-MESH (§ 9.4 : la
 *    passerelle valide les jetons sans devenir propriétaire de l'identité).
 *
 * Contrat de sortie — « contexte d'identité », même forme pour les 3 adaptateurs :
 *   { id, email, phone, status, deletedAt, emailVerifiedAt, phoneVerifiedAt,
 *     firstName, lastName, locale, avatarUrl,
 *     memberships: [{ organizationId, roles, permissions, organization: { id, type, name, slug, countryCode } }] }
 * (seules les adhésions ACTIVES d'organisations non supprimées). `permissions`
 * (facultatif) : permissions de communication fournies par la source ; vide =
 * calcul local à partir des rôles.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { env } from '../config/env.js';
import { ApiError } from '../shared/errors/ApiError.js';
import { logger } from '../shared/http/logger.js';
import { avecEspacePersonnel } from '../shared/espacesPersonnels.js';

const RACINE_BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const FOURNISSEURS_IDENTITE = Object.freeze(['local_dev', 'v1_http', 'core_mesh']);

/* ───────────────────────────── local_dev ───────────────────────────── */

/**
 * Identités de développement : fichier JSON local (`DEV_IDENTITIES_FILE`,
 * modèle `dev/identites.example.json`). Lu à chaque appel (modifiable sans
 * redémarrer) ; absent = aucune identité déclarée.
 */
export const chargerIdentitesDev = (chemin = env.DEV_IDENTITIES_FILE) => {
  const absolu = path.isAbsolute(chemin) ? chemin : path.join(RACINE_BACKEND, chemin);
  if (!fs.existsSync(absolu)) return [];
  try {
    const brut = JSON.parse(fs.readFileSync(absolu, 'utf8'));
    return Array.isArray(brut?.identities) ? brut.identities : [];
  } catch (erreur) {
    logger.warn(`[identité local_dev] fichier d'identités illisible (${chemin}) : ${erreur.message}`);
    return [];
  }
};

/** Identité de développement → contexte d'identité (même forme que V1 /me). */
export const contexteDepuisIdentiteDev = (entree) => {
  if (!entree?.userId) return null;
  const verifie = new Date(0);
  return {
    id: String(entree.userId),
    email: entree.email ?? null,
    phone: entree.phone ?? null,
    status: entree.status ?? 'ACTIVE',
    deletedAt: null,
    emailVerifiedAt: entree.emailVerified === false ? null : verifie,
    phoneVerifiedAt: entree.phoneVerified ? verifie : null,
    firstName: entree.firstName ?? '',
    lastName: entree.lastName ?? '',
    locale: entree.locale ?? 'fr',
    avatarUrl: entree.avatarUrl ?? null,
    memberships: (entree.organizations ?? []).map((o) => ({
      organizationId: String(o.id),
      roles: Array.isArray(o.roles) ? o.roles : [],
      permissions: Array.isArray(o.permissions) ? o.permissions : [],
      status: 'ACTIVE',
      organization: {
        id: String(o.id), type: o.type ?? null, name: o.name ?? '', slug: o.slug ?? null,
        countryCode: o.countryCode ?? null, publicProfile: o.publicProfile ?? true,
      },
    })),
  };
};

/**
 * `local_dev` uniquement : projette dans l'annuaire de communication toutes
 * les identités de développement DÉCLARÉES (pas seulement celles qui ont déjà
 * fait une requête), afin qu'elles soient proposées comme contacts. Sans effet
 * avec `v1_http` / `core_mesh` (V1 alimente alors l'annuaire via
 * `/integration/directory`). Projection limitée par `synchroniserContexte`.
 */
export const annoncerIdentitesDev = async ({ fournisseur = env.identityProvider, identitesDev, annuaire } = {}) => {
  if (fournisseur !== 'local_dev') return 0;
  const liste = identitesDev ? identitesDev() : chargerIdentitesDev();
  if (!liste.length) return 0;
  const { synchroniserContexte } = annuaire ?? (await import('./directoryPort.js'));
  let n = 0;
  for (const entree of liste) {
    const brut = contexteDepuisIdentiteDev(entree);
    // MSG-01 levée : l'espace personnel est projeté avec l'identité.
    const contexte = brut ? avecEspacePersonnel(brut) : null;
    // eslint-disable-next-line no-await-in-loop
    if (contexte && (await synchroniserContexte(contexte, { source: 'dev' }))) n += 1;
  }
  return n;
};

/**
 * Adaptateur de développement local — AUCUNE lecture des tables V1.
 *  - Jeton : vérifié par Supabase Auth (fournisseur d'identité de V1, pas une
 *    table) ; le contexte vient de l'identité de développement déclarée, sinon
 *    de l'annuaire de communication (projection alimentée par les contextes
 *    déjà reçus et par V1 via `/integration/directory`).
 *  - Accès ouvert : identité de développement, sinon annuaire.
 * Interdit en production (refus au démarrage).
 */
export const creerAdaptateurLocal = ({ supabaseClient, annuaire, identitesDev } = {}) => {
  const supabaseDe = async () => supabaseClient ?? (await import('../config/supabase.js')).supabase;
  const annuaireDe = async () => annuaire ?? (await import('./directoryPort.js'));
  const identites = () => (identitesDev ? identitesDev() : chargerIdentitesDev());

  const chargerContexte = async (userId) => {
    if (!userId) return null;
    const declaree = identites().find((i) => String(i.userId) === String(userId));
    if (declaree) return { contexte: contexteDepuisIdentiteDev(declaree), source: 'dev' };
    const projete = await (await annuaireDe()).lireIdentite(userId);
    return projete ? { contexte: projete, source: 'identity_context' } : null;
  };

  return {
    nom: 'local_dev',
    accesOuvertPermis: true,
    /** `{ utilisateurAuth, profil, source }` ; `null` si le jeton est invalide. */
    async resoudreJeton(jeton) {
      const supabase = await supabaseDe();
      const { data, error } = await supabase.auth.getUser(jeton);
      if (error || !data?.user) return null;
      const trouve = await chargerContexte(data.user.id);
      if (!trouve) return { utilisateurAuth: data.user, profil: null };
      // Vérifications d'e-mail / téléphone : celles de Supabase Auth font foi.
      const profil = {
        ...trouve.contexte,
        email: data.user.email ?? trouve.contexte.email,
        emailVerifiedAt: data.user.email_confirmed_at ? new Date(data.user.email_confirmed_at) : trouve.contexte.emailVerifiedAt,
        phoneVerifiedAt: data.user.phone_confirmed_at ? new Date(data.user.phone_confirmed_at) : trouve.contexte.phoneVerifiedAt,
      };
      return { utilisateurAuth: data.user, profil, source: trouve.source };
    },
    /** Contexte par identifiant (accès ouvert local, relecture temps réel). */
    async resoudreUtilisateur(userId) {
      return (await chargerContexte(userId))?.contexte ?? null;
    },
    /** Source du dernier contexte résolu pour `userId` (journal de projection). */
    async sourceDe(userId) {
      return (await chargerContexte(userId))?.source ?? null;
    },
    /** Q16-A : aucun cache d'identité dans cet adaptateur, rien à oublier. */
    oublierUtilisateur: () => 0,
  };
};

/* ─────────────────────── v1_http / core_mesh ─────────────────────── */

const empreinte = (jeton) => createHash('sha256').update(String(jeton)).digest('hex');

/**
 * Traduit la réponse `GET /me` de V1 (`{ data: { user: { id, email, phone,
 * firstName, lastName, locale, avatarUrl, emailVerified, phoneVerified,
 * organizations: [{ id, name, slug, type, countryCode, roles }] } } }`) en
 * contexte d'identité. Une réponse 200 de V1 vaut profil ACTIF : V1 refuse
 * lui-même (403) un compte suspendu ou supprimé.
 */
export const contexteDepuisMeV1 = (corps) => {
  const user = corps?.data?.user ?? corps?.user ?? null;
  if (!user?.id) return null;
  const maintenant = new Date(0);
  return {
    id: String(user.id),
    email: user.email ?? null,
    phone: user.phone ?? null,
    status: 'ACTIVE',
    deletedAt: null,
    emailVerifiedAt: user.emailVerified ? maintenant : null,
    phoneVerifiedAt: user.phoneVerified ? maintenant : null,
    firstName: user.firstName ?? '',
    lastName: user.lastName ?? '',
    locale: user.locale ?? 'fr',
    avatarUrl: user.avatarUrl ?? null,
    memberships: (user.organizations ?? []).map((o) => ({
      organizationId: String(o.id),
      roles: Array.isArray(o.roles) ? o.roles : [],
      permissions: Array.isArray(o.permissions) ? o.permissions : [],
      status: 'ACTIVE',
      organization: { id: String(o.id), type: o.type ?? null, name: o.name ?? '', slug: o.slug ?? null, countryCode: o.countryCode ?? null },
    })),
  };
};

/**
 * Adaptateur HTTP : le jeton de l'utilisateur est relayé à V1 (ou à la
 * passerelle CORE-MESH), qui seule le valide. Petit cache mémoire par
 * EMPREINTE de jeton (jamais le jeton) pour les relectures temps réel.
 */
export const creerAdaptateurHttp = ({
  nom,
  baseUrl,
  chemin,
  delaiMs = env.IDENTITY_HTTP_TIMEOUT_MS,
  ttlCacheMs = env.IDENTITY_CACHE_TTL_MS,
  fetchImpl = globalThis.fetch,
  horloge = () => Date.now(),
}) => {
  if (!baseUrl) throw new Error(`IdentityContextPort ${nom} : URL de base absente`);
  const url = new URL(chemin, baseUrl).toString();
  const cache = new Map();

  const appelerMe = async (jeton) => {
    const cle = empreinte(jeton);
    const enCache = cache.get(cle);
    if (enCache && enCache.expire > horloge()) return enCache.valeur;

    let reponse;
    try {
      reponse = await fetchImpl(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${jeton}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(delaiMs),
      });
    } catch (erreur) {
      logger.warn(`[identité ${nom}] fournisseur injoignable : ${erreur.name}`);
      throw new ApiError(503, 'Service d’identité indisponible', { code: 'IDENTITY_UNAVAILABLE' });
    }
    if (reponse.status === 401) return null;
    if (reponse.status === 403) throw ApiError.forbidden('Compte suspendu ou sans accès applicatif.');
    if (!reponse.ok) {
      logger.warn(`[identité ${nom}] réponse ${reponse.status}`);
      throw new ApiError(503, 'Service d’identité indisponible', { code: 'IDENTITY_UNAVAILABLE' });
    }
    const valeur = contexteDepuisMeV1(await reponse.json().catch(() => null));
    if (ttlCacheMs > 0 && valeur) {
      cache.set(cle, { valeur, expire: horloge() + ttlCacheMs });
      if (cache.size > 5000) cache.delete(cache.keys().next().value);
    }
    return valeur;
  };

  return {
    nom,
    accesOuvertPermis: false,
    async resoudreJeton(jeton) {
      const profil = await appelerMe(jeton);
      return profil ? { utilisateurAuth: { id: profil.id, email: profil.email, phone: profil.phone }, profil } : null;
    },
    /**
     * Sans jeton, aucune résolution par identifiant : V1 n'expose pas de
     * contrat d'annuaire service-à-service (point OUVERT, voir
     * INTEGRATION-V1-V10-COREMESH.md). Avec le jeton de la session, relecture
     * contrôlée par V1.
     */
    async resoudreUtilisateur(userId, { jeton } = {}) {
      if (!jeton) return null;
      const profil = await appelerMe(jeton);
      return profil && profil.id === userId ? profil : null;
    },
    viderCache: () => cache.clear(),
    /**
     * Q16-A — révocation reçue de V1 (`POST /integration/sessions/revoke`) :
     * oublie TOUTES les entrées du cache (30 s) appartenant à `userId`. Le
     * prochain usage d'un de ses jetons est revalidé par V1, qui le refuse si
     * sa session a été révoquée. Renvoie le nombre d'entrées retirées.
     */
    oublierUtilisateur: (userId) => {
      let retirees = 0;
      for (const [cle, entree] of cache) {
        if (entree.valeur?.id === userId) {
          cache.delete(cle);
          retirees += 1;
        }
      }
      return retirees;
    },
  };
};

/* ───────────────────────────── Sélection ───────────────────────────── */

export const creerPortIdentite = (fournisseur = env.identityProvider, options = {}) => {
  switch (fournisseur) {
    case 'local_dev':
      return creerAdaptateurLocal(options);
    case 'v1_http':
      return creerAdaptateurHttp({ nom: 'v1_http', baseUrl: env.V1_IDENTITY_BASE_URL, chemin: env.V1_IDENTITY_ME_PATH, ...options });
    case 'core_mesh':
      return creerAdaptateurHttp({ nom: 'core_mesh', baseUrl: env.CORE_MESH_GATEWAY_URL, chemin: env.CORE_MESH_IDENTITY_PATH, ...options });
    default:
      throw new Error(`IDENTITY_PROVIDER inconnu : ${fournisseur}`);
  }
};

/**
 * Levée de MSG-01 : tout contexte résolu, quel que soit l'adaptateur, porte
 * l'espace de communication PERSONNEL de la personne
 * (`shared/espacesPersonnels.js`). Un indépendant (aucune organisation) a donc
 * un contexte de communication valide sans `X-Organization-Id`.
 */
export const avecEspacesPersonnels = (port) => {
  if (!port || port.espacesPersonnels) return port;
  return {
    ...port,
    espacesPersonnels: true,
    async resoudreJeton(...args) {
      const resolu = await port.resoudreJeton(...args);
      return resolu?.profil ? { ...resolu, profil: avecEspacePersonnel(resolu.profil) } : resolu;
    },
    async resoudreUtilisateur(...args) {
      return avecEspacePersonnel(await port.resoudreUtilisateur(...args));
    },
  };
};

let portCourant = null;

/** Port actif (créé à la première utilisation, selon `IDENTITY_PROVIDER`). */
export const portIdentite = () => {
  portCourant ??= avecEspacesPersonnels(creerPortIdentite());
  return portCourant;
};

/** Tests uniquement : remplace l'adaptateur actif (`null` = retour à la configuration). */
export const definirPortIdentite = (port) => {
  portCourant = port ? avecEspacesPersonnels(port) : null;
};
