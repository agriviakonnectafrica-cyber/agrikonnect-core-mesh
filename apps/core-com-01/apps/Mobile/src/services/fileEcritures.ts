/**
 * File des ÉCRITURES hors ligne — logique PURE (testée sous Node).
 *
 * Une création faite sans réseau (exploitation, parcelle, récolte…) est
 * gardée sur l'appareil avec sa clé d'idempotence, puis rejouée dans l'ordre
 * dès le retour du réseau. Le serveur reconnaît la clé (Idempotency-Key) :
 * un rejeu après une réponse perdue ne crée jamais de doublon.
 */

export interface EcritureEnAttente {
  id: string;
  methode: 'POST' | 'PATCH' | 'PUT';
  url: string;
  corps: unknown;
  cleIdempotence: string;
  /** Libellé affiché (« Parcelle Champ Nord »). */
  libelle: string;
  /** Clés React Query à rafraîchir après l'envoi. */
  invalider: string[][];
  creeLe: number;
  tentatives: number;
  prochainEssai: number;
  /** Refus DÉFINITIF du serveur (validation) : ne sera plus rejouée. */
  refusDefinitif?: boolean;
  erreur?: string | null;
  /**
   * MODIFICATION hors ligne : valeurs serveur des champs modifiés, telles que
   * le formulaire les a chargées. Au rejeu, la ressource est relue (`url`,
   * puis `extraire` si la réponse est enveloppée) ; si ces champs ont changé
   * ailleurs entre-temps, l'écriture est retenue en CONFLIT au lieu d'écraser.
   */
  garde?: { url: string; extraire?: string; avant: Record<string, unknown> };
  /** Conflit détecté : l'utilisateur choisit d'écraser ou d'abandonner. */
  conflit?: boolean;
  /** L'utilisateur a choisi d'écraser malgré le conflit. */
  forcer?: boolean;
}

