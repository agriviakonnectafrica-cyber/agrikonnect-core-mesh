# Intégration V1 → V10 et CORE-MESH — service de communication

Référence : AGK-COMM-INT-001 · **Version 1.2** · 2026-12-09
Carte de portage associée : `COREMESH-DIRECT-IMPLANTATION-MAP.md` v1.0.
Charte applicable : AGK-ARCH-GLOBAL-001 (§ 2.1, § 6.2 CORE-INT-01, § 6.4, § 6.5, § 8, § 9).
Statut global : **PROPOSÉ** (contrats implémentés et testés localement, à approuver ; aucun déploiement).

Ce service (COMP-05, CORE-COM-01) couvre les capacités de communication que la charte rangeait sous CORE-INT-01 : Push, Messages et SMS, Appels audio, Statuts éphémères 24 h et profil de communication. Il couvre aussi la partie serveur de la synchronisation Offline (idempotence `localTempId` et delta). Il **consomme** l'identité de V1 et n'en est jamais propriétaire.

**Clarification architecturale (v1.2).** Ce n'est **pas** un microservice séparé.

- Son code sera implanté directement dans les services natifs CORE-MESH : CORE-COM-01 (COMP-05), CORE-EVT-01/02, CORE-MDM-02 et `@agrikonnect/core-common`.
- Il n'y a **aucune passerelle** entre CORE-MESH et lui : CORE-MESH expose ces modules à V1–V10 par `/api/v1` et les événements `domaine.entite.action.vN`.
- Il n'a **aucune dépendance SQL** aux tables V1. L'identité n'est consommée que comme `IdentityContext` abstrait (`userId`, `organizationId`, `roles`, `permissions`, `verified`).

**Historique des versions** (charte § 0 point 6 : pas de modification rétroactive)

| Version | Date | Changements |
|---|---|---|
| 1.0 | 2026-12-09 | Version initiale : identité, événements `communication.*.v1`, API d'intégration, Vault, ARB-1 à ARB-4 |
| 1.1 | 2026-12-09 | Événements renommés `comm.*.v1` (§ 3.1) ; ajout de `comm.status.published.v1` et `comm.push.dispatched.v1` ; contrats `/statuses` et `/comm-profile` (§ 4.2, § 4.3) ; migration `20261209000000_comm_status_profile` (§ 5) ; ARB-1 complété (§ 7) |
| 1.2 | 2026-12-09 | Implantation directe dans CORE-MESH, sans passerelle (en-tête) ; **plus aucune lecture SQL des tables V1** : annuaire de communication propre (§ 2, § 4.1.1) ; Outbox propre `comm_outbox_events` et audit propre `comm_audit_events` (§ 3, § 5) ; `POST /integration/directory` (§ 4.1.1) ; chaîne de migrations propre de 3 migrations (§ 5) ; nouvelles variables et retrait des secrets MFA et paramètres (§ 6) ; ARB-1 remplacé par ARB-1b (§ 7). Le texte v1.1 est conservé en annexe |

---

## 1. Statut de chaque élément

| Élément | Statut | Preuve |
|---|---|---|
| IdentityContextPort (`local_dev`, `v1_http`, `core_mesh`) | IMPLÉMENTÉ (local) / PROPOSÉ (contrat V1) | `backend/src/ports/identityPort.js`, `tests/ports.test.mjs` |
| EventPublisherPort + catalogue `comm.*.v1` (7 types) | IMPLÉMENTÉ (Outbox **propre** `comm_outbox_events`) / PROPOSÉ (registre CORE-EVT-01) | `backend/src/ports/eventPublisherPort.js`, `contracts/events/*.schema.json`, `tests/db/communication.db.test.mjs` |
| API `/api/v1/integration` (conversations, notifications, SMS, **directory**) | IMPLÉMENTÉ / PROPOSÉ | `backend/src/modules/integration/integration.routes.js`, e2e, test réel |
| Annuaire de communication (`comm_directory_*`) | IMPLÉMENTÉ (testé sur PostgreSQL réel, schéma isolé) / PROPOSÉ | `backend/src/ports/directoryPort.js`, `tests/directoryPort.test.mjs` |
| Audit technique propre (`comm_audit_events`) | IMPLÉMENTÉ / PROPOSÉ (cible CORE-OBS-01) | `backend/src/shared/audit.js` |
| Absence de dépendance SQL à V1 | IMPLÉMENTÉ (garde statique et réelle) | `tests/v1Isolation.test.mjs` ; scénario DB « QUE des tables de communication » |
| Découpage par domaines (7) | IMPLÉMENTÉ (manifeste typé, vérifié) | `backend/src/domains/catalogue.js`, `tests/domains.test.mjs` |
| Statuts 24 h `/api/v1/statuses` | IMPLÉMENTÉ (testé sur PostgreSQL réel, schéma isolé) / PROPOSÉ | `backend/src/modules/status/`, `tests/status.test.mjs`, `tests/db/communication.db.test.mjs` |
| Profil de communication `/api/v1/comm-profile` | IMPLÉMENTÉ (testé sur PostgreSQL réel, schéma isolé) / PROPOSÉ | `backend/src/modules/commProfile/`, mêmes tests |
| Chaîne de migrations propre (3) | écrite, appliquée **uniquement** au schéma de test `comm_offline_test` (sans dérive) ; **non appliquée** à `public` | `backend/prisma/migrations/` (§ 5) |
| Alimentation de l'annuaire par V1 (fiches ou événements d'identité) | **PROPOSÉ** (contrat côté communication prêt ; à implémenter par V1) | voir § 7, ARB-1b |
| Broker d'événements | **OUVERT** (charte § 14.2) | adaptateur `http` générique seulement |
| Déploiement | non déployé | — |

---

## 2. Identité : IdentityContextPort

La source d'identité se choisit par `IDENTITY_PROVIDER`. Si la variable est vide, c'est `local_dev` hors production et `v1_http` en production.

| Valeur | Résolution | SQL sur les tables d'identité V1 | Accès ouvert de dev |
|---|---|---|---|
| `local_dev` | Jeton vérifié par Supabase Auth ; contexte lu dans le fichier d'identités de dev (`DEV_IDENTITIES_FILE`), sinon dans l'**annuaire de communication** | **aucun** | possible (`DEV_OPEN_ACCESS`) |
| `v1_http` | `GET {V1_IDENTITY_BASE_URL}{V1_IDENTITY_ME_PATH}` avec le jeton de l'utilisateur relayé | **aucun** | refusé |
| `core_mesh` | Même contrat, via `{CORE_MESH_GATEWAY_URL}{CORE_MESH_IDENTITY_PATH}` | **aucun** | refusé |

Règles appliquées par le code :

- **Production.** `local_dev` y est refusé : le démarrage échoue. `v1_http` exige `V1_IDENTITY_BASE_URL` et `core_mesh` exige `CORE_MESH_GATEWAY_URL`.
- **Accès ouvert de développement.** `DEV_OPEN_ACCESS=true` n'est accepté qu'à ces conditions :
  - hors production et en `local_dev` ;
  - pour une connexion TCP venant du poste, ou d'une adresse **privée** du Wi-Fi local (`192.168.x.x`, `10.x.x.x`, `172.16–31.x.x`, IPv6 ULA et lien local). `DEV_OPEN_ACCESS_SCOPE` vaut **`lan` par défaut depuis v1.2**, et `loopback` pour le seul poste ;
  - sans en-tête de proxy (`X-Forwarded-For`, `Forwarded`).

  L'identité visée (`DEV_USER_ID` / `X-Dev-User-Id`) doit être **déclarée** dans `dev/identites.local.json` (modèle `dev/identites.example.json`, non versionné) ou **déjà connue** de l'annuaire. Aucune table V1 n'est lue, aucun compte n'est créé.
