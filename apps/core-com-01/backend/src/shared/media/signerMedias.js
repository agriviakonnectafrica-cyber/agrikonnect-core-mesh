/**
 * Signature des URL de lecture des médias (bucket privé des médias).
 *
 * Extrait de l'ancien module statuts (retiré de COMP-05 le 2026-12-16) : le
 * profil de communication s'en sert pour l'avatar. Une URL signée expire au
 * bout d'une heure ; sans stockage configuré, aucune URL n'est produite.
 */
import { supabaseAdmin } from '../../config/supabase.js';
import { env } from '../../config/env.js';
import { logger } from '../http/logger.js';

/** Durée de validité d'une URL de lecture signée, en secondes. */
export const TTL_URL_MEDIA_SECONDES = 3600;

/**
 * URL de lecture signées pour une liste de clés de stockage.
 *
 * @param {Array<string|null|undefined>} cles  Clés de stockage (les vides sont ignorées).
 * @returns {Promise<Map<string, string>>} clé → URL signée ; carte vide si le stockage est absent ou en panne.
 */
export const signerMedias = async (cles) => {
  const uniques = [...new Set(cles.filter(Boolean))];
  const urls = new Map();
  if (!uniques.length || !supabaseAdmin) return urls;
  try {
    const { data, error } = await supabaseAdmin.storage.from(env.SUPABASE_BUCKET_MEDIA).createSignedUrls(uniques, TTL_URL_MEDIA_SECONDES);
    if (error) throw new Error(error.message);
    for (const ligne of data ?? []) if (ligne?.path && ligne?.signedUrl) urls.set(ligne.path, ligne.signedUrl);
  } catch (erreur) {
    // Jamais bloquant : le profil s'affiche sans avatar plutôt que d'échouer.
    logger.warn('[médias] signature des URL impossible :', erreur?.message ?? erreur);
  }
  return urls;
};
