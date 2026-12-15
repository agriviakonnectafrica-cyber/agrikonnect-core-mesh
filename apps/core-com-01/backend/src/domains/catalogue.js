// @ts-check
/**
 * Découpage du service de communication en DOMAINES — manifeste typé.
 *
 * Ce fichier ne contient aucune logique : il décrit, pour chaque domaine,
 * ce qu'il possède (modules, opérations, tables, événements, routes) et de
 * quels autres domaines il dépend. C'est la carte de portage vers les
 * microservices CORE-MESH (NestJS / TypeScript) : un domaine = un module
 * NestJS, ses `operations` = les méthodes de son provider, `dependances` =
 * ses `imports`. Voir COREMESH-DIRECT-IMPLANTATION-MAP.md.
 *
 * Tenu À JOUR par tests/domains.test.mjs : modules et opérations existants,
 * chaque table et chaque événement attribués à un seul propriétaire, routes
 * montées, imports entre domaines déclarés et graphe SANS cycle.
 *
 * Statut des cibles CORE-MESH et des numéros de lot : PROPOSÉ (charte § 14.3).
 */

/**
 * @typedef {'push' | 'calls-audio' | 'messaging' | 'status-24h' | 'comm-profile' | 'sms-delivery' | 'offline-sync'} IdDomaine
 *
 * @typedef {object} ModuleDomaine
 * @property {string} chemin       fichier relatif à `src/`
 * @property {string[]} operations exports publics à porter (méthodes du provider NestJS)
 *
 * @typedef {object} Domaine
 * @property {IdDomaine} id
 * @property {string} libelle
 * @property {string} cibleCoreMesh  service CORE-MESH de destination (charte § 6.2)
 * @property {string} lot            lot de portage (numérotation du cadrage, PROPOSÉ)
 * @property {string[]} dossiers     dossiers de `src/modules/` possédés (graphe d'imports)
 * @property {ModuleDomaine[]} modules
 * @property {string[]} routes       préfixes HTTP sous /api/v1
 * @property {string[]} modeles      délégués Prisma possédés (une table = un propriétaire)
 * @property {string[]} evenements   événements `comm.*` publiés (CORE-EVT-01)
 * @property {IdDomaine[]} dependances domaines importés (graphe orienté, sans cycle)
 *
 * @typedef {object} Socle
 * @property {string} cibleCoreMesh
 * @property {string} lot
 * @property {ModuleDomaine[]} modules
 * @property {string[]} modeles
 */