- **Annuaire de communication.** Chaque contexte résolu est projeté dans `comm_directory_*` (auto-enrôlement non bloquant, une écriture au plus toutes les 5 min par empreinte). Les **permissions** fournies par l'IdentityContext font foi. Sans elles, une matrice locale limitée aux permissions de communication s'applique.
- **Codes de retour de V1.**
  - `401` : jeton invalide, la requête reçoit 401.
  - `403` : refus, la requête reçoit 403.
  - réseau en panne ou `5xx` : la requête reçoit **503 `IDENTITY_UNAVAILABLE`**. Aucune dégradation silencieuse en accès anonyme.
- **Cache.** La mémoire est indexée par **empreinte SHA-256** du jeton (le jeton lui-même n'est jamais stocké). TTL : `IDENTITY_CACHE_TTL_MS`, 30 s par défaut.
- **Temps réel.** Chaque action sensible relit le profil :
  - en `local_dev`, dans l'annuaire de communication ;
  - en mode HTTP, en revalidant le jeton de la session auprès de V1, conservé en mémoire du socket uniquement.

**Contrat attendu de V1 — `GET /api/v1/me`.** C'est le contrat que sert ce service lui-même et dont il hérite. Statut : PROPOSÉ, à confirmer par le propriétaire V1.

```json
{ "success": true, "data": { "user": {
  "id": "uuid", "email": "…", "phone": "+243…", "firstName": "…", "lastName": "…",
  "locale": "fr", "avatarUrl": null, "emailVerified": true, "phoneVerified": false,
  "organizations": [{ "id": "…", "name": "…", "slug": "…", "type": "COOPERATIVE", "countryCode": "CD", "roles": ["…"] }]
} } }
```

Une réponse 200 vaut « profil ACTIF » : c'est V1 qui refuse lui-même un compte suspendu ou supprimé.

**Profil de communication ≠ profil V1.** `/comm-profile` ne modifie jamais le compte V1 (nom légal, téléphone, e-mail, MFA). Il stocke un surnom, un avatar et des préférences de communication dans la table `comm_profiles`, propriété de ce service, clé `user_id` **sans clé étrangère** vers les tables V1.

### En-têtes d'identité et d'organisation (clients et services)

| En-tête | Qui l'envoie | Rôle |
|---|---|---|
| `Authorization: Bearer <JWT V1>` | Web, Mobile | Identité humaine, toujours validée par V1 (ou par Supabase Auth en `local_dev`) |
| `X-Organization-Id` | Web, Mobile | Organisation **choisie** parmi les adhésions. Le serveur vérifie l'appartenance : une organisation tierce donne 404 |
| `Idempotency-Key` | Mobile (créations), services (toujours) | Rejeu sans doublon. La clé est rangée par utilisateur, ou par service |
| `X-Correlation-Id` | Tous, facultatif | Repris dans `correlation_id` des événements |
| `X-Dev-User-Id` | Développement local seulement | Accès ouvert `local_dev`. Ignoré dès qu'un proxy relaie la requête, et refusé en production |
| `Authorization: Bearer <jeton de service>` | Services V1→V10 | Uniquement sur `/api/v1/integration` (§ 4.1) |

---

## 3. Événements : EventPublisherPort

**Nommage.** Le format est `domaine.entite.action.vN` (motif `^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.v[1-9]\d*$`). Le sens d'un type ne change jamais : une évolution incompatible crée un `.v2` (charte § 12).

**Outbox (v1.2).** Les événements sont écrits **dans la transaction** de l'opération, dans la table **propre** `comm_outbox_events` : `sequence` monotone, `envelope` JSONB complète, `relayed_at` posé par le relais. Ce n'est plus la table `domain_events` de V1. CORE-EVT-02 la lit par `sequence` croissante.

**Enveloppe.** Elle suit la charte § 8.4 et chaque type a son JSON Schema 2020-12 dans `backend/contracts/events/` :

```json
{
  "event_id": "uuid", "event_type": "comm.message.sent.v1", "schema_version": 1,
  "occurred_at": "2026-12-09T10:00:00.000Z", "producer": "core-com-01.communication",
  "correlation_id": "…", "causation_id": null,
  "tenant": { "organization_id": "…" }, "resource": { "type": "message", "id": "…" },
  "actor_id": "uuid", "classification": "internal",
  "payload": { "…": "identifiants uniquement" }
}
```

| Type | Ressource | Publié quand | Champs requis du payload |
|---|---|---|---|
| `comm.conversation.opened.v1` | conversation | ouverture par l'API d'intégration | `conversationId`, `subjectType`, `participantOrgIds` |
| `comm.message.sent.v1` | message | message accepté (y compris un rejeu hors ligne) | `conversationId`, `messageId`, `senderOrganizationId`, `attachmentCount` |
| `comm.call.started.v1` | call | appel créé (sonnerie), `media: "AUDIO"` | `callId`, `conversationId`, `kind`, `media`, `inviteeCount` |
| `comm.call.ended.v1` | call | appel terminé (`ENDED`) | `callId`, `status` |
| `comm.notification.requested.v1` | notification | notification demandée par un service | `notificationType`, `recipientCount`, `channels`, `requestedBy` |
| `comm.status.published.v1` | status | statut 24 h publié (un rejeu `localTempId` ne republie pas) | `statusId`, `authorOrganizationId`, `kind` (`TEXT`/`IMAGE`/`AUDIO`), `privacy`, `selectedAudienceCount`, `expiresAt`, `viaOfflineSync` |
| `comm.push.dispatched.v1` | push_dispatch | bilan d'un envoi Push vers au moins un appareil | `recipientId`, `notificationType`, `genre`, `devicesTargeted`, `sent`, `failed`, `revoked`, `skipped`, `quietHours` |

### 3.1 Renommage `communication.*` → `comm.*` (v1.1)

Le préfixe `communication.` des cinq premiers types devient `comm.`, comme l'exige la consigne de cette livraison. Ce renommage est **sans impact consommateur** pour une raison vérifiable : aucun événement n'a été publié hors de ce dépôt. Le service n'est pas déployé, aucun relais CORE-EVT-02 n'est branché, et le registre CORE-EVT-01 n'existe pas encore. Les anciens schémas `communication.*.schema.json` ont été retirés. Une fois un type publié en production, il ne serait plus renommé : on créerait un nouveau type et une période de coexistence (charte § 12.3).

**Règles de contenu.** Le payload est validé contre le catalogue. Sont **refusés** :

- toute clé non déclarée ;
- `phone`, `email`, `firstName`, `lastName`, `name` ;
- `body`, `text`, `content`, `token`.

Aucun contenu de message ou de statut (texte, légende, média) ne sort donc dans un événement. Un test vérifie que les schémas publiés correspondent au catalogue (`npm run check:contracts`).

**Adaptateurs.** L'adaptateur se choisit par `EVENT_PUBLISHER`.

| Valeur | Garantie |
|---|---|
| `outbox` (défaut) | Ligne `comm_outbox_events` écrite **dans la transaction métier**. Un échec annule l'opération. L'identifiant de la ligne vaut `event_id` |
| `http` | `POST CORE_EVT_RELAY_URL` **après commit**, avec `Idempotency-Key = event_id`. 3 tentatives avec attente exponentielle ; un 409 compte comme déjà reçu |
| `log`, `none` | Développement |

Limite connue du mode `http` : il n'y a pas de relecture d'Outbox. Une panne entre le commit et l'envoi perd l'événement, alors que l'Outbox ne le perd jamais. Pour la livraison « au moins une fois », le mode recommandé est `outbox` lu par CORE-EVT-02 (choix du broker : OUVERT).

`comm.push.dispatched.v1` est publié **après** l'envoi aux fournisseurs, hors transaction métier, puisqu'il rend compte d'un effet externe. Son échec de publication est journalisé et n'annule pas l'envoi.

---

## 4. Contrats `/api/v1`

Contrat complet : `backend/src/docs/openapi.json` (53 chemins), aligné sur les routes montées par `npm run check:contracts`.

| Préfixe | Ce qu'il couvre | Authentification |
|---|---|---|
| `/me` | Identité et permissions de communication | JWT V1 |
| `/me/push-devices` | Appareils Push (les siens uniquement) | JWT V1 |
| `/notifications` | Notifications et préférences | JWT V1 |
| `/sms` | Consentement SMS, réglages et heures silencieuses | JWT V1 |
| `/messaging` | Conversations, messages, groupes, blocages, pièces jointes et `sync` | JWT V1 + `X-Organization-Id` |
| `/calls` | Appels **audio** uniquement | JWT V1 + `X-Organization-Id` |
| `/statuses` | Statuts éphémères 24 h (§ 4.2) | JWT V1 + `X-Organization-Id` |
| `/comm-profile` | Profil de communication (§ 4.3) | JWT V1 |
| `/integration` | API service-à-service (§ 4.1) | jeton de service |

Les écritures de `/messaging`, `/calls`, `/statuses` et `/comm-profile` passent la garde de communication (compte vérifié). Deux `POST` de lecture en sont exemptés : `/messaging/sync` et `/statuses/:id/view`.

### 4.1 API d'intégration V1 → V10 : `/api/v1/integration`

**Authentification.** Elle se fait par `Authorization: Bearer <jeton de service>`. Les jetons sont déclarés dans `INTEGRATION_SERVICE_TOKENS` (`nom:jeton`, 32 caractères au moins), le mécanisme V1 existant, comparé en temps constant.

**Moindre privilège.** `INTEGRATION_SERVICE_SCOPES` liste les opérations par service, par exemple `v2-marketplace:conversations|notifications,v9-gouv:sms`. Un service sans entrée est entièrement refusé (403).

**Cloisonnement.** Un jeton de service n'ouvre aucune route utilisateur, et un jeton utilisateur n'ouvre pas cette API. Les deux sens sont testés en e2e.

**Idempotence.** `Idempotency-Key` est **obligatoire** (422 sinon). La clé est rangée par service : un service ne peut jamais rejouer la réponse d'un autre.

| Opération | Corps | Réponse |
|---|---|---|
| `POST /integration/conversations` | `{ subjectType: "V2.ORDER", subjectId, participantOrgIds[2..20] }` | `201 { conversationId, created: true }`, ou `200` si la conversation du sujet existe déjà |
| `POST /integration/notifications` | `{ userIds[1..1000], type: "v2.order_status", title, body?, channels: ["IN_APP","PUSH","SMS"], link?: "/app/…", organizationIds? }` | `201 { created }` |
| `POST /integration/sms` | `{ userId, text ≤ 480, organizationIds? }` | `202 { sent, skipReason }` |
| `POST /integration/directory` (v1.2) | `{ organizations[≤500]?, users[≤500]? }` (§ 4.1.1) | `200 { imported: { organizations, users } }` |

Précisions :

- **`subjectType`.** Il est **préfixé par la version propriétaire** (`V1.`…`V10.`). Le sujet reste la propriété métier du bloc appelant ; ce service ne stocke que la référence.
- **SMS.** Il emprunte **toujours** le chemin unique, qui applique dans l'ordre :
  1. le consentement opt-in ;
  2. le numéro vérifié ;
  3. les heures silencieuses : celles de la plateforme, puis celles du **profil de communication** du destinataire ;
  4. les plafonds journaliers ;
  5. le repli Twilio.

  Un SMS non envoyé n'est pas une erreur de contrat : la raison est dans `skipReason` (`NO_CONSENT`, `QUIET_HOURS`, `USER_QUIET_HOURS`, `NO_PHONE`…).
- **Appels.** Ils restent **initiés par une personne** : `POST /api/v1/calls` avec son JWT V1 et `X-Organization-Id`. Un service ne place pas d'appel au nom d'un utilisateur ; aucune règle de délégation n'est approuvée.

#### 4.1.1 Annuaire de communication : `POST /integration/directory` (v1.2, PROPOSÉ)

**Portée.** La portée `directory` n'est à accorder **qu'à V1**, propriétaire de l'identité. Un autre service reçoit 403 (testé en e2e).

C'est la source qui remplace toute lecture SQL des tables V1. Schémas Zod stricts (champ inconnu ⇒ 422) :

| Fiche | Champs |
|---|---|
| organisation | `id`, `name`, `type?`, `slug?`, `countryCode?` (ISO alpha-2), `publicProfile?` (listée comme contact dans son pays), `active?` |
| personne | `id` (UUID), `firstName?`, `lastName?`, `phone?` (E.164), `phoneVerified?`, `emailVerified?`, `locale?`, `avatarUrl?`, `status?` (`ACTIVE`, `SUSPENDED`, `DELETED`), `memberships[{ organizationId, roles[], permissions[]? }]` |

Règles :

- **Idempotent.** Rejouer les mêmes fiches ne change rien.
- **Adhésions.** Une fiche de personne liste **toutes** ses adhésions actives : les autres passent `INACTIVE`.
- **Valeurs absentes.** Une valeur absente n'efface jamais une valeur projetée. Une fiche de personne ne renomme pas une organisation et ne retire pas sa visibilité publique.
- **Pas de règle d'identité.** L'annuaire reflète la source ; il ne fusionne aucun référentiel (≠ CORE-MDM-02).

**Ce que V1 doit fournir.** Les contacts listables (`publicProfile`), noms, langues et téléphones des autres membres ne sont connus que par ces fiches, ou par l'auto-enrôlement de chaque utilisateur. `GET /me` ne porte pas `publicProfile`. Voir ARB-1b (§ 7).

### 4.2 Statuts éphémères 24 h : `/api/v1/statuses`

Permissions RBAC : `messages.read` pour lire et marquer vu, `messages.write` pour publier, téléverser et supprimer.

| Opération | Corps / paramètres | Réponse |
|---|---|---|
| `GET /statuses` | — | `200 { mine: { author, statuses[] }, recent: GroupeAuteur[], viewed: GroupeAuteur[], serverTime }`. Groupes « Mon statut », « Mises à jour récentes » (au moins un statut non vu), « Vues » |
| `POST /statuses/media/upload-url` | `{ mimeType: image/jpeg\|png\|webp \| audio/*, sizeBytes ≤ 10 Mo }` | `200 { media: { storageKey, mimeType, sizeBytes }, uploadUrl }`. URL signée de dépôt, clé rangée sous le préfixe `<organisation>/media/` de l'auteur |
| `POST /statuses` | `{ kind: TEXT\|IMAGE\|AUDIO, text ≤ 700, backgroundColor #RRGGBB, font SANS\|SERIF\|MONO\|MANUSCRITE, mediaKey, mediaMimeType, durationMs ≤ 60 000, caption ≤ 300, privacy: ALL_CONTACTS\|SELECTED, audienceOrgIds[], localTempId? }` | `201` statut créé, ou `200 { replayed: true }` si `localTempId` (ou `Idempotency-Key`) déjà vu |
| `POST /statuses/:id/view` | — | `200 { statusId, viewed: true }` ; idempotent (une vue par spectateur) ; `own: true` pour l'auteur |
| `GET /statuses/:id/viewers` | — | `200 { statusId, viewCount, items[{ viewer, viewedAt }] }` — **auteur seul** ; un spectateur aux accusés de lecture coupés est compté mais pas listé |
| `DELETE /statuses/:id` | — | `200 { statusId, deleted: true }` — auteur seul ; média supprimé |

Règles garanties par le serveur :

- **Durée.** `expiresAt = createdAt + 24 h`. C'est garanti par le code et par une contrainte `CHECK` en base.
- **Expiration.** Un statut expiré n'est **jamais** renvoyé : il est filtré à la lecture, et un `view` sur un statut expiré répond 404.
- **Purge.**
  - Où : à la volée lors de `GET /statuses`, et par la tâche `status.purgeExpired` toutes les 5 minutes.
  - Quoi : la ligne, ses vues (cascade) et le média.
  - Échec : si la suppression du média échoue, la ligne est conservée et retentée au passage suivant.
- **Audience.**
  - `ALL_CONTACTS` : même organisation, ou organisations partageant une conversation ouverte.
  - `SELECTED` : sous-ensemble choisi parmi ces contacts. Un `audienceOrgIds` hors contacts est refusé en 422.
  - Hors audience, ou relation bloquée dans un sens ou dans l'autre : 404, sans divulgation.
- **Médias.** Le statut accepte une image ou une note vocale. **Aucune vidéo** : `video/*` est refusé en 422. Une `mediaKey` hors du préfixe `<organisation>/media/` de l'auteur est refusée (`invalid_storage_key`).
- **Hors ligne (Mobile).**
  - Le statut est mis en file SQLite `status_outbox` avec `localTempId`.
  - Il est rejoué par `OfflineSyncEngine`.
  - Un refus définitif (4xx, sauf 408 et 429) le retire de la file et le signale à l'utilisateur.

### 4.3 Profil de communication : `/api/v1/comm-profile`

| Opération | Corps | Réponse |
|---|---|---|
| `GET /comm-profile` | — | `200 { userId, persisted, displayName, accountName, effectiveDisplayName, avatarKey, avatarUrl, mood, moodSuggestions[], visibility{ lastSeen, readReceipts, statusPrivacy, statusAudienceOrgIds }, quietHours{ enabled, start, end, timezone, activeNow, appliesTo, exceptions }, sms{ purpose, optedIn, consent, manageAt }, push{ devices[], available, manageAt }, updatedAt }` |
| `PUT /comm-profile` | Partiel, strict : `{ displayName?, avatarKey?, mood?, visibility?{ lastSeen: EVERYONE\|CONTACTS\|NOBODY, readReceipts, statusPrivacy, statusAudienceOrgIds }, quietHours?{ enabled, start HH:MM, end HH:MM, timezone IANA } }` | `200` profil complet |
| `POST /comm-profile/avatar/upload-url` | `{ mimeType: image/jpeg\|png\|webp, sizeBytes }` | `200 { media: { storageKey }, uploadUrl }` |

Effets appliqués par le serveur :

- **`lastSeen = NOBODY`.** La présence ne publie plus « vu à » de l'utilisateur. Réciprocité : l'utilisateur ne voit plus celui des autres.
- **`readReceipts = false`.** Les lectures de l'utilisateur sont masquées et l'événement temps réel de lecture n'est pas émis. Réciprocité : l'utilisateur ne voit plus les lectures des autres. Il n'apparaît pas non plus dans la liste des spectateurs de statuts.
- **`quietHours`.**
  - Bloque : les Push de genre `NOTIFICATION` et les SMS de notification.
  - Laisse passer : les appels entrants, les fins d'appel et les codes OTP.
  - Un Push retenu est compté `quietHours` dans `comm.push.dispatched.v1`.
- **SMS opt-in.** Le profil n'écrit pas le consentement : il **agrège** l'état de `/sms/consent`, seul point d'écriture.
- **Appareils Push.** De même, il agrège `/me/push-devices`, qui reste le seul point d'écriture et de retrait.

---

## 5. Données et migrations (v1.2)

Le schéma Prisma ne déclare **que** les 22 tables de communication. Il ne contient aucun modèle V1 et aucune clé étrangère sortante. Les 35 copies de migrations V1 ont été retirées de l'atelier ; les originaux restent dans le dépôt V1.

| Migration | Contenu | Base partagée existante |
|---|---|---|
| `20261208000000_comm_baseline` | 14 tables historiques de communication, RLS, `REVOKE anon/authenticated` | **à marquer appliquée** (`prisma migrate resolve --applied`), jamais rejouée |
| `20261209000000_comm_status_profile` | `comm_profiles`, `comm_statuses`, `comm_status_views`, `CHECK (expires_at = created_at + 24 h)` | additive (Expand) |
| `20261210000000_comm_directory_outbox_audit` | `comm_directory_users`, `comm_directory_organizations`, `comm_directory_memberships`, `comm_outbox_events`, `comm_audit_events`, RLS + `REVOKE` | additive (Expand) |

**Garde-fou.** Les commandes `migrate` exigent `COMM_MIGRATION_DATABASE_URL` (`directUrl` du schéma). Sans cette variable, Prisma refuse (P1012). Le client applicatif, lui, n'en a pas besoin.

**Où elles ont été appliquées.** Uniquement au schéma de test isolé `comm_offline_test`, par `npm run test:db:prepare` :

- le schéma est supprimé puis recréé ;
- les 3 migrations y sont appliquées ;
- `prisma migrate diff --exit-code` ne constate **aucune dérive**.

**Elles n'ont pas été appliquées au schéma `public`** (données V1/prod). Leur application relève d'une autorisation de déploiement et d'ARB-3. Recommandation (PROPOSÉ) : un schéma dédié à la communication avec son propre historique, voir `COREMESH-DIRECT-IMPLANTATION-MAP.md` § 8.

---

## 6. Variables à placer dans le coffre (Vault)

Aucune valeur n'est dans Git ; `backend/.env.example` ne porte que des noms. Variables **secrètes**, une par environnement, à faire tourner régulièrement :

| Variable | Usage |
|---|---|
| `INTEGRATION_SERVICE_TOKENS` | Jetons des services consommateurs |
| `CORE_EVT_RELAY_TOKEN` | Identité technique de ce service auprès du relais CORE-EVT-02 |
| `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY` | Stockage (URL signées des pièces jointes, médias de statut et avatars) ; identité en `local_dev` |
| `DATABASE_URL`, `DIRECT_URL` | Base de ce service (schémas de communication) |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Signature des jetons audio |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | SMS |
| `FCM_PRIVATE_KEY`, `APNS_PRIVATE_KEY` (et `FCM_CLIENT_EMAIL`, `APNS_KEY_ID`) | Push |
| `SMS_API_KEY`, `EMAIL_API_KEY` (si ces fournisseurs sont utilisés) | Canaux SMS / e-mail alternatifs |

Les statuts et le profil de communication n'ajoutent **aucun nouveau secret**. Ils réutilisent la clé de stockage pour les URL signées.

**Retirés en v1.2.** `SETTINGS_SECRET_KEY` et `MFA_ENCRYPTION_KEY`. Le code MFA et paramètres d'administration hérité de V1 a été supprimé : la MFA reste la responsabilité de V1. `COMM_MIGRATION_DATABASE_URL` (migrations) est secrète, à fournir **uniquement** au pipeline de migration autorisé.

Variables **non secrètes** (configuration) :

- `IDENTITY_PROVIDER`, `V1_IDENTITY_BASE_URL`, `V1_IDENTITY_ME_PATH` ;
- `CORE_MESH_GATEWAY_URL`, `CORE_MESH_IDENTITY_PATH` ;
- `IDENTITY_HTTP_TIMEOUT_MS`, `IDENTITY_CACHE_TTL_MS` ;
- `EVENT_PUBLISHER`, `CORE_EVT_RELAY_URL` ;
- `INTEGRATION_SERVICE_SCOPES` (ajout v1.2 : opération `directory`, V1 seulement) ;
- `COMM_MODULES_DISABLED` (`sms`, `appels`, `statuts` : 403 `module_disabled`), `COMM_MAINTENANCE` (écritures refusées, 403 `maintenance_mode`). Ces deux variables remplacent la table `settings` de V1 ;
- développement seulement : `DEV_OPEN_ACCESS`, `DEV_OPEN_ACCESS_SCOPE` (`lan` par défaut), `DEV_USER_ID`, `DEV_IDENTITIES_FILE`.

**Interdit en production** (le démarrage échoue) : `DEV_OPEN_ACCESS=true` et `IDENTITY_PROVIDER=local_dev`.

---

## 7. Écarts ouverts : arbitrage demandé (charte § 0 point 14)

**ARB-1 — Annuaire V1 lu par SQL : CLOS par suppression de la dépendance (v1.2).** Le code ne lit plus aucune table V1, comme l'exige la clarification architecturale. Tous les usages listés en v1.1 (annexe, § 7) passent par l'annuaire de communication (`ports/directoryPort.js`). C'est prouvé par la garde statique et par le schéma de test, qui ne contient aucune table V1.

**ARB-1b — Alimentation de l'annuaire par V1 (PROPOSÉ, arbitrage demandé).** Le contrat de réception est prêt, côté communication : `POST /integration/directory`, portée `directory`. Mais **V1 ne l'appelle pas encore**. Sans ces fiches, seules les personnes ayant déjà utilisé la communication sont connues, et une organisation n'est listable comme contact que si `publicProfile` lui a été transmis. Deux options à arbitrer par le propriétaire V1 :

- (a) V1 pousse ses fiches à chaque changement, puis en reprise complète ;
- (b) V1 publie des événements d'identité (`v1.membership.changed.v1`…), relayés par CORE-EVT-02 et consommés ici.

Je n'ai inventé ni le contrat V1 ni ses événements.

**ARB-2 — Choix du broker** et mode de lecture de l'Outbox par CORE-EVT-02 : OUVERT (charte § 14.2).

**ARB-3 — Hébergement physique des schémas de communication** (DB_01 ou DB_02) : OUVERT (charte § 7.3). Aujourd'hui, une seule base, la même que V1 (schéma `public`, partagé avec l'historique de migrations de V1). Les 22 tables sont concernées. Voir la recommandation de schéma dédié (§ 5).

