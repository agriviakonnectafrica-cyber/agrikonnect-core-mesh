/**
 * Détection d'une URL injoignable depuis l'Internet (machine locale ou réseau privé).
 *
 * Extrait de l'ancien `senderId.js` (module SMS retiré de COMP-05 le 2026-12-16) :
 * la validation de l'e-mail s'en sert pour AVERTIR — jamais bloquer — quand une
 * URL de webhook pointe vers la machine locale. En développement, c'est un choix
 * légitime ; hors de cette machine, l'URL est injoignable.
 *
 * Module pur : aucun import, testable seul.
 */

/**
 * Une URL est-elle locale (localhost, boucle locale, réseaux privés RFC 1918) ?
 *
 * @param {string} url
 * @returns {boolean} `false` aussi pour une URL invalide (déjà refusée par Zod).
 */
export const isLocalUrl = (url) => {
  try {
    const { hostname } = new URL(String(url));
    return (
      hostname === 'localhost'
      || hostname === '127.0.0.1'
      || hostname === '::1'
      || hostname === '[::1]'
      || hostname.endsWith('.localhost')
      || /^192\.168\./.test(hostname)
      || /^10\./.test(hostname)
      || /^172\.(1[6-9]|2\d|3[01])\./.test(hostname)
    );
  } catch {
    // Une URL invalide est déjà refusée par le schéma Zod : rien à signaler ici.
    return false;
  }
};
