/**
 * Normalisation des erreurs HTTP en problème RFC 9457.
 *
 * Les services CORE-MESH servent le format RFC 9457 au client qui envoie
 * `Accept: application/problem+json` (ce que fait le SDK), et le format D08
 * historique sinon. Le SDK accepte les deux et rend TOUJOURS un `ProblemeHttp`
 * homogène, pour que les 10 versions traitent une seule forme d'erreur.
 */
import type { ProblemeHttp } from './types';

/** Lecture sûre d'un membre texte. */
function texte(objet: Record<string, unknown>, cle: string): string | undefined {
  const valeur = objet[cle];
  return typeof valeur === 'string' ? valeur : undefined;
}

/**
 * Construit un problème à partir du statut et du corps reçu (déjà parsé ou non).
 * Aucun contenu non attendu n'est recopié : seuls les membres connus passent.
 */
export function normaliserProbleme(status: number, corps: unknown): ProblemeHttp {
  const objet = corps && typeof corps === 'object' && !Array.isArray(corps) ? (corps as Record<string, unknown>) : {};
  const code = texte(objet, 'code');
  const probleme: ProblemeHttp = {
    type: texte(objet, 'type') ?? (code ? `urn:agrikonnect:core-mesh:error:${code}` : 'about:blank'),
    title: texte(objet, 'title') ?? code ?? `HTTP ${status}`,
    status: typeof objet.status === 'number' ? objet.status : status
  };
  const detail = texte(objet, 'detail') ?? texte(objet, 'message');
  if (detail !== undefined) probleme.detail = detail.slice(0, 500);
  const instance = texte(objet, 'instance');
  if (instance !== undefined) probleme.instance = instance;
  if (code !== undefined) probleme.code = code;
  if (typeof objet.retryable === 'boolean') probleme.retryable = objet.retryable;
  const correlationId = texte(objet, 'correlationId');
  if (correlationId !== undefined) probleme.correlationId = correlationId;
  return probleme;
}