**ARB-4 — Appels initiés par un service** (IVR, rappels automatiques) : non autorisés tant qu'aucune règle de délégation n'est approuvée.

**ARB-5 — Règle de conflit Offline des statuts (PROPOSÉ).** La règle appliquée est la suivante : un statut publié hors ligne garde l'heure **serveur** de réception comme `createdAt`, donc sa durée de vie est de 24 h à partir de la synchronisation. Un statut rejoué après la fin de sa fenêtre locale n'est pas antidaté. La charte (§ 6.4) laisse la règle au domaine propriétaire : elle est à confirmer.

---

# Annexe — Version 1.1 (conservée telle quelle, titres décalés d'un niveau)

## Version 1.1 : Intégration V1 → V10 et CORE-MESH — service de communication

Référence : AGK-COMM-INT-001 · **Version 1.1** · 2026-12-09
Charte applicable : AGK-ARCH-GLOBAL-001 (§ 2.1, § 6.2 CORE-INT-01, § 6.4, § 6.5, § 8, § 9).
Statut global : **PROPOSÉ** (contrats implémentés et testés localement, à approuver ; aucun déploiement).

Ce service (COMP-05, CORE-COM-01) couvre les capacités de communication que la charte rangeait sous CORE-INT-01 : Push, Messages et SMS, Appels audio, Statuts éphémères 24 h et profil de communication. Il couvre aussi la partie serveur de la synchronisation Offline (idempotence `localTempId` et delta). Il **consomme** l'identité de V1 et n'en est jamais propriétaire.

