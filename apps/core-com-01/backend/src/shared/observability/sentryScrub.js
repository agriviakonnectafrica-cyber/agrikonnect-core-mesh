/**
 * Supervision des erreurs (Sentry) — règles de confidentialité, FONCTIONS PURES.
 *
 * Aucune donnée d'authentification ni secret ne doit quitter l'API :
 *  - en-têtes masqués : Authorization, Cookie, Set-Cookie, x-service-token,
 *    x-mfa-proof, x-api-key ;
 *  - champs masqués dans les corps, la query et les données annexes : mots de
 *    passe, jetons, codes OTP/MFA, secrets, clés ;
 *  - utilisateur réduit à son identifiant technique (ni e-mail, ni IP, ni nom).
 *
 * Seules les erreurs que l'API renvoie en 5xx sont signalées : les erreurs
 * client attendues (400, 401, 403, 404, 409, 422, 429…) ne le sont jamais.
 */

export const MASQUE = '[masqué]';

export const ENTETES_SENSIBLES = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-service-token',
  'x-mfa-proof',
  'x-api-key',
  'proxy-authorization',
]);

/** Clé dont la valeur doit être masquée (corps, query, extra, breadcrumbs). */
export const cleSensible = (cle) => {
  const k = String(cle ?? '');
  return (
    /pass(word|wd)?|mot.?de.?passe|mdp|secret|token|authorization|cookie|otp|mfa|api[-_]?key|private[-_]?key|dsn/i.test(k)
    || /^(code|pin|cvv|signature)$/i.test(k)
  );
};

/** Copie profonde avec masquage des clés sensibles (profondeur bornée). */
export const masquerProfond = (valeur, profondeur = 0) => {
  if (profondeur > 8 || valeur === null || typeof valeur !== 'object') return valeur;
  if (Array.isArray(valeur)) return valeur.map((v) => masquerProfond(v, profondeur + 1));
  const sortie = {};
  for (const [k, v] of Object.entries(valeur)) {
    sortie[k] = cleSensible(k) ? MASQUE : masquerProfond(v, profondeur + 1);
  }
  return sortie;
};

const masquerEntetes = (entetes) => {
  if (!entetes || typeof entetes !== 'object') return entetes;
  const sortie = {};
  for (const [k, v] of Object.entries(entetes)) {
    sortie[k] = ENTETES_SENSIBLES.has(k.toLowerCase()) || cleSensible(k) ? MASQUE : v;
  }
  return sortie;
};

/** Masque les paramètres sensibles d'une query string (`a=1&token=x`). */
export const masquerQuery = (query) => {
  if (typeof query !== 'string') return masquerProfond(query);
  return query
    .split('&')
    .map((paire) => {
      const [cle] = paire.split('=');
      return cleSensible(decodeURIComponent(cle ?? '')) ? `${cle}=${MASQUE}` : paire;
    })
    .join('&');
};

const masquerCorps = (data) => {
  if (typeof data === 'string') {
    try {
      return JSON.stringify(masquerProfond(JSON.parse(data)));
    } catch {
      // Corps non JSON : rien d'exploitable ne doit sortir.
      return data.length > 0 ? MASQUE : data;
    }
  }
  return masquerProfond(data);
};

/** `beforeSend` / `beforeSendTransaction` : nettoie un événement avant envoi. */
export const nettoyerEvenement = (evenement) => {
  if (!evenement || typeof evenement !== 'object') return evenement;
  const e = { ...evenement };

  if (e.request) {
    e.request = { ...e.request };
    e.request.headers = masquerEntetes(e.request.headers);
    delete e.request.cookies;
    if (e.request.data !== undefined) e.request.data = masquerCorps(e.request.data);
    if (e.request.query_string !== undefined) e.request.query_string = masquerQuery(e.request.query_string);
    if (e.request.env) delete e.request.env;
  }

  // Utilisateur : identifiant technique seulement (aucune donnée personnelle).
  if (e.user) e.user = e.user.id ? { id: e.user.id } : undefined;

  if (e.extra) e.extra = masquerProfond(e.extra);
  if (e.contexts) e.contexts = masquerProfond(e.contexts);
  if (Array.isArray(e.breadcrumbs)) e.breadcrumbs = e.breadcrumbs.map(nettoyerFilAriane);

  return e;
};

/** `beforeBreadcrumb` : masque les données des fils d'Ariane (requêtes HTTP, consoles). */
export const nettoyerFilAriane = (fil) => {
  if (!fil || typeof fil !== 'object') return fil;
  const f = { ...fil };
  if (f.data) {
    f.data = masquerProfond(f.data);
    if (typeof f.data.url === 'string' && f.data.url.includes('?')) {
      const [base, query] = f.data.url.split('?');
      f.data.url = `${base}?${masquerQuery(query)}`;
    }
  }
  return f;
};

/**
 * Faut-il signaler cette erreur à Sentry ? Oui si, et seulement si, l'API la
 * renvoie en 5xx. `normaliser` est la classification de `errorHandler.js`
 * (même règle que la réponse HTTP : une erreur Prisma de doublon → 409 → non).
 */
export const doitSignaler = (erreur, normaliser) => {
  try {
    return normaliser(erreur, 'fr').status >= 500;
  } catch {
    return true;
  }
};
