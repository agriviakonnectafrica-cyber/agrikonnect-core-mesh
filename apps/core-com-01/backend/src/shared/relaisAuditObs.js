/**
 * Relais de l'audit local de CORE-COM vers COMP-01 (CORE-OBS-01).
 *
 * Pourquoi un relais plutôt qu'un envoi direct : une grande part des actes
 * d'audit est écrite DANS une transaction métier (`audit({ db: tx })`). Un
 * envoi immédiat à OBS produirait un acte pour une opération ensuite annulée.
 * La table `comm_audit_events` sert donc d'outbox : le relais ne voit que des
 * actes COMMITÉS, les signe (Vault Transit, via le paquet core-com-links) et
 * les transmet. L'acte local reste immuable ; l'état du relais est tenu à
 * côté (`comm_audit_obs_relay`).
 *
 * Garanties :
 *  - clé d'idempotence STABLE `com01-audit-<id local>` : un relais rejoué ou
 *    deux instances concurrentes n'écrivent qu'un acte dans OBS ;
 *  - origine (Bloc, version) déclarée à l'appel, sinon défaut de l'instance ;
 *  - charge minimale (identifiants seulement : jamais old/new value, IP ni
 *    appareil) ;
 *  - un échec est compté et retenté au passage suivant, jusqu'à
 *    `maxTentatives` ; il ne bloque jamais la messagerie.
 *
 * Lettres mortes (point 2C du fondateur, 2026-12-17) : un acte qui atteint
 * `maxTentatives` sans être livré n'est JAMAIS supprimé ni modifié. Sa ligne de
 * relais reste durablement `delivered_at IS NULL AND attempts >= maxTentatives`
 * (état LETTRE MORTE, dérivé : aucune migration), avec son dernier motif. Le
 * relais émet une alerte ERROR à chaque nouvelle lettre morte, puis un rappel
 * ERROR au plus une fois par heure tant qu'il en reste. Rejeu :
 * `rejouerLettresMortes` (script `scripts/rejouer-audit-obs.mjs`), sans risque de
 * doublon dans OBS grâce à la clé d'idempotence stable. Journaux sans PII ni
 * identifiant : compteurs et codes de motif seulement.
 */

/** Nombre de tentatives avant passage en lettre morte. */
export const MAX_TENTATIVES_DEFAUT = 10;

/** Intervalle minimal entre deux rappels ERROR « lettres mortes en attente ». */
export const RAPPEL_LETTRES_MORTES_MS = 60 * 60 * 1000;

/** Filtre Prisma des lignes de relais en lettre morte. */
export const filtreLettresMortes = (maxTentatives = MAX_TENTATIVES_DEFAUT) => ({
  deliveredAt: null,
  attempts: { gte: maxTentatives },
});

/** Instant du dernier rappel « lettres mortes en attente » (par processus). */
let dernierRappel = 0;

/** Remet à zéro le rappel (tests). */
export const oublierRappelLettresMortes = () => { dernierRappel = 0; };