**Historique des versions** (charte § 0 point 6 : pas de modification rétroactive)

| Version | Date | Changements |
|---|---|---|
| 1.0 | 2026-12-09 | Version initiale : identité, événements `communication.*.v1`, API d'intégration, Vault, ARB-1 à ARB-4 |
| 1.1 | 2026-12-09 | Événements renommés `comm.*.v1` (§ 3.1) ; ajout de `comm.status.published.v1` et `comm.push.dispatched.v1` ; contrats `/statuses` et `/comm-profile` (§ 4.2, § 4.3) ; migration `20261209000000_comm_status_profile` (§ 5) ; ARB-1 complété (§ 7) |

---

### 1. Statut de chaque élément

| Élément | Statut | Preuve |
|---|---|---|
| IdentityContextPort (`local_dev`, `v1_http`, `core_mesh`) | IMPLÉMENTÉ (local) / PROPOSÉ (contrat V1) | `backend/src/ports/identityPort.js`, `tests/ports.test.mjs` |
| EventPublisherPort + catalogue `comm.*.v1` (7 types) | IMPLÉMENTÉ (Outbox) / PROPOSÉ (registre CORE-EVT-01) | `backend/src/ports/eventPublisherPort.js`, `contracts/events/*.schema.json` |
| API `/api/v1/integration` (conversations, notifications, SMS) | IMPLÉMENTÉ / PROPOSÉ | `backend/src/modules/integration/integration.routes.js`, e2e |
| Statuts 24 h `/api/v1/statuses` | IMPLÉMENTÉ (testé sur PostgreSQL réel, schéma isolé) / PROPOSÉ | `backend/src/modules/status/`, `tests/status.test.mjs`, `tests/db/communication.db.test.mjs` |
| Profil de communication `/api/v1/comm-profile` | IMPLÉMENTÉ (testé sur PostgreSQL réel, schéma isolé) / PROPOSÉ | `backend/src/modules/commProfile/`, mêmes tests |
| Migration `20261209000000_comm_status_profile` | écrite, appliquée **uniquement** au schéma de test `comm_offline_test` ; **non appliquée** à `public` | `backend/prisma/migrations/20261209000000_comm_status_profile/` |
| Annuaire V1 service-à-service (profils, adhésions, organisations) | **OUVERT** | voir § 7 |
| Broker d'événements | **OUVERT** (charte § 14.2) | adaptateur `http` générique seulement |
| Déploiement | non déployé | — |

