/**
 * Exigences CDC couvertes : SEC-02.
 *
 * Chaque identifiant renvoie à la règle appliquée dans ce fichier ; la preuve
 * exécutable correspondante est référencée dans `tests/` (voir docs/TRACEABILITY.md).
 */
import { ApiError } from '../shared/errors/ApiError.js';
import { env } from '../config/env.js';
import { portIdentite } from '../ports/identityPort.js';
import { synchroniserContexte } from '../ports/directoryPort.js';

const extractToken = (req) => {
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Bearer ')) return null;
  return header.slice(7).trim() || null;
};

/** Seul statut qui ouvre l'accès (statuts transmis par la source d'identité : ACTIVE, SUSPENDED, DELETED). */
export const STATUT_SESSION_AUTORISEE = 'ACTIVE';

/**
 * Règle UNIQUE d'accès d'un contexte d'identité, partagée par le middleware
 * HTTP, l'accès ouvert de développement et le temps réel. Renvoie l'erreur à
 * lever, ou `null` si l'accès est permis.
 *  - profil absent → 403 `profileSyncRequired` ;
 *  - tout autre statut que `ACTIVE`, ou profil supprimé (`deletedAt`) → 403,
 *    même message pour SUSPENDED et DELETED (aucun détail de statut divulgué).
 */
export const refusAccesProfil = (profile) => {
  if (!profile) {
    return ApiError.forbidden(
      'Compte inconnu de la communication : aucune organisation reçue de la source d’identité (V1 / CORE-MESH) ni déclarée en développement.',
      { profileSyncRequired: true },
    );
  }
  if (profile.status !== STATUT_SESSION_AUTORISEE || profile.deletedAt) {
    return ApiError.forbidden('Compte suspendu. Contacte le support.');
  }
  return null;
};

/**
 * Contexte applicatif d'un profil V1 ACTIF (rôles par organisation). Le profil
 * vient de l'IdentityContextPort (`IDENTITY_PROVIDER`) : base locale en
 * `local_dev`, `GET /api/v1/me` de V1 (ou de la passerelle CORE-MESH) sinon.
 */
const contexteDuProfil = (profile) => {
  const refus = refusAccesProfil(profile);
  if (refus) throw refus;
  return {
    id: profile.id,
    email: profile.email,
    phone: profile.phone,
    emailConfirmed: Boolean(profile.emailVerifiedAt),
    phoneVerified: Boolean(profile.phoneVerifiedAt),
    roles: [...new Set(profile.memberships.flatMap((m) => m.roles))],
    memberships: profile.memberships,
    profile,
  };
};

/* ─────────────── Accès ouvert de DÉVELOPPEMENT LOCAL ─────────────── */

const ADRESSES_BOUCLE_LOCALE = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const MOTIF_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Adresse PRIVÉE de réseau local (RFC 1918 / RFC 4193 / lien local), y compris
 * sous forme IPv4 mappée IPv6 (`::ffff:192.168.1.20`). Jamais une adresse publique.
 */
export const estAdresseReseauPrive = (adresse = '') => {
  const a = String(adresse).toLowerCase().replace(/^::ffff:/, '');
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (v4) {
    const [o1, o2] = [Number(v4[1]), Number(v4[2])];
    return o1 === 10 || (o1 === 172 && o2 >= 16 && o2 <= 31) || (o1 === 192 && o2 === 168);
  }
  return /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a);
};

/**
 * Une requête est « locale » seulement si la CONNEXION TCP (`socket.remoteAddress`,
 * jamais `req.ip` que `X-Forwarded-For` peut fixer) vient :
 *  - de la boucle locale (portée `loopback`, par défaut) ;
 *  - ou, avec `DEV_OPEN_ACCESS_SCOPE=lan`, d'une adresse PRIVÉE du réseau local
 *    (téléphone physique en Wi-Fi sur le même réseau que le poste) ;
 * ET qu'aucun proxy ne la relaie : derrière un proxy local, une requête
 * extérieure aurait aussi une adresse locale.
 */
export const estRequeteLocale = (req, { portee = env.DEV_OPEN_ACCESS_SCOPE } = {}) => {
  const adresse = req.socket?.remoteAddress ?? '';
  const adresseAdmise = ADRESSES_BOUCLE_LOCALE.has(adresse) || (portee === 'lan' && estAdresseReseauPrive(adresse));
  return adresseAdmise && !req.headers['x-forwarded-for'] && !req.headers.forwarded;
};