/** @type {ReadonlyArray<Domaine>} */
export const DOMAINES = Object.freeze([
  {
    id: 'push',
    libelle: 'Push et notifications (in-app, préférences, appareils)',
    cibleCoreMesh: 'CORE-COM-01 (COMP-05) — PUSH',
    lot: 'Lot 8',
    dossiers: ['push', 'notifications'],
    modules: [
      { chemin: 'modules/push/push.service.js', operations: ['lister', 'enregistrer', 'retirer', 'envoyerTest', 'enregistrerJetonFcm', 'installationDepuisJeton', 'repriseJetonAutorisee'] },
      { chemin: 'modules/push/sendPushNotification.js', operations: ['sendPushNotification'] },
      { chemin: 'modules/notifications/notifications.service.js', operations: ['list', 'markRead', 'markAllRead', 'getPreferences', 'setPreferences'] },
      { chemin: 'shared/events.js', operations: ['notify', 'notifyMany'] },
    ],
    routes: ['/comm/me/push-devices', '/notifications'],
    modeles: ['pushDevice', 'notification', 'notificationPreference'],
    evenements: ['comm.push.dispatched.v1', 'comm.notification.requested.v1'],
    dependances: [],
  },
  {
    id: 'calls-audio',
    libelle: 'Appels AUDIO (LiveKit, micro seul : ni vidéo ni partage d’écran)',
    cibleCoreMesh: 'CORE-COM-01 (COMP-05) — APPELS',
    lot: 'Lot 8',
    dossiers: ['calls'],
    modules: [
      {
        chemin: 'modules/calls/calls.service.js',
        operations: ['creerAppel', 'obtenir', 'lister', 'accepter', 'refuser', 'annuler', 'terminer', 'quitter', 'jeton', 'invitables', 'expirerSonneries', 'annulerSonneriesEntre', 'appliquerEvenementLiveKit', 'historiqueConversation'],
      },
    ],
    routes: ['/calls', '/webhooks/livekit'],
    modeles: ['callSession', 'callParticipant', 'callEvent'],
    evenements: ['comm.call.started.v1', 'comm.call.ended.v1'],
    dependances: [],
  },
  {
    id: 'messaging',
    libelle: 'Messagerie (conversations, groupes, pièces jointes, blocages)',
    cibleCoreMesh: 'CORE-COM-01 (COMP-05) — MESSAGES',
    lot: 'Lot 8',
    dossiers: ['messaging'],
    modules: [
      {
        chemin: 'modules/messaging/messaging.service.js',
        operations: ['listContacts', 'listContactUsers', 'annuaireContacts', 'startConversation', 'createGroup', 'addGroupMember', 'removeGroupMember', 'listConversations', 'listMessages', 'postMessage', 'archiveConversation', 'blockConversation', 'preparerTeleversementPiece', 'getConversationPeers'],
      },
      { chemin: 'modules/messaging/blocks.service.js', operations: ['listerBlocages', 'bloquer', 'debloquer'] },
    ],
    routes: ['/messaging'],
    modeles: ['conversation', 'message', 'userBlock'],
    evenements: ['comm.conversation.opened.v1', 'comm.message.sent.v1'],
    // Un blocage coupe les sonneries en cours ; les accusés de lecture suivent le profil de communication.
    dependances: ['calls-audio', 'comm-profile'],
  },
  {
    id: 'status-24h',
    libelle: 'Statuts éphémères 24 h (texte, photo, note vocale ; vues ; purge)',
    cibleCoreMesh: 'CORE-COM-01 (COMP-05) — MESSAGES (statuts)',
    lot: 'Lot 8',
    dossiers: ['status'],
    modules: [
      {
        chemin: 'modules/status/status.service.js',
        operations: ['publierStatut', 'listerStatuts', 'marquerVu', 'listerSpectateurs', 'supprimerStatut', 'preparerTeleversementMedia', 'purgerStatutsExpires', 'expirationDe', 'estExpire', 'peutVoir', 'validerContenu'],
      },
    ],
    routes: ['/statuses'],
    modeles: ['commStatus', 'commStatusView'],
    evenements: ['comm.status.published.v1'],
    dependances: [],
  },
  {
    id: 'comm-profile',
    libelle: 'Profil de COMMUNICATION (jamais le profil métier V1)',
    cibleCoreMesh: 'CORE-COM-01 (COMP-05) — préférences de communication',
    lot: 'Lot 8',
    dossiers: ['commProfile'],
    modules: [
      { chemin: 'modules/commProfile/commProfile.service.js', operations: ['lireProfil', 'modifierProfil', 'preparerTeleversementAvatar'] },
      { chemin: 'modules/commProfile/accusesLecture.js', operations: ['accusesMasques', 'visibiliteDerniereVue'] },
    ],
    routes: ['/comm-profile'],
    modeles: ['commProfile'],
    evenements: [],
    // Agrège l'état Push et SMS ; l'audience des statuts se limite aux contacts.
    dependances: ['status-24h', 'push', 'sms-delivery'],
  },
  {
    id: 'sms-delivery',
    libelle: 'SMS (consentement opt-in, plafond, heures silencieuses, statuts de livraison)',
    cibleCoreMesh: 'CORE-COM-01 (COMP-05) — MESSAGES (SMS)',
    lot: 'Lot 8',
    dossiers: ['smsDelivery'],
    modules: [
      {
        chemin: 'modules/smsDelivery/smsDelivery.service.js',
        operations: ['getSmsConsent', 'hasSmsConsent', 'grantSmsConsent', 'withdrawSmsConsent', 'sendAlertSms', 'sendOtpSms', 'sendAlertBatch', 'recordDeliveryStatus', 'listSmsMessages', 'reglagesSilence'],
      },
      { chemin: 'shared/smsNotification.js', operations: ['envoyerSmsNotification'] },
    ],
    routes: ['/sms', '/webhooks/twilio'],
    modeles: ['smsMessage', 'smsConsent', 'smsBatchLog'],
    evenements: [],
    dependances: [],
  },
  {
    id: 'offline-sync',
    libelle: 'Synchronisation Offline serveur (Idempotency-Key, localTempId, delta-sync)',
    cibleCoreMesh: 'CORE-EVT-02 + CORE-MDM-02',
    lot: 'Lots 3, 4/5',
    dossiers: [],
    modules: [
      { chemin: 'middleware/idempotency.js', operations: ['idempotency', 'idempotenceTransactionnelle', 'executerIdempotent'] },
      { chemin: 'modules/messaging/messaging.service.js', operations: ['deltaSync'] },
    ],
    routes: ['/messaging/sync'],
    modeles: ['idempotencyKey'],
    evenements: [],
    dependances: ['messaging'],
  },
]);