---

### 2. Identité : IdentityContextPort

La source d'identité se choisit par `IDENTITY_PROVIDER`. Si la variable est vide, c'est `local_dev` hors production et `v1_http` en production.

| Valeur | Résolution | SQL sur les tables d'identité V1 | Accès ouvert de dev |
|---|---|---|---|
| `local_dev` | Jeton vérifié par Supabase Auth, profil et adhésions lus dans la base **locale** | oui (base locale uniquement) | possible (`DEV_OPEN_ACCESS`) |
| `v1_http` | `GET {V1_IDENTITY_BASE_URL}{V1_IDENTITY_ME_PATH}` avec le jeton de l'utilisateur relayé | **aucun** | refusé |
| `core_mesh` | Même contrat, via `{CORE_MESH_GATEWAY_URL}{CORE_MESH_IDENTITY_PATH}` | **aucun** | refusé |

Règles appliquées par le code :

- **Production.** `local_dev` y est refusé : le démarrage échoue. `v1_http` exige `V1_IDENTITY_BASE_URL` et `core_mesh` exige `CORE_MESH_GATEWAY_URL`.
- **Accès ouvert de développement.** `DEV_OPEN_ACCESS=true` n'est accepté que hors production, en `local_dev`, et pour une connexion TCP venant du poste (loopback, par défaut) ou, avec `DEV_OPEN_ACCESS_SCOPE=lan`, d'une adresse privée du réseau local, et sans en-tête de proxy (`X-Forwarded-For`, `Forwarded`).
- **Codes de retour de V1.**
  - `401` : jeton invalide, la requête reçoit 401.
  - `403` : refus, la requête reçoit 403.
  - réseau en panne ou `5xx` : la requête reçoit **503 `IDENTITY_UNAVAILABLE`**. Aucune dégradation silencieuse en accès anonyme.