/**
 * Profil de développement visé : en-tête `X-Dev-User-Id`, sinon `DEV_USER_ID`.
 * `null` si le mode est inactif ou si aucun identifiant valable n'est fourni.
 */
export const profilDeveloppementVise = (enTete, { actif = env.devOpenAccess, parDefaut = env.DEV_USER_ID } = {}) => {
  if (!actif) return null;
  const valeur = String(enTete ?? '').trim() || parDefaut || '';
  return MOTIF_UUID.test(valeur) ? valeur : null;
};

/**
 * Rattache une requête locale sans jeton à une identité de DÉVELOPPEMENT
 * déclarée (fichier local) ou déjà connue de l'annuaire de communication.
 * Aucun compte n'est créé, aucun jeton n'est émis ; même règle d'accès qu'un
 * jeton (`refusAccesProfil`). Aucune lecture des tables V1.
 */
export const resoudreUtilisateurDeveloppement = async (userId) => {
  const port = portIdentite();
  // Accès ouvert réservé à l'adaptateur local : jamais avec une identité V1 distante.
  if (!port.accesOuvertPermis) throw ApiError.unauthorized('Token d\'authentification manquant');
  const profile = await port.resoudreUtilisateur(userId);
  if (!profile) {
    throw ApiError.unauthorized(
      `Identité de développement introuvable (DEV_USER_ID / X-Dev-User-Id) : déclare-la dans ${env.DEV_IDENTITIES_FILE} (modèle dev/identites.example.json).`,
    );
  }
  const contexte = { ...contexteDuProfil(profile), devOpenAccess: true };
  await synchroniserContexte(profile, { source: (await port.sourceDe?.(userId)) ?? 'dev' });
  return contexte;
};

const resolveUser = async (token) => {
  const resolu = await portIdentite().resoudreJeton(token);
  if (!resolu) throw ApiError.unauthorized('Token invalide ou expiré');

  const { profil: profile, source = 'identity_context' } = resolu;
  // Compte authentifié mais sans contexte de communication : aucun accès.
  if (!profile) throw refusAccesProfil(null);
  const contexte = contexteDuProfil(profile);
  // Auto-enrôlement dans l'annuaire de communication (projection propre).
  await synchroniserContexte(profile, { source });
  return contexte;
};

/**
 * Authentification : jeton relayé à la source d'identité (IdentityContextPort),
 * ou accès ouvert de développement local. Pose `req.user` (contexte d'identité).
 */
export const authenticate = async (req, _res, next) => {
  /*
   * Déjà authentifié en amont : on ne résout pas l'utilisateur deux fois.
   * C'est le cas du dépôt géospatial, où l'authentification est avancée avant
   * le parseur de corps pour qu'une requête sans jeton soit refusée sans que
   * ses (potentiellement 100) Mo soient lus. Seul un middleware
   * d'authentification pose `req.user`, donc ce raccourci ne peut pas être
   * déclenché par le client.
   */
  if (req.user) return next();
  try {
    const token = extractToken(req);
    if (!token) {
      // Développement local uniquement : requête sans jeton, depuis le poste ou le Wi-Fi local privé.
      const profilDev = estRequeteLocale(req) ? profilDeveloppementVise(req.headers['x-dev-user-id']) : null;
      if (!profilDev) throw ApiError.unauthorized('Token d\'authentification manquant');
      req.token = null;
      req.user = await resoudreUtilisateurDeveloppement(profilDev);
      return next();
    }

    req.token = token;
    req.user = await resolveUser(token);
    next();
  } catch (error) {
    next(error);
  }
};

/** Exige un compte dont l'email ou le téléphone est vérifié. */
export const requireVerified = (req, _res, next) => {
  if (!req.user?.emailConfirmed && !req.user?.phoneVerified) {
    return next(
      ApiError.forbidden('Vérifie ton téléphone ou ton email avant cette action', { accountNotVerified: true }),
    );
  }
  next();
};

const METHODES_ECRITURE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * H-07 — à monter devant un module métier : les LECTURES passent sans
 * condition, les ÉCRITURES exigent une session (`authenticate`, idempotent)
 * puis un compte vérifié. Monté au niveau du routeur principal, il couvre
 * toutes les routes d'écriture du module, y compris celles ajoutées plus tard.
 */
export const requireVerifiedForWrites = (req, res, next) => {
  if (!METHODES_ECRITURE.has(req.method)) return next();
  return authenticate(req, res, (erreur) => {
    if (erreur) return next(erreur);
    return requireVerified(req, res, next);
  });
};
