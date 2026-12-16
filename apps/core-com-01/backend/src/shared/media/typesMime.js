// @ts-check
/**
 * Types MIME des médias de communication — fonctions PURES, sans dépendance.
 *
 * Partagés par la messagerie (pièces jointes) et le profil
 * de communication (avatar). Placés dans `shared/` pour qu'aucun domaine
 * n'importe un autre domaine pour une simple table de types (portage NestJS :
 * pas de dépendance circulaire entre modules).
 *
 * Liste FERMÉE : image, note vocale, PDF. Aucune vidéo (communication audio
 * seule) : un type absent est refusé par les appelants.
 */

/** @type {Readonly<Record<string, string>>} type MIME normalisé → extension de la clé */
export const TYPES_PIECES_JOINTES = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/webm': 'webm',
  'application/pdf': 'pdf',
});

/**
 * Normalise un type MIME annoncé (`audio/webm;codecs=opus` → `audio/webm`).
 * @param {unknown} mime
 * @returns {string}
 */
export const normaliserTypeMime = (mime) => String(mime ?? '').split(';')[0].trim().toLowerCase();