/** Sérialisation à clés triées : deux objets égaux donnent la même chaîne. */
export function stable(valeur: unknown): string {
  if (valeur === undefined) return 'null';
  if (valeur === null || typeof valeur !== 'object') return JSON.stringify(valeur);
  if (Array.isArray(valeur)) return `[${valeur.map(stable).join(',')}]`;
  const o = valeur as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
    .join(',')}}`;
}

/** Valeurs actuelles des champs `cles` (référence pour la garde de conflit). */
export function valeursDe(source: unknown, cles: readonly string[]): Record<string, unknown> {
  const o = (source && typeof source === 'object' ? source : {}) as Record<string, unknown>;
  return Object.fromEntries(cles.map((k) => [k, o[k] ?? null]));
}

/**
 * Champs modifiés AILLEURS depuis le chargement du formulaire (vide = pas de conflit).
 * Un champ dont la valeur serveur est déjà celle envoyée n'est pas un conflit :
 * c'est le cas d'une réponse perdue (le serveur avait appliqué la modification).
 */
export function champsEnConflit(avant: Record<string, unknown>, actuel: unknown, corps?: unknown): string[] {
  const cles = Object.keys(avant);
  const maintenant = valeursDe(actuel, cles);
  const envoye = valeursDe(corps, cles);
  return cles.filter((k) => {
    const serveur = stable(maintenant[k]);
    return serveur !== stable(avant[k]) && (corps === undefined || serveur !== stable(envoye[k]));
  });
}

const fusionnable = (x: EcritureEnAttente, n: EcritureEnAttente, enCoursId: string | null) =>
  x.methode === 'PATCH' && n.methode === 'PATCH' && x.url === n.url && !x.refusDefinitif && x.tentatives === 0 && x.id !== enCoursId;

/**
 * Ajoute une écriture à la file. Une MODIFICATION du même enregistrement encore
 * jamais envoyée est FUSIONNÉE avec la précédente (une seule requête, nouvelle
 * clé d'idempotence car le corps change) : sans cela, la seconde serait vue en
 * conflit avec la première. Sinon, la référence de la garde tient compte des
 * modifications déjà en file pour ce même enregistrement.
 */
export function ajouterOuFusionner(
  file: readonly EcritureEnAttente[],
  n: EcritureEnAttente,
  enCoursId: string | null,
  nouvelleCle: () => string,
): EcritureEnAttente[] {
  const i = file.findIndex((x) => fusionnable(x, n, enCoursId));
  if (i !== -1) {
    const x = file[i];
    const fusion: EcritureEnAttente = {
      ...x,
      libelle: n.libelle,
      corps: { ...(x.corps as Record<string, unknown>), ...(n.corps as Record<string, unknown>) },
      invalider: [...x.invalider, ...n.invalider.filter((k) => !x.invalider.some((y) => stable(y) === stable(k)))],
      cleIdempotence: nouvelleCle(),
      garde: x.garde || n.garde ? { ...(n.garde ?? x.garde!), avant: { ...(n.garde?.avant ?? {}), ...(x.garde?.avant ?? {}) } } : undefined,
    };
    return file.map((y, j) => (j === i ? fusion : y));
  }
  if (n.methode === 'PATCH' && n.garde) {
    // Valeurs attendues sur le serveur une fois les modifications précédentes envoyées.
    const precedentes = file.filter((x) => x.methode === 'PATCH' && x.url === n.url && !x.refusDefinitif);
    const attendu = Object.assign({}, ...precedentes.map((x) => x.corps as Record<string, unknown>)) as Record<string, unknown>;
    const avant = Object.fromEntries(Object.entries(n.garde.avant).map(([k, v]) => [k, k in attendu ? attendu[k] ?? null : v]));
    return [...file, { ...n, garde: { ...n.garde, avant } }];
  }
  return [...file, n];
}

/** Moment du prochain essai programmé (null : rien à rejouer plus tard). */
export function prochainReveil(file: readonly EcritureEnAttente[]): number | null {
  const dates = file.filter((e) => !e.refusDefinitif).map((e) => e.prochainEssai);
  return dates.length ? Math.min(...dates) : null;
}

/** Écritures en attente pour une liste (créations POST vers `url`). */
export function enAttentePour(file: readonly EcritureEnAttente[], url: string): EcritureEnAttente[] {
  return file.filter((e) => e.methode === 'POST' && e.url === url).sort((a, b) => a.creeLe - b.creeLe);
}

export type IssueEnvoi = 'envoyee' | 'reessayer' | 'refusee';

/** Statut HTTP → issue. 0 = réseau. 409 « en cours » et 5xx/429 : on réessaie. */
export function classerReponse(statut: number): IssueEnvoi {
  if (statut >= 200 && statut < 300) return 'envoyee';
  if (statut === 0 || statut === 408 || statut === 409 || statut === 425 || statut === 429 || statut >= 500) return 'reessayer';
  return 'refusee';
}

/**
 * Classement d'une erreur de rejeu, d'après le statut ET le code machine du
 * serveur : un 409 n'est réessayé que pour « requête idempotente en cours » ;
 * un vrai conflit métier (CONFLICT…) est un refus définitif, sinon il serait
 * réessayé indéfiniment. Un 401 (session à renouveler) est réessayé.
 */
export function classerErreur(statut: number, code?: string | null): IssueEnvoi {
  if (statut === 409) return code === 'IDEMPOTENCY_REQUEST_IN_PROGRESS' ? 'reessayer' : 'refusee';
  if (statut === 401) return 'reessayer';
  return classerReponse(statut);
}

/** Attente avant le prochain essai : 5 s, 10 s, 20 s… plafonnée à 10 min. */
export const delaiProchainEssai = (tentatives: number) => Math.min(10 * 60_000, 5_000 * 2 ** Math.max(0, tentatives - 1));

/** Écritures prêtes, dans l'ordre de création (FIFO), hors refus définitifs. */
export function pretes(file: readonly EcritureEnAttente[], maintenant: number): EcritureEnAttente[] {
  return file
    .filter((e) => !e.refusDefinitif && e.prochainEssai <= maintenant)
    .sort((a, b) => a.creeLe - b.creeLe);
}

/** Résumé pour l'interface. */
export function resumeFile(file: readonly EcritureEnAttente[]) {
  const refusees = file.filter((e) => e.refusDefinitif);
  const conflits = refusees.filter((e) => e.conflit).length;
  return { enAttente: file.length - refusees.length, refusees: refusees.length, conflits, total: file.length };
}