- **Cache.** La mémoire est indexée par **empreinte SHA-256** du jeton (le jeton lui-même n'est jamais stocké). TTL : `IDENTITY_CACHE_TTL_MS`, 30 s par défaut.
- **Temps réel.** Chaque action sensible relit le profil :
  - en `local_dev`, dans la base locale ;
  - en mode HTTP, en revalidant le jeton de la session auprès de V1, conservé en mémoire du socket uniquement.

**Contrat attendu de V1 — `GET /api/v1/me`.** C'est le contrat que sert ce service lui-même et dont il hérite. Statut : PROPOSÉ, à confirmer par le propriétaire V1.

```json
{ "success": true, "data": { "user": {
  "id": "uuid", "email": "…", "phone": "+243…", "firstName": "…", "lastName": "…",
  "locale": "fr", "avatarUrl": null, "emailVerified": true, "phoneVerified": false,
  "organizations": [{ "id": "…", "name": "…", "slug": "…", "type": "COOPERATIVE", "countryCode": "CD", "roles": ["…"] }]
} } }
```

Une réponse 200 vaut « profil ACTIF » : c'est V1 qui refuse lui-même un compte suspendu ou supprimé.

**Profil de communication ≠ profil V1.** `/comm-profile` ne modifie jamais le compte V1 (nom légal, téléphone, e-mail, MFA). Il stocke un surnom, un avatar et des préférences de communication dans la table `comm_profiles`, propriété de ce service, clé `user_id` **sans clé étrangère** vers les tables V1.

#### En-têtes d'identité et d'organisation (clients et services)

| En-tête | Qui l'envoie | Rôle |
|---|---|---|
| `Authorization: Bearer <JWT V1>` | Web, Mobile | Identité humaine, toujours validée par V1 (ou par Supabase Auth en `local_dev`) |
| `X-Organization-Id` | Web, Mobile | Organisation **choisie** parmi les adhésions. Le serveur vérifie l'appartenance : une organisation tierce donne 404 |
| `Idempotency-Key` | Mobile (créations), services (toujours) | Rejeu sans doublon. La clé est rangée par utilisateur, ou par service |
| `X-Correlation-Id` | Tous, facultatif | Repris dans `correlation_id` des événements |
| `X-Dev-User-Id` | Développement local seulement | Accès ouvert `local_dev`. Ignoré dès qu'un proxy relaie la requête, et refusé en production |
| `Authorization: Bearer <jeton de service>` | Services V1→V10 | Uniquement sur `/api/v1/integration` (§ 4.1) |

---

### 3. Événements : EventPublisherPort

**Nommage.** Le format est `domaine.entite.action.vN` (motif `^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.v[1-9]\d*$`). Le sens d'un type ne change jamais : une évolution incompatible crée un `.v2` (charte § 12).

**Enveloppe.** Elle suit la charte § 8.4 et chaque type a son JSON Schema 2020-12 dans `backend/contracts/events/` :

```json
{
  "event_id": "uuid", "event_type": "comm.message.sent.v1", "schema_version": 1,
  "occurred_at": "2026-12-09T10:00:00.000Z", "producer": "core-com-01.communication",
  "correlation_id": "…", "causation_id": null,
  "tenant": { "organization_id": "…" }, "resource": { "type": "message", "id": "…" },
  "actor_id": "uuid", "classification": "internal",
  "payload": { "…": "identifiants uniquement" }
}
```

| Type | Ressource | Publié quand | Champs requis du payload |
|---|---|---|---|
| `comm.conversation.opened.v1` | conversation | ouverture par l'API d'intégration | `conversationId`, `subjectType`, `participantOrgIds` |
| `comm.message.sent.v1` | message | message accepté (y compris un rejeu hors ligne) | `conversationId`, `messageId`, `senderOrganizationId`, `attachmentCount` |
| `comm.call.started.v1` | call | appel créé (sonnerie), `media: "AUDIO"` | `callId`, `conversationId`, `kind`, `media`, `inviteeCount` |
| `comm.call.ended.v1` | call | appel terminé (`ENDED`) | `callId`, `status` |
| `comm.notification.requested.v1` | notification | notification demandée par un service | `notificationType`, `recipientCount`, `channels`, `requestedBy` |
| `comm.status.published.v1` | status | statut 24 h publié (un rejeu `localTempId` ne republie pas) | `statusId`, `authorOrganizationId`, `kind` (`TEXT`/`IMAGE`/`AUDIO`), `privacy`, `selectedAudienceCount`, `expiresAt`, `viaOfflineSync` |
| `comm.push.dispatched.v1` | push_dispatch | bilan d'un envoi Push vers au moins un appareil | `recipientId`, `notificationType`, `genre`, `devicesTargeted`, `sent`, `failed`, `revoked`, `skipped`, `quietHours` |

#### 3.1 Renommage `communication.*` → `comm.*` (v1.1)

Le préfixe `communication.` des cinq premiers types devient `comm.`, comme l'exige la consigne de cette livraison. Ce renommage est **sans impact consommateur** pour une raison vérifiable : aucun événement n'a été publié hors de ce dépôt. Le service n'est pas déployé, aucun relais CORE-EVT-02 n'est branché, et le registre CORE-EVT-01 n'existe pas encore. Les anciens schémas `communication.*.schema.json` ont été retirés. Une fois un type publié en production, il ne serait plus renommé : on créerait un nouveau type et une période de coexistence (charte § 12.3).

**Règles de contenu.** Le payload est validé contre le catalogue. Sont **refusés** :

- toute clé non déclarée ;
- `phone`, `email`, `firstName`, `lastName`, `name` ;
- `body`, `text`, `content`, `token`.

Aucun contenu de message ou de statut (texte, légende, média) ne sort donc dans un événement. Un test vérifie que les schémas publiés correspondent au catalogue (`npm run check:contracts`).

**Adaptateurs.** L'adaptateur se choisit par `EVENT_PUBLISHER`.

| Valeur | Garantie |
|---|---|
| `outbox` (défaut) | Ligne `domain_events` écrite **dans la transaction métier**. Un échec annule l'opération. L'identifiant de la ligne vaut `event_id` |
| `http` | `POST CORE_EVT_RELAY_URL` **après commit**, avec `Idempotency-Key = event_id`. 3 tentatives avec attente exponentielle ; un 409 compte comme déjà reçu |
| `log`, `none` | Développement |

Limite connue du mode `http` : il n'y a pas de relecture d'Outbox. Une panne entre le commit et l'envoi perd l'événement, alors que l'Outbox ne le perd jamais. Pour la livraison « au moins une fois », le mode recommandé est `outbox` lu par CORE-EVT-02 (choix du broker : OUVERT).

`comm.push.dispatched.v1` est publié **après** l'envoi aux fournisseurs, hors transaction métier, puisqu'il rend compte d'un effet externe. Son échec de publication est journalisé et n'annule pas l'envoi.

---

### 4. Contrats `/api/v1`

Contrat complet : `backend/src/docs/openapi.json` (52 chemins), aligné sur les routes montées par `npm run check:contracts`.

| Préfixe | Ce qu'il couvre | Authentification |
|---|---|---|
| `/me` | Identité et permissions de communication | JWT V1 |
| `/me/push-devices` | Appareils Push (les siens uniquement) | JWT V1 |
| `/notifications` | Notifications et préférences | JWT V1 |
| `/sms` | Consentement SMS, réglages et heures silencieuses | JWT V1 |
| `/messaging` | Conversations, messages, groupes, blocages, pièces jointes et `sync` | JWT V1 + `X-Organization-Id` |
| `/calls` | Appels **audio** uniquement | JWT V1 + `X-Organization-Id` |
| `/statuses` | Statuts éphémères 24 h (§ 4.2) | JWT V1 + `X-Organization-Id` |
| `/comm-profile` | Profil de communication (§ 4.3) | JWT V1 |
| `/integration` | API service-à-service (§ 4.1) | jeton de service |

Les écritures de `/messaging`, `/calls`, `/statuses` et `/comm-profile` passent la garde de communication (compte vérifié). Deux `POST` de lecture en sont exemptés : `/messaging/sync` et `/statuses/:id/view`.

#### 4.1 API d'intégration V1 → V10 : `/api/v1/integration`

**Authentification.** Elle se fait par `Authorization: Bearer <jeton de service>`. Les jetons sont déclarés dans `INTEGRATION_SERVICE_TOKENS` (`nom:jeton`, 32 caractères au moins), le mécanisme V1 existant, comparé en temps constant.

**Moindre privilège.** `INTEGRATION_SERVICE_SCOPES` liste les opérations par service, par exemple `v2-marketplace:conversations|notifications,v9-gouv:sms`. Un service sans entrée est entièrement refusé (403).

**Cloisonnement.** Un jeton de service n'ouvre aucune route utilisateur, et un jeton utilisateur n'ouvre pas cette API. Les deux sens sont testés en e2e.

**Idempotence.** `Idempotency-Key` est **obligatoire** (422 sinon). La clé est rangée par service : un service ne peut jamais rejouer la réponse d'un autre.

| Opération | Corps | Réponse |
|---|---|---|
| `POST /integration/conversations` | `{ subjectType: "V2.ORDER", subjectId, participantOrgIds[2..20] }` | `201 { conversationId, created: true }`, ou `200` si la conversation du sujet existe déjà |
| `POST /integration/notifications` | `{ userIds[1..1000], type: "v2.order_status", title, body?, channels: ["IN_APP","PUSH","SMS"], link?: "/app/…", organizationIds? }` | `201 { created }` |
| `POST /integration/sms` | `{ userId, text ≤ 480, organizationIds? }` | `202 { sent, skipReason }` |

Précisions :

- **`subjectType`.** Il est **préfixé par la version propriétaire** (`V1.`…`V10.`). Le sujet reste la propriété métier du bloc appelant ; ce service ne stocke que la référence.
- **SMS.** Il emprunte **toujours** le chemin unique, qui applique dans l'ordre :
  1. le consentement opt-in ;
  2. le numéro vérifié ;
  3. les heures silencieuses : celles de la plateforme, puis celles du **profil de communication** du destinataire ;
  4. les plafonds journaliers ;
  5. le repli Twilio.

  Un SMS non envoyé n'est pas une erreur de contrat : la raison est dans `skipReason` (`NO_CONSENT`, `QUIET_HOURS`, `USER_QUIET_HOURS`, `NO_PHONE`…).
- **Appels.** Ils restent **initiés par une personne** : `POST /api/v1/calls` avec son JWT V1 et `X-Organization-Id`. Un service ne place pas d'appel au nom d'un utilisateur ; aucune règle de délégation n'est approuvée.

#### 4.2 Statuts éphémères 24 h : `/api/v1/statuses`

Permissions RBAC : `messages.read` pour lire et marquer vu, `messages.write` pour publier, téléverser et supprimer.

| Opération | Corps / paramètres | Réponse |
|---|---|---|
| `GET /statuses` | — | `200 { mine: { author, statuses[] }, recent: GroupeAuteur[], viewed: GroupeAuteur[], serverTime }`. Groupes « Mon statut », « Mises à jour récentes » (au moins un statut non vu), « Vues » |
| `POST /statuses/media/upload-url` | `{ mimeType: image/jpeg\|png\|webp \| audio/*, sizeBytes ≤ 10 Mo }` | `200 { media: { storageKey, mimeType, sizeBytes }, uploadUrl }`. URL signée de dépôt, clé rangée sous le préfixe `<organisation>/media/` de l'auteur |
| `POST /statuses` | `{ kind: TEXT\|IMAGE\|AUDIO, text ≤ 700, backgroundColor #RRGGBB, font SANS\|SERIF\|MONO\|MANUSCRITE, mediaKey, mediaMimeType, durationMs ≤ 60 000, caption ≤ 300, privacy: ALL_CONTACTS\|SELECTED, audienceOrgIds[], localTempId? }` | `201` statut créé, ou `200 { replayed: true }` si `localTempId` (ou `Idempotency-Key`) déjà vu |
| `POST /statuses/:id/view` | — | `200 { statusId, viewed: true }` ; idempotent (une vue par spectateur) ; `own: true` pour l'auteur |
| `GET /statuses/:id/viewers` | — | `200 { statusId, viewCount, items[{ viewer, viewedAt }] }` — **auteur seul** ; un spectateur aux accusés de lecture coupés est compté mais pas listé |
| `DELETE /statuses/:id` | — | `200 { statusId, deleted: true }` — auteur seul ; média supprimé |

Règles garanties par le serveur :

- **Durée.** `expiresAt = createdAt + 24 h`. C'est garanti par le code et par une contrainte `CHECK` en base.
- **Expiration.** Un statut expiré n'est **jamais** renvoyé : il est filtré à la lecture, et un `view` sur un statut expiré répond 404.
- **Purge.**
  - Où : à la volée lors de `GET /statuses`, et par la tâche `status.purgeExpired` toutes les 5 minutes.
  - Quoi : la ligne, ses vues (cascade) et le média.
  - Échec : si la suppression du média échoue, la ligne est conservée et retentée au passage suivant.
- **Audience.**
  - `ALL_CONTACTS` : même organisation, ou organisations partageant une conversation ouverte.
  - `SELECTED` : sous-ensemble choisi parmi ces contacts. Un `audienceOrgIds` hors contacts est refusé en 422.
  - Hors audience, ou relation bloquée dans un sens ou dans l'autre : 404, sans divulgation.
- **Médias.** Le statut accepte une image ou une note vocale. **Aucune vidéo** : `video/*` est refusé en 422. Une `mediaKey` hors du préfixe `<organisation>/media/` de l'auteur est refusée (`invalid_storage_key`).
- **Hors ligne (Mobile).**
  - Le statut est mis en file SQLite `status_outbox` avec `localTempId`.
  - Il est rejoué par `OfflineSyncEngine`.
  - Un refus définitif (4xx, sauf 408 et 429) le retire de la file et le signale à l'utilisateur.

#### 4.3 Profil de communication : `/api/v1/comm-profile`

| Opération | Corps | Réponse |
|---|---|---|
| `GET /comm-profile` | — | `200 { userId, persisted, displayName, accountName, effectiveDisplayName, avatarKey, avatarUrl, mood, moodSuggestions[], visibility{ lastSeen, readReceipts, statusPrivacy, statusAudienceOrgIds }, quietHours{ enabled, start, end, timezone, activeNow, appliesTo, exceptions }, sms{ purpose, optedIn, consent, manageAt }, push{ devices[], available, manageAt }, updatedAt }` |
| `PUT /comm-profile` | Partiel, strict : `{ displayName?, avatarKey?, mood?, visibility?{ lastSeen: EVERYONE\|CONTACTS\|NOBODY, readReceipts, statusPrivacy, statusAudienceOrgIds }, quietHours?{ enabled, start HH:MM, end HH:MM, timezone IANA } }` | `200` profil complet |
| `POST /comm-profile/avatar/upload-url` | `{ mimeType: image/jpeg\|png\|webp, sizeBytes }` | `200 { media: { storageKey }, uploadUrl }` |

Effets appliqués par le serveur :

- **`lastSeen = NOBODY`.** La présence ne publie plus « vu à » de l'utilisateur. Réciprocité : l'utilisateur ne voit plus celui des autres.
- **`readReceipts = false`.** Les lectures de l'utilisateur sont masquées et l'événement temps réel de lecture n'est pas émis. Réciprocité : l'utilisateur ne voit plus les lectures des autres. Il n'apparaît pas non plus dans la liste des spectateurs de statuts.
- **`quietHours`.**
  - Bloque : les Push de genre `NOTIFICATION` et les SMS de notification.
  - Laisse passer : les appels entrants, les fins d'appel et les codes OTP.
  - Un Push retenu est compté `quietHours` dans `comm.push.dispatched.v1`.
- **SMS opt-in.** Le profil n'écrit pas le consentement : il **agrège** l'état de `/sms/consent`, seul point d'écriture.
- **Appareils Push.** De même, il agrège `/me/push-devices`, qui reste le seul point d'écriture et de retrait.

---

### 5. Données et migration

**Migration `20261209000000_comm_status_profile`** (additive, Expand). Elle crée :

- les tables `comm_profiles`, `comm_statuses`, `comm_status_views` ;
- les enums `CommStatusKind`, `CommStatusPrivacy`, `CommLastSeenVisibility` ;
- la contrainte `CHECK (expires_at = created_at + INTERVAL '24 hours')` ;
- RLS activé, avec `REVOKE` pour `anon` et `authenticated` (accès uniquement par le backend).

Elle ne contient **aucune clé étrangère vers les tables V1**, aucune modification de table existante et aucune suppression.

**Où elle a été appliquée.** Uniquement au schéma de test isolé `comm_offline_test`, par `npm run test:db:prepare`. **Elle n'a pas été appliquée au schéma `public`** (données V1/prod). Son application relève d'une autorisation de déploiement, et de l'arbitrage ARB-3 sur la base cible.

---

### 6. Variables à placer dans le coffre (Vault)

Aucune valeur n'est dans Git ; `backend/.env.example` ne porte que des noms. Variables **secrètes**, une par environnement, à faire tourner régulièrement :

| Variable | Usage |
|---|---|
| `INTEGRATION_SERVICE_TOKENS` | Jetons des services consommateurs |
| `CORE_EVT_RELAY_TOKEN` | Identité technique de ce service auprès du relais CORE-EVT-02 |
| `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY` | Stockage (URL signées des pièces jointes, médias de statut et avatars) ; identité en `local_dev` |
| `DATABASE_URL`, `DIRECT_URL` | Base de ce service (schémas de communication) |
| `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | Signature des jetons audio |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` | SMS |
| `FCM_PRIVATE_KEY`, `APNS_PRIVATE_KEY` (et `FCM_CLIENT_EMAIL`, `APNS_KEY_ID`) | Push |
| `SETTINGS_SECRET_KEY` | Chiffrement des paramètres secrets |
| `SMS_API_KEY`, `EMAIL_API_KEY` (si ces fournisseurs sont utilisés) | Canaux SMS / e-mail alternatifs |

Les statuts et le profil de communication n'ajoutent **aucun nouveau secret**. Ils réutilisent la clé de stockage pour les URL signées.

Variables **non secrètes** (configuration) :

- `IDENTITY_PROVIDER`, `V1_IDENTITY_BASE_URL`, `V1_IDENTITY_ME_PATH` ;
- `CORE_MESH_GATEWAY_URL`, `CORE_MESH_IDENTITY_PATH` ;
- `IDENTITY_HTTP_TIMEOUT_MS`, `IDENTITY_CACHE_TTL_MS` ;
- `EVENT_PUBLISHER`, `CORE_EVT_RELAY_URL` ;
- `INTEGRATION_SERVICE_SCOPES`.

**Interdit en production** (le démarrage échoue) : `DEV_OPEN_ACCESS=true` et `IDENTITY_PROVIDER=local_dev`.

---

### 7. Écarts ouverts : arbitrage demandé (charte § 0 point 14)

**ARB-1 — Annuaire V1 service-à-service (OUVERT).** Hors résolution de l'identité de l'appelant, le code lit encore **directement** des tables V1 dans sa base. Tant que V1 ne publie pas de contrat d'annuaire, ces lectures restent nécessaires en `local_dev`. En `v1_http` ou `core_mesh`, elles visent une base où ces tables n'existent pas ou sont vides : les fonctions concernées sont alors dégradées. Elles doivent passer par un contrat V1 (par exemple `GET /api/v1/integration/directory/...`) **à définir par le propriétaire V1**. Je ne l'ai pas inventé.

| Usage | Fichier |
|---|---|
| Destinataires d'un message (adhésions des organisations du fil) | `src/modules/messaging/messaging.service.js:826` |
| Organisations visibles, contacts, noms affichés | `messaging.service.js:75, 82, 109, 607, 1040` |
| Noms d'organisation des auteurs et spectateurs de statuts (repli si pas de nom de communication) | `src/modules/status/status.service.js:172` (v1.1) |
| Invitables d'un appel (adhésions) | `src/modules/calls/calls.service.js:177, 324` |
| Rooms temps réel (statut et adhésions) ; « vu à » des contacts | `src/realtime/bus.js:189`, `src/realtime/index.js:362` |
| Langue du destinataire des notifications | `src/shared/events.js:14, 190` |
| Téléphone du destinataire d'un SMS ; numéro vérifié | `src/shared/smsNotification.js:28`, `src/modules/smsDelivery/smsDelivery.service.js:332` |
| Existence d'un profil (blocage, push de test) | `src/modules/messaging/blocks.service.js:63`, `src/modules/push/push.service.js:189` |
| Tâches planifiées (adhésions) | `src/jobs/index.js:37` |
| Écriture `profiles.mfa_enabled` (code MFA hérité, sans route montée) | `src/shared/mfa.service.js:233, 367` |

**ARB-2 — Choix du broker** et mode de lecture de l'Outbox par CORE-EVT-02 : OUVERT (charte § 14.2).

**ARB-3 — Hébergement physique des schémas de communication** (DB_01 ou DB_02) : OUVERT (charte § 7.3). Aujourd'hui, une seule base, la même que V1. Les tables `comm_*` de la migration v1.1 sont concernées.

**ARB-4 — Appels initiés par un service** (IVR, rappels automatiques) : non autorisés tant qu'aucune règle de délégation n'est approuvée.

**ARB-5 — Règle de conflit Offline des statuts (PROPOSÉ).** La règle appliquée est la suivante : un statut publié hors ligne garde l'heure **serveur** de réception comme `createdAt`, donc sa durée de vie est de 24 h à partir de la synchronisation. Un statut rejoué après la fin de sa fenêtre locale n'est pas antidaté. La charte (§ 6.4) laisse la règle au domaine propriétaire : elle est à confirmer.
