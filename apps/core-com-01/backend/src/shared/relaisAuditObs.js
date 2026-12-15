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
 */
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
 * @param {{ emetteur: { emettre: Function }, origineParDefaut: object, db: object, lot?: number, maxTentatives?: number }} options
 */
export async function relayerAuditVersObs({ emetteur, origineParDefaut, db, lot = 50, maxTentatives = 10 }) {
  const enAttente = await db.commAuditEvent.findMany({
    where: {
      OR: [
        { obsRelay: { is: null } },
        { obsRelay: { is: { deliveredAt: null, attempts: { lt: maxTentatives } } } },
      ],
    },
    orderBy: { createdAt: 'asc' },
    take: lot,
  });
  let delivres = 0;
  let echecs = 0;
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
    if (resultat.delivered) delivres += 1; else echecs += 1;
  }
  return { examines: enAttente.length, delivres, echecs };
}
