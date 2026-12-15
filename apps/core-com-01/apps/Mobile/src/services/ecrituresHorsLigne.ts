import { onlineManager } from '@tanstack/react-query';

import { ulid } from '@/lib/ulid';
import { api } from '@/services/api/http';
import { RequestError } from '@/services/api/types';
import { queryClient } from '@/services/query';

import {
  ajouterOuFusionner,
  champsEnConflit,
  classerErreur,
  delaiProchainEssai,
  prochainReveil,
  pretes,
  resumeFile,
  valeursDe,
  type EcritureEnAttente,
} from './fileEcritures';
import { stockageLocal } from './stockageLocal';

/**
 * Écritures métier HORS LIGNE (exploitations, parcelles, récoltes, profils…).
 *
 * `ecrireOuMettreEnFile` envoie tout de suite si le réseau est là ; sans réseau
 * (ou si la requête échoue faute de réseau), l'écriture est gardée sur
 * l'appareil (stockage persistant, survit à la fermeture forcée) avec sa clé
 * d'idempotence, puis rejouée automatiquement : retour du réseau, premier plan,
 * démarrage (moteur de synchronisation) et minuterie de nouvel essai.
 * La messagerie a sa propre file (OfflineSyncEngine) : inchangée.
 */

/** Message affiché quand une saisie part en file d'attente. */
export const ENREGISTRE_HORS_LIGNE =
  'Enregistré sur le téléphone (hors ligne). Envoi automatique dès le retour du réseau.';

const CLE = 'ak.ecritures-hors-ligne.v1';
const ecouteurs = new Set<(file: EcritureEnAttente[]) => void>();
let cache: EcritureEnAttente[] | null = null;
let rejeuEnCours = false;
let relancer = false;
let enCoursId: string | null = null;
let minuterie: ReturnType<typeof setTimeout> | null = null;

async function lire(): Promise<EcritureEnAttente[]> {
  if (cache) return cache;
  try {
    const brut = await stockageLocal().getItem(CLE);
    cache = brut ? (JSON.parse(brut) as EcritureEnAttente[]) : [];
  } catch {
    cache = [];
  }
  return cache;
}

/**
 * Toute modification de la file passe ici, UNE À LA FOIS : lecture, calcul,
 * écriture persistante. Sans cela, un ajout pendant un rejeu pouvait être
 * écrasé par l'écriture du rejeu (perte de saisie).
 */
let chaine: Promise<unknown> = Promise.resolve();
function modifier(calcul: (file: EcritureEnAttente[]) => EcritureEnAttente[]): Promise<EcritureEnAttente[]> {
  const suite = chaine.then(async () => {
    const nouvelle = calcul(await lire());
    await stockageLocal().setItem(CLE, JSON.stringify(nouvelle));
    cache = nouvelle; // mémoire mise à jour seulement une fois la file PERSISTÉE
    ecouteurs.forEach((f) => f(nouvelle));
    return nouvelle;
  });
  chaine = suite.catch(() => undefined);
  return suite;
}

export const listerEcritures = () => lire();
export function abonnerEcritures(f: (file: EcritureEnAttente[]) => void): () => void {
  ecouteurs.add(f);
  void lire().then(f);
  return () => ecouteurs.delete(f);
}
export { resumeFile };

export async function supprimerEcriture(id: string): Promise<void> {
  await modifier((file) => file.filter((e) => e.id !== id));
}

/** Conflit : l'utilisateur choisit d'écraser la version du serveur (une ou plusieurs écritures). */
export async function forcerEcritures(ids: string[]): Promise<void> {
  const maintenant = Date.now();
  await modifier((file) =>
    file.map((e) =>
      ids.includes(e.id) ? { ...e, forcer: true, conflit: false, refusDefinitif: false, erreur: null, prochainEssai: maintenant } : e,
    ),
  );
  await rejouerEcritures();
}

/** Vider la file (déconnexion : les écritures appartiennent au compte). */
export async function viderEcritures(): Promise<void> {
  await modifier(() => []);
}

async function envoyer<T>(e: Pick<EcritureEnAttente, 'methode' | 'url' | 'corps' | 'cleIdempotence'>): Promise<T> {
  const options = { headers: { 'Idempotency-Key': e.cleIdempotence } };
  const r =
    e.methode === 'POST'
      ? await api.post<T>(e.url, e.corps, options)
      : e.methode === 'PATCH'
        ? await api.patch<T>(e.url, e.corps, options)
        : await api.put<T>(e.url, e.corps, options);
  return r.data;
}

const statutDe = (erreur: unknown) => (erreur instanceof RequestError ? erreur.status : 0);
const codeDe = (erreur: unknown) => (erreur instanceof RequestError ? erreur.code : null);

export type ResultatEcriture<T> = { enFile: false; data: T } | { enFile: true; libelle: string };

/**
 * Écrit maintenant, ou met en file si le réseau manque. Une erreur métier
 * (validation, droits) remonte normalement au formulaire.
 */