/**
 * Socle commun (Lot 0, `@agrikonnect/core-common`) : ports d'identité et
 * d'événements, annuaire de communication, audit, limitation de débit.
 * @type {Readonly<Socle>}
 */
export const SOCLE = Object.freeze({
  cibleCoreMesh: '@agrikonnect/core-common (+ CORE-OBS-01 pour l’audit)',
  lot: 'Lot 0',
  modules: [
    { chemin: 'ports/identityPort.js', operations: ['creerAdaptateurLocal', 'creerAdaptateurHttp', 'definirPortIdentite', 'contexteDepuisMeV1', 'annoncerIdentitesDev', 'avecEspacesPersonnels'] },
    { chemin: 'ports/eventPublisherPort.js', operations: ['publierEvenement', 'confirmerEvenements', 'construireEnveloppe', 'CATALOGUE_EVENEMENTS'] },
    { chemin: 'ports/directoryPort.js', operations: ['synchroniserContexte', 'importerFiches', 'lireIdentite', 'membresActifs', 'organisationsListables', 'coordonneesSms', 'personnesJoignables', 'assurerEspacePersonnel'] },
    { chemin: 'shared/espacesPersonnels.js', operations: ['avecEspacePersonnel', 'espacesDe', 'espaceDansConversation', 'idEspacePersonnel', 'permissionsPersonnelles', 'sujetDirectPersonnes'] },
    { chemin: 'shared/audit.js', operations: ['audit'] },
    { chemin: 'shared/relaisAuditObs.js', operations: ['relayerAuditVersObs', 'acteDepuisEvenement', 'codeActionObs'] },
    { chemin: 'ports/coreMeshLinksPort.js', operations: ['chargerLiensCoreMesh', 'liensCoreMesh', 'definirLiensCoreMesh', 'lireReglagesLiens'] },
    { chemin: 'middleware/origineCoreMesh.js', operations: ['origineCoreMesh'] },
  ],
  modeles: ['commOutboxEvent', 'commAuditEvent', 'commAuditObsRelay', 'commDirectoryUser', 'commDirectoryOrganization', 'commDirectoryMembership', 'rateLimitHit'],
});

/**
 * Domaine propriétaire d'un délégué Prisma (`null` : socle).
 * @param {string} modele
 * @returns {IdDomaine | null | undefined} `undefined` si la table n'est attribuée à personne
 */
export const proprietaireDe = (modele) => {
  const domaine = DOMAINES.find((d) => d.modeles.includes(modele));
  if (domaine) return domaine.id;
  return SOCLE.modeles.includes(modele) ? null : undefined;
};
