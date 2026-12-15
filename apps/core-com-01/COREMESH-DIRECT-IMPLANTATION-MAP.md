# Carte d'implantation directe dans CORE-MESH — service de communication

Référence : AGK-COMM-MAP-001 · **Version 1.0** · 2026-12-09
Charte : AGK-ARCH-GLOBAL-001 (§ 6.2, § 6.3, § 6.4, § 7.2, § 8, § 14.3). Référentiel logique : AGRIKONNECT-CORE-ERD-001 v1.1.
Statut global : **PROPOSÉ**. C'est une carte de portage : elle n'autorise ni implémentation dans les services CORE-MESH, ni migration, ni déploiement.

**Objet.** Cet atelier n'est **pas** un microservice de plus (charte § 0 point 11). Son code sera implanté **directement** dans les services natifs CORE-MESH (NestJS / TypeScript strict) :

- CORE-INT-01 ;
- CORE-EVT-01 et CORE-EVT-02 ;
- CORE-MDM-02 ;
- CORE-OBS-01 ;
- la bibliothèque commune `@agrikonnect/core-common`.

Il n'y a **aucune passerelle** entre CORE-MESH et cet atelier. CORE-MESH absorbe les modules, puis les expose à V1–V10 par :

- `/api/v1` ;
- des événements `domaine.entite.action.vN`.

**Source de vérité exécutable.** Le découpage ci-dessous est codé dans [backend/src/domains/catalogue.js](backend/src/domains/catalogue.js), en JSDoc `@ts-check`, vérifié par `tsc --strict`. Le test [backend/tests/domains.test.mjs](backend/tests/domains.test.mjs) le maintient vrai : modules et opérations existants, une table et un événement = un seul propriétaire, routes décrites, imports entre domaines déclarés, graphe sans cycle. Ce document en est la lecture humaine.

**Origine des numéros de lot.** Les lots (0, 3, 4/5, 8) viennent de la consigne de cadrage. Ils ne figurent dans aucun document CORE-MESH approuvé présent dans le dépôt : leur statut est **PROPOSÉ**.

---

## 1. Vue d'ensemble

| Domaine (atelier) | Cible CORE-MESH | Lot | Tables possédées | Événements publiés |
|---|---|---|---|---|
| `push` | CORE-INT-01 — PUSH | 8 | `push_devices`, `notifications`, `notification_preferences` | `comm.push.dispatched.v1`, `comm.notification.requested.v1` |
| `calls-audio` | CORE-INT-01 — APPELS | 8 | `call_sessions`, `call_participants`, `call_events` | `comm.call.started.v1`, `comm.call.ended.v1` |
| `messaging` | CORE-INT-01 — MESSAGES | 8 | `conversations`, `messages`, `user_blocks` | `comm.conversation.opened.v1`, `comm.message.sent.v1` |
| `status-24h` | CORE-INT-01 — MESSAGES (statuts) | 8 | `comm_statuses`, `comm_status_views` | `comm.status.published.v1` |
| `comm-profile` | CORE-INT-01 — préférences de communication | 8 | `comm_profiles` | — |
| `sms-delivery` | CORE-INT-01 — MESSAGES (SMS) | 8 | `sms_messages`, `sms_consents`, `sms_batch_logs` | — |
| `offline-sync` | CORE-EVT-02 + CORE-MDM-02 | 3, 4/5 | `idempotency_keys` | — |
| socle | `@agrikonnect/core-common` (+ CORE-OBS-01) | 0 | `comm_outbox_events`, `comm_audit_events`, `comm_directory_*` (3), `rate_limit_hits` | — |
| temps réel | moteur temps réel CORE-MESH (Socket.IO `/realtime`) | 8 | — (état en mémoire, adaptateur Redis optionnel) | — |

On compte 22 tables, toutes de communication. Le schéma ne contient **aucune table V1** (`profiles`, `memberships`, `organizations`, `domain_events`, `audit_logs`, `settings`…) et **aucune clé étrangère** hors du schéma. Trois tests le prouvent :