/** Code de motif borné, sans valeur libre (le motif vient de l'émetteur OBS). */
const codeMotif = (raison) => String(raison ?? 'INCONNU').replace(/[^A-Za-z0-9_.:-]/g, '_').slice(0, 60);
/** Code d'action OBS (`^[a-z][a-z0-9_.]{2,79}$`) dérivé de l'action locale. */
export const codeActionObs = (action) => {
  const propre = String(action ?? '').toLowerCase().replace(/[^a-z0-9_.]/g, '_').replace(/^[^a-z]+/, '');
  return (propre.length >= 3 ? propre : `comm.${propre || 'action'}`).slice(0, 80);
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Acte OBS construit à partir d'une ligne `comm_audit_events`. */
export const acteDepuisEvenement = (evenement, origineParDefaut) => ({
  actionCode: codeActionObs(evenement.action),
  resourceType: String(evenement.resource || 'COMM').slice(0, 80),
  resourceReference: String(evenement.resourceId ?? evenement.id).slice(0, 200),
  correlationId: evenement.id,
  actorReference: evenement.actorId ?? 'system',
  origine: evenement.sourceBloc && evenement.sourceVersion
    ? { sourceBloc: evenement.sourceBloc, sourceVersion: evenement.sourceVersion, declaree: true }
    : origineParDefaut,
  data: {
    auditEventId: evenement.id,
    ...(evenement.actingFor && UUID.test(evenement.actingFor) ? { organizationId: evenement.actingFor } : {}),
  },
  idempotencyKey: `com01-audit-${evenement.id}`,
  occurredAt: new Date(evenement.createdAt).toISOString(),
});

/**
 * Un passage du relais. Renvoie un compte-rendu (exposé par le planificateur).
 * Le client Prisma est passé explicitement (aucune base chargée à l'import).
 * @param {{ emetteur: { emettre: Function }, origineParDefaut: object, db: object, lot?: number, maxTentatives?: number, journal?: { error: Function } | null, maintenant?: () => number }} options
 */
export async function relayerAuditVersObs({
  emetteur, origineParDefaut, db, lot = 50, maxTentatives = MAX_TENTATIVES_DEFAUT, journal = null, maintenant = Date.now,
}) {
  const enAttente = await db.commAuditEvent.findMany({
    where: {
      OR: [
        { obsRelay: { is: null } },
        { obsRelay: { is: { deliveredAt: null, attempts: { lt: maxTentatives } } } },
      ],
    },
    include: { obsRelay: { select: { attempts: true } } },
    orderBy: { createdAt: 'asc' },
    take: lot,
  });
  let delivres = 0;
  let echecs = 0;
  let nouvellesLettresMortes = 0;
  const motifsLettresMortes = new Set();
  for (const evenement of enAttente) {
    const resultat = await emetteur.emettre(acteDepuisEvenement(evenement, origineParDefaut));
    const maintenant = new Date();
    const etat = resultat.delivered
      ? { deliveredAt: maintenant, obsAuditRecordId: resultat.auditRecordId ?? null, auditKeyId: resultat.auditKeyId, lastReason: null }
      : { lastReason: String(resultat.reason ?? 'INCONNU').slice(0, 120) };
    await db.commAuditObsRelay.upsert({
      where: { auditEventId: evenement.id },
      create: { auditEventId: evenement.id, attempts: 1, ...etat },
      update: { attempts: { increment: 1 }, ...etat },
    });
    if (resultat.delivered) {
      delivres += 1;
    } else {
      echecs += 1;
      // Cette tentative épuise le budget : l'acte passe en lettre morte.
      if ((evenement.obsRelay?.attempts ?? 0) + 1 >= maxTentatives) {
        nouvellesLettresMortes += 1;
        motifsLettresMortes.add(codeMotif(resultat.reason));
      }
    }
  }

  // Lettres mortes : alerte ERROR immédiate pour les nouvelles, rappel horaire
  // tant qu'il en reste (zéro perte silencieuse d'acte d'audit).
  const lettresMortes = await db.commAuditObsRelay.count({ where: filtreLettresMortes(maxTentatives) });
  const instant = maintenant();
  const rappelDu = lettresMortes > 0 && instant - dernierRappel >= RAPPEL_LETTRES_MORTES_MS;
  if (journal && (nouvellesLettresMortes > 0 || rappelDu)) {
    dernierRappel = instant;
    journal.error('[audit-obs] actes d’audit en lettre morte', {
      evenement: 'audit_obs.lettre_morte',
      nouvelles: nouvellesLettresMortes,
      total: lettresMortes,
      maxTentatives,
      motifs: [...motifsLettresMortes],
      procedure: 'scripts/rejouer-audit-obs.mjs',
    });
  }
  return { examines: enAttente.length, delivres, echecs, lettresMortes };
}

/**
 * Rejeu des lettres mortes : remet leur compteur à zéro pour que le relais les
 * retente au passage suivant. Ne touche ni l'acte local (immuable) ni le
 * dernier motif (historique). Sans risque de doublon dans OBS : la clé
 * d'idempotence `com01-audit-<id>` est stable.
 *
 * @param {{ db: object, maxTentatives?: number, auditEventIds?: string[] | null, simulation?: boolean }} options
 * @returns {Promise<{ concernees: number, rejouees: number, motifs: Record<string, number> }>}
 */
export async function rejouerLettresMortes({ db, maxTentatives = MAX_TENTATIVES_DEFAUT, auditEventIds = null, simulation = true }) {
  const where = {
    ...filtreLettresMortes(maxTentatives),
    ...(Array.isArray(auditEventIds) && auditEventIds.length ? { auditEventId: { in: auditEventIds } } : {}),
  };
  const lignes = await db.commAuditObsRelay.findMany({ where, select: { lastReason: true } });
  const motifs = {};
  for (const { lastReason } of lignes) {
    const code = codeMotif(lastReason);
    motifs[code] = (motifs[code] ?? 0) + 1;
  }
  if (simulation || lignes.length === 0) return { concernees: lignes.length, rejouees: 0, motifs };
  const { count } = await db.commAuditObsRelay.updateMany({ where, data: { attempts: 0 } });
  return { concernees: lignes.length, rejouees: count, motifs };
}