export async function ecrireOuMettreEnFile<T>(demande: {
  methode: EcritureEnAttente['methode'];
  url: string;
  corps: unknown;
  libelle: string;
  invalider: string[][];
  /**
   * Modification : ressource à relire au rejeu et sa version chargée par le
   * formulaire (`base`). Seuls les champs envoyés sont comparés.
   */
  garde?: { url: string; extraire?: string; base: unknown };
}): Promise<ResultatEcriture<T>> {
  const cleIdempotence = ulid();
  const { garde, ...requete } = demande;
  const mettreEnFile = async () => {
    const maintenant = Date.now();
    const cles = Object.keys((requete.corps ?? {}) as Record<string, unknown>);
    const nouvelle: EcritureEnAttente = {
      id: ulid(),
      ...requete,
      cleIdempotence,
      creeLe: maintenant,
      tentatives: 0,
      prochainEssai: maintenant,
      erreur: null,
      ...(garde ? { garde: { url: garde.url, extraire: garde.extraire, avant: valeursDe(garde.base, cles) } } : {}),
    };
    // Deux modifications hors ligne du même enregistrement → une seule écriture (pas de faux conflit).
    await modifier((file) => ajouterOuFusionner(file, nouvelle, enCoursId, ulid));
    return { enFile: true as const, libelle: demande.libelle };
  };
  if (!onlineManager.isOnline()) return mettreEnFile();
  try {
    const data = await envoyer<T>({ ...requete, cleIdempotence });
    demande.invalider.forEach((queryKey) => void queryClient.invalidateQueries({ queryKey }));
    return { enFile: false, data };
  } catch (erreur) {
    // Réseau tombé pendant l'envoi : même clé → le serveur dédoublonne au rejeu.
    if (statutDe(erreur) === 0) return mettreEnFile();
    throw erreur;
  }
}

function programmerReveil(file: readonly EcritureEnAttente[]): void {
  if (minuterie) clearTimeout(minuterie);
  minuterie = null;
  const quand = prochainReveil(file);
  if (quand === null) return;
  minuterie = setTimeout(() => void rejouerEcritures(), Math.max(1_000, quand - Date.now()));
}

/**
 * Rejoue les écritures en attente (ordre de saisie). Appelé au démarrage, au
 * retour du réseau, au premier plan et par la minuterie de nouvel essai.
 * Une écriture n'est retirée de la file qu'après une réponse 2xx du serveur.
 */
export async function rejouerEcritures(): Promise<void> {
  if (rejeuEnCours) {
    relancer = true; // une demande arrivée pendant le rejeu sera traitée juste après
    return;
  }
  if (!onlineManager.isOnline()) return;
  rejeuEnCours = true;
  try {
    do {
      relancer = false;
      for (const instantane of pretes(await lire(), Date.now())) {
        // Relire l'écriture : elle a pu être supprimée (« Abandonner ») entre-temps.
        const e = (await lire()).find((x) => x.id === instantane.id);
        if (!e || e.refusDefinitif) continue;
        enCoursId = e.id;
        let issue: 'envoyee' | 'reessayer' | 'refusee';
        let message: string | null = null;
        let reseauCoupe = false;
        try {
          // Modification : relire la ressource ; si les champs ont changé ailleurs, ne pas écraser.
          if (e.garde && !e.forcer) {
            const lu = (await api.get<unknown>(e.garde.url)).data as Record<string, unknown> | null;
            const actuel = e.garde.extraire ? lu?.[e.garde.extraire] : lu;
            const champs = champsEnConflit(e.garde.avant, actuel, e.corps);
            if (champs.length > 0) {
              await modifier((file) =>
                file.map((x) =>
                  x.id === e.id
                    ? { ...x, refusDefinitif: true, conflit: true, erreur: `modifié ailleurs entre-temps (${champs.join(', ')})` }
                    : x,
                ),
              );
              continue;
            }
          }
          await envoyer(e);
          issue = 'envoyee';
        } catch (erreur) {
          const statut = statutDe(erreur);
          issue = classerErreur(statut, codeDe(erreur));
          reseauCoupe = statut === 0 || statut === 429;
          message = erreur instanceof Error ? erreur.message : String(erreur);
        } finally {
          enCoursId = null;
        }
        if (issue === 'envoyee') {
          await modifier((file) => file.filter((x) => x.id !== e.id));
          e.invalider.forEach((queryKey) => void queryClient.invalidateQueries({ queryKey }));
          continue;
        }
        await modifier((file) =>
          file.map((x) =>
            x.id === e.id
              ? {
                  ...x,
                  tentatives: x.tentatives + 1,
                  prochainEssai: Date.now() + delaiProchainEssai(x.tentatives + 1),
                  refusDefinitif: issue === 'refusee',
                  erreur: message,
                }
              : x,
          ),
        );
        // Réseau coupé ou serveur saturé : inutile d'insister maintenant. Une erreur
        // serveur sur UNE écriture ne bloque pas les suivantes (aucune ne dépend d'elle).
        if (reseauCoupe) break;
      }
    } while (relancer && onlineManager.isOnline());
  } finally {
    rejeuEnCours = false;
    programmerReveil(await lire());
  }
}