- statique : [backend/tests/v1Isolation.test.mjs](backend/tests/v1Isolation.test.mjs) ;
- sur PostgreSQL réel : `tests/db/communication.db.test.mjs`, scénario « le schéma de test ne contient QUE des tables de communication, toutes sous RLS ».

### 1.1 Graphe des dépendances entre domaines (sans cycle)

```
messaging    ──▶ calls-audio      (un blocage coupe les sonneries en cours)
messaging    ──▶ comm-profile     (accusés de lecture masqués)
comm-profile ──▶ status-24h       (audience des statuts limitée aux contacts)
comm-profile ──▶ push, sms-delivery (état Push et SMS agrégé)
offline-sync ──▶ messaging        (delta-sync des fils)
push, calls-audio, status-24h, sms-delivery : aucune dépendance de domaine
```

Ce graphe correspond aux `imports` des modules NestJS cibles. Un cycle `messaging ⇄ comm-profile` existait encore au début de cette passe (table des types MIME). Il a été supprimé : `shared/media/typesMime.js`, fonction pure. Aucun `forwardRef` ne sera donc nécessaire.

---

## 2. Lot 0 — `@agrikonnect/core-common`

Il regroupe ce que chaque service CORE-MESH réutilise, sans règle métier.

| Brique de l'atelier | Rôle | Portage proposé |
|---|---|---|
| `ports/identityPort.js` | **IdentityContextPort** : jeton relayé à V1 (`v1_http`) ou à la passerelle (`core_mesh`) → `IdentityContext` abstrait `{ userId, organizationId, roles, permissions, verified }` ; cache par empreinte SHA-256 ; 503 `IDENTITY_UNAVAILABLE` en panne | `IdentityContextModule` + garde NestJS. Aucune authentification parallèle (charte § 6.5) |
| `middleware/auth.js`, `middleware/tenant.js`, `middleware/authorize.js` | Identité → organisation active (`X-Organization-Id`) → permission. Les permissions de l'IdentityContext **font foi** si elles sont fournies ; sinon, matrice locale limitée à la communication (`shared/permissions.js`) | Gardes `IdentityGuard`, `TenantGuard`, `PermissionGuard` |
| `ports/eventPublisherPort.js` | Enveloppe charte § 8.4 ; convention `domaine.entite.action.vN` ; charge utile sans donnée personnelle ; écriture **dans la transaction** dans l'Outbox propre | `EventPublisher` (Outbox transactionnelle) |
| `comm_outbox_events` | Outbox PROPRE (remplace l'écriture dans `domain_events` de V1) : `sequence` monotone, `envelope` JSONB, `relayed_at` | Table de l'Outbox du service hôte, lue par CORE-EVT-02 |
| `ports/directoryPort.js` + `comm_directory_*` | **Annuaire de communication** : projection minimale (membres actifs, nom, langue, téléphone, organisations listables), alimentée par l'IdentityContext, `POST /integration/directory` et les identités de dev | Modèle de lecture de CORE-INT-01 (§ 6) |
| `middleware/rateLimit*.js` + `rate_limit_hits` | Limitation de débit (mémoire ou PostgreSQL) | Intercepteur commun (Redis selon charte § 7.5) |
| `shared/errors`, `shared/http/response.js`, `shared/i18n` | Enveloppe de réponse CDC A.5, erreurs typées, messages FR/EN | Filtres d'exception et intercepteur de réponse |
| `shared/audit.js` + `comm_audit_events` | Audit technique (remplace `audit_logs` de V1) | Émission vers **CORE-OBS-01** (§ 5) |

---

## 3. Lot 3 — CORE-MDM-02 (correspondance d'identifiants Offline)

| Atelier (IMPLÉMENTÉ) | ERD v1.1 CORE-MDM-02 (logique validé) | Écart |
|---|---|---|
| Le client fournit `localTempId`. Le serveur l'**adopte comme identifiant définitif** du message (`messages.id = localTempId`) ou le garde pour le rejeu des statuts. Un rejeu rend la ressource existante (`replayed: true`). Il n'y a pas de table de correspondance. | `IDENTIFIER_NAMESPACE`, `IDENTIFIER_MAPPING`, `IDENTIFIER_MAPPING_HISTORY`, `IDENTIFIER_MAPPING_VALIDATION` ; aucune fusion ni synchronisation automatique | Aujourd'hui, la correspondance est l'**identité** : `local = définitif`. Le portage vers MDM-02 n'est utile que si un domaine attribue un identifiant différent. Dans ce cas : namespace `comm.local` → `comm.message` / `comm.status`. Arbitrages MDM-02-D01 à D15 **ouverts** |

La règle de conflit Offline des statuts est **ARB-5 (PROPOSÉ)** : heure serveur de réception, voir `INTEGRATION-V1-V10-COREMESH.md` § 7.

---

## 4. Lots 4/5 — CORE-EVT-01 (registre) et CORE-EVT-02 (relais)

**CORE-EVT-01 — registre.** Les 7 contrats JSON Schema sont générés depuis le catalogue et versionnés ([backend/contracts/events/](backend/contracts/events/)). Leur alignement est contrôlé par `npm run check:contracts`.

| Type | Producteur (domaine) | Agrégat |
|---|---|---|
| `comm.conversation.opened.v1` | messaging | conversation |
| `comm.message.sent.v1` | messaging | message (`viaOfflineSync`) |
| `comm.call.started.v1`, `comm.call.ended.v1` | calls-audio | call |
| `comm.status.published.v1` | status-24h | status (`viaOfflineSync`, jamais le texte) |
| `comm.push.dispatched.v1` | push | bilan d'envoi (jamais de jeton ni de texte) |
| `comm.notification.requested.v1` | push (via `/integration/notifications`) | notification |

Portage : chaque schéma est déclaré dans `EVENT_DEFINITION` et `EVENT_SCHEMA_VERSION`, chaque producteur dans `EVENT_PRODUCER_REGISTRATION`. Les consommateurs V1–V10 sont à enregistrer par leurs propriétaires.

**CORE-EVT-02 — relais.**

- Lecture de `comm_outbox_events` par `sequence` croissante, `WHERE relayed_at IS NULL`.
- Livraison au moins une fois, avec `Idempotency-Key = event_id` (adaptateur `http` déjà conforme et testé).
- Puis `relayed_at = now()`.

Les entités `EVENT_RELAY_JOB`, `EVENT_DELIVERY_ATTEMPT` et `EVENT_RELAY_CHECKPOINT` restent du ressort du relais. Le broker reste **OUVERT** (ARB-2), comme les arbitrages EVT-02-D01 à D09.

---

## 5. CORE-OBS-01 — audit

`comm_audit_events` (acteur, `acting_for`, action, ressource, IP, appareil, ancienne et nouvelle valeur) est l'audit **propre** de la communication. Portage : émission d'un `AUDIT_RECORD` (+ `AUDIT_CONTEXT`) vers CORE-OBS-01. Le mécanisme d'intégrité append-only (`AUDIT_INTEGRITY_CHECK`) est **OUVERT** : aucun trigger n'a été ajouté.

---

## 6. Lot 8 — CORE-INT-01 (Push, Messages, SMS, Appels, Statuts, Profil)

Les opérations listées sont les **méthodes de provider** à porter. Leur liste exacte est vérifiée par `tests/domains.test.mjs`.

| Domaine | Module NestJS proposé | Opérations (provider) | Routes `/api/v1` |
|---|---|---|---|
| push | `PushModule` | `lister`, `enregistrer`, `retirer`, `envoyerTest`, `enregistrerJetonFcm` ; notifications `list`, `markRead`, `markAllRead`, `get/setPreferences` ; `notify`, `notifyMany` | `/me/push-devices`, `/notifications` |
| calls-audio | `CallsAudioModule` | `creerAppel`, `accepter`, `refuser`, `annuler`, `terminer`, `quitter`, `jeton` (**micro seul**), `invitables`, `expirerSonneries`, `appliquerEvenementLiveKit` | `/calls`, `/webhooks/livekit` |
| messaging | `MessagingModule` | `startConversation`, `createGroup`, `add/removeGroupMember`, `listConversations`, `listMessages`, `postMessage`, `archiveConversation`, `blockConversation`, `preparerTeleversementPiece` ; blocages `listerBlocages`, `bloquer`, `debloquer` | `/messaging` |
| status-24h | `StatusModule` | `publierStatut`, `listerStatuts`, `marquerVu`, `listerSpectateurs`, `supprimerStatut`, `preparerTeleversementMedia`, `purgerStatutsExpires` ; fonctions pures `expirationDe`, `estExpire`, `peutVoir`, `validerContenu` | `/statuses` |
| comm-profile | `CommProfileModule` | `lireProfil`, `modifierProfil`, `preparerTeleversementAvatar`, `accusesMasques`, `visibiliteDerniereVue` | `/comm-profile` |
| sms-delivery | `SmsModule` | `grant/withdrawSmsConsent`, `sendAlertSms`, `sendOtpSms`, `sendAlertBatch`, `recordDeliveryStatus`, `reglagesSilence`, `envoyerSmsNotification` | `/sms`, `/webhooks/twilio` |
| intégration | `IntegrationController` (CORE-INT-01) | `conversations`, `notifications`, `sms`, **`directory`** (portée V1 seulement) | `/integration/*` |

**Invariants à conserver au portage**, tous couverts par des tests :

- **Audio seul.** Le jeton LiveKit a `canPublishSources = ['microphone']` : ni caméra, ni partage d'écran. Les pièces jointes vidéo sont refusées.
- **Statut.** `expires_at = created_at + 24 h`, avec une contrainte `CHECK` en base. Un statut expiré est filtré partout, puis purgé avec ses médias.
- **SMS.** Opt-in explicite, numéro vérifié, plafond quotidien, heures silencieuses ; le numéro vient de l'annuaire, jamais de la charge utile.
- **Isolation multi-tenant.** Ressource d'un autre tenant ⇒ 404. Un jeton de service n'ouvre aucune route utilisateur.

### 6.1 Modèle de lecture « annuaire de communication » (remplace l'accès SQL à V1)

| Avant (v1.1) | Maintenant (v1.2) |
|---|---|
| Lectures SQL de `profiles`, `memberships`, `organizations` (ARB-1 : usages listés dans `INTEGRATION-V1-V10-COREMESH.md` v1.1 § 7) | `comm_directory_users`, `comm_directory_organizations`, `comm_directory_memberships`, propriété de la communication |

Sources d'alimentation :

1. **IdentityContext.** Chaque contexte résolu est projeté (auto-enrôlement) : non bloquant, limité à une écriture par empreinte toutes les 5 min.
2. **`POST /api/v1/integration/directory`** (portée `directory`). V1 y pousse ses fiches : organisations avec `publicProfile`, personnes et adhésions actives. Le contrat est décrit dans OpenAPI ; il est idempotent.
3. **Identités de développement** (`dev/identites.local.json`), hors production seulement.

Cible : alimentation par les **événements d'identité V1** relayés par CORE-EVT-02. Le contrat est **PROPOSÉ**, à définir par le propriétaire V1.

L'annuaire ne décide d'aucune règle d'identité : il reflète la source. Ce n'est pas une fusion de référentiels au sens de CORE-MDM-02 : les identifiants V1 sont repris tels quels.

### 6.2 Écart avec l'ERD v1.1 (à arbitrer)

- L'ERD v1.1 valide CORE-INT-01 avec **5 entités d'intégration générique** : `INTEGRATION_DEFINITION`, `CONNECTOR_CONFIGURATION`, `TRANSFORMATION_DEFINITION`, `INTEGRATION_EXECUTION`, `INTEGRATION_ERROR`.
- **Aucune** des 22 tables de communication n'y figure (Push, Messages, Appels, SMS, Statuts, annuaire) : elles sont **PROPOSÉES** et doivent être ajoutées par une nouvelle version de l'ERD.
- L'ERD précise : « Aucune migration SQL, génération de schéma physique définitif ou implémentation n'est autorisée par la seule validation de cette consolidation » (§ 9). Les migrations de l'atelier ne sont donc **appliquées qu'au schéma de test** `comm_offline_test`.
- Correspondance possible pour les appels fournisseurs : un envoi Push, SMS ou un webhook LiveKit/Twilio deviendrait une `INTEGRATION_EXECUTION` (+ `INTEGRATION_ERROR`) au portage. Statut : **PROPOSÉ**.

---

## 7. Moteur temps réel CORE-MESH

| Atelier | Portage |
|---|---|
| Socket.IO `/realtime` ([backend/src/realtime/](backend/src/realtime/)) : handshake par jeton ou identité de dev locale ; rooms `user:<id>` et `org:<id>` ; revalidation de l'identité aux actions sensibles ; filet de rattrapage ; adaptateur Redis optionnel | Passerelle WebSocket NestJS (`@WebSocketGateway({ namespace: '/realtime' })`), avec la même garde d'identité que HTTP |
| Événements client : `notification:new`, `conversation:new`, `conversation:blocked`, `message:new`, `message:read`, `call:incoming`, `status:published`, `status:viewed`, présence « vu à » (selon la confidentialité du profil) | Inchangés : les clients Web et Mobile les consomment déjà |

---

## 8. Données : chaîne de migrations et placement

| Migration | Contenu | Sur une base qui a déjà les tables (V1 partagée) |
|---|---|---|
| `20261208000000_comm_baseline` | 14 tables historiques de communication, RLS, `REVOKE anon/authenticated` | **À marquer appliquée** (`prisma migrate resolve --applied`), jamais rejouée |
| `20261209000000_comm_status_profile` | statuts 24 h, profil de communication, `CHECK` 24 h | additive (Expand) |
| `20261210000000_comm_directory_outbox_audit` | annuaire (3), Outbox propre, audit propre | additive (Expand) |

**Preuve.**

- `npm run test:db:prepare` applique les 3 migrations sur un schéma **vierge** `comm_offline_test`, puis `prisma migrate diff --exit-code` constate **aucune dérive**.
- Les migrations CLI exigent `COMM_MIGRATION_DATABASE_URL`, que le script ne pose que sur l'URL de test. Sans cette variable, Prisma refuse (P1012) : c'est un garde-fou contre un `migrate` accidentel sur la base partagée.

**Recommandation (PROPOSÉ, liée à ARB-3).** Aujourd'hui, les tables historiques de communication vivent dans le schéma `public` de la base V1, dont la table `_prisma_migrations` porte l'historique de V1. Appliquer cette chaîne dans `public` mélangerait deux historiques. La charte (§ 7.2) demande **un schéma propriétaire par service**. Proposition :

- placer la communication dans un schéma dédié (par exemple `core_comm`, dans DB_01 ou DB_02 selon ARB-3) ;
- avec son propre historique de migrations ;
- puis copier les données existantes par un script contrôlé.

Décision et exécution : propriétaire du projet.

---

## 9. Ce qui reste hors de cet atelier

- Les **règles métier V1–V10.** Les sujets de conversation inter-organisations sont préfixés par leur version propriétaire (`V2.ORDER`, `V7.SHIPMENT`) : la communication transporte, le métier décide.
- Les **appels initiés par un service** (IVR) : ARB-4, non autorisés.
- L'**identité humaine** : V1 / Supabase Auth, jamais dupliquée. Pas d'écran de connexion dans les clients de communication. En local, accès ouvert `DEV_OPEN_ACCESS=true` (boucle locale et Wi-Fi privé `192.168.x.x` / `10.x.x.x` / `172.16–31.x.x`, jamais relayé ni en production).
