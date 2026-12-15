# AUDIT-COMM-OFFLINE — Push · Messagerie & SMS · Appels audio · Synchronisation hors ligne

| | |
|---|---|
| Référence | AUDIT-COMM-OFFLINE · version 1.0 · 2026-12-09 |
| Périmètre | Application autonome locale `message-appel-ofline, push` : `backend/`, `apps/web/`, `apps/Mobile/` |
| Rattachement charte | CORE-MESH — CORE-INT-01 (Push, Messages, Appels) · CORE-EVT-02 + CORE-MDM-02 (Offline). Identité : V1 (Supabase Auth, RBAC). |
| Statut | **IMPLÉMENTÉ** localement (preuves § 4). **Non DÉPLOYÉ**. Aucun commit Git. Aucune intégration CORE-MESH réelle. |

> Ce document décrit l'état du code tel qu'il a été vérifié. Les points « bloqués » ou « ouverts » (§ 5) ne sont **pas** des fonctionnalités livrées.

---

## 1. Diagnostic et cause racine (RCA)

### 1.1 Backend

| # | Constat | Cause racine | Effet observé |
|---|---|---|---|
| B1 | Références V1 au démarrage (`server.js`, `jobs/index.js`, `config/hardware.js`) | Modules métier V1 retirés, câblage resté | Code mort, garde matériel inutile, purge de clés V1 |
| B2 | Avertissement `ERR_ERL_KEY_GEN_IPV6` (express-rate-limit 8) | Clé construite avec `req.ip` brut | Une même machine IPv6 obtenait plusieurs compteurs |
| B3 | Consentement SMS et webhook Twilio inaccessibles | `smsDelivery.routes` jamais monté | `/sms/consent` et le suivi de remise Twilio en 404 |
| B4 | Canal SMS des notifications **non gardé** | `notify` envoyait à `payload.phone` sans consentement, sans numéro vérifié, sans silence ni plafond | Risque d'envoi vers un numéro arbitraire |
| B5 | Pièces jointes impossibles | Web et Mobile appelaient `/media/upload-url` + `/media/:id/confirm` (module Médias V1 non monté) | 404 systématique ; côté Mobile, file hors ligne bloquée en reprises |
| B6 | Purge d'idempotence destructrice | `purgerClesExpirees` supprimait **toutes** les clés de la table partagée | Effacement des clés d'idempotence V1 |
| B7 | Contrat OpenAPI faux | 144 chemins annoncés, dont ~101 V1 non montés | Documentation et tests de contrat trompeurs |
| B8 | Sujets de conversation V1 | `loadSubject` interrogeait des tables V2 (LISTING, ORDER…) | Erreurs sur sujets non supportés |
| B9 | Aucun accès sans écran de connexion | Seul un jeton Supabase était accepté | Application inutilisable en local sans module d'authentification |

### 1.2 Web (`apps/web`)

| # | Constat | Cause racine |
|---|---|---|
| W1 | Build TypeScript en échec (1 erreur de base) | Import `@/pages/NotFound` inexistant |
| W2 | Appels entrants jamais affichés | `CallOverlay` importé mais **jamais rendu** dans `AppLayout` |
| W3 | Redirections et liens vers `/auth/login`, `/auth/register`, profil, services, pages métier | `AuthGate`, `AppLayout`, `Header`, `Sidebar`, `space-nav`, `endpoints` conçus pour V1 |
| W4 | Signalement de message en 404 | `POST /messaging/messages/:id/report` (modération V1) non monté |
| W5 | `PATCH /me` à chaque changement de langue | `useLocaleSync` appelait l'API de compte V1 |
| W6 | Fichiers `.doc/.docx` proposés puis refusés | `accept` du sélecteur non aligné sur le serveur |

### 1.3 Mobile (`apps/Mobile`)

| # | Constat | Cause racine |
|---|---|---|
| M1 | **Sync hors ligne et temps réel jamais démarrés** sans connexion | `store/auth.ts` passait en `anonymous` faute de jeton ; `OfflineSyncEngine.start()` et `realtime.connect()` dépendent de `authenticated` |
| M2 | Refresh vers `/auth/refresh` (V1) | Handler de refresh du module d'authentification retiré |
| M3 | Bouton **« Appel vidéo (bientôt) »** dans l'en-tête de discussion | Contraire à la règle « appels AUDIO uniquement » |
| M4 | Liens vers `/accueil`, `/profil`, `/admin/*`, `/farmer/*`, `/organization/*`, `/auth/login` | `AppHeader`, `MenuEspace`, `space-nav`, `States.AuthGate`, `useDeconnexionSure` |
| M5 | Partage de parcelle en 404 | `ChoixParcelle` → `GET /plots` (module Parcelles V1) ; carte → `/farmer/plots/:id` |
| M6 | Signalement en 404 | `FeuilleSignalement` → route de modération V1 |
| M7 | Pièces jointes hors ligne jamais remises | `OfflineSyncEngine` → `/media/upload-url` + `/confirm` (V1) |
| M8 | Formats acceptés côté client mais refusés par le serveur | `video/mp4`, `audio/wav` dans `MIMES_ACCEPTES` ; `audio/aac` absent |
| M9 | Type `ConversationSubject` V1 | `'LISTING' \| 'ORDER' \| …` au lieu de `'DIRECT' \| 'GROUP'` |
| M10 | Textes d'autorisation iOS trompeurs | Caméra/photos/localisation décrites pour parcelles, lots, marchés (V1) |

---

## 2. Analyse d'impact et risques

- **Blocs** : aucun bloc métier modifié. Aucune table, migration, service ou événement créé. Aucune intégration CORE-MESH ajoutée.
- **Identité (V1)** : aucune authentification parallèle. L'accès ouvert de développement **ne crée aucun compte et n'émet aucun jeton** ; il rattache une requête locale à un profil V1 **existant et ACTIF**, avec la même règle d'accès qu'un jeton Supabase (`refusAccesProfil`). Les écritures exigent un profil vérifié (règle V1 `requireVerifiedForWrites`, conservée).
- **Sécurité du mode développement** : actif seulement si `DEV_OPEN_ACCESS=true` **et** hors production. Accepté seulement si la connexion TCP vient de la boucle locale (`socket.remoteAddress`) **et** sans en-tête `X-Forwarded-For` / `Forwarded`. Le démarrage **échoue** en production (garde placée en premier dans `config/env.js`).
- **Multi-tenant** : `X-Organization-Id`, `resolveTenant` et RBAC inchangés. Les permissions renvoyées par `GET /me` servent à l'affichage ; le serveur revérifie tout.
- **SMS** : désormais **opt-in** (préférence explicitement activée), puis chemin gardé unique `sendAlertSms` (numéro du profil vérifié → consentement → préférence → silence → plafond → Twilio avec repli).
- **Compatibilité** : les clients Web et Mobile n'appellent plus que des routes montées. Les sujets de conversation se limitent à `DIRECT` et `GROUP`.

---

## 3. Implémentation

### 3.1 Backend

| Fichier | Modification |
|---|---|
| `src/config/env.js` | Variables V1 retirées ; `DEV_OPEN_ACCESS`, `DEV_USER_ID` (UUID) ; garde **première** : refus en production ; `env.devOpenAccess` |
| `src/middleware/rateLimit.js` | `globalLimiter` + `writeLimiter` ; clé `user:<id>` sinon `ip:<ipKeyGenerator(ip)>` |
| `src/middleware/auth.js` | `estRequeteLocale`, `profilDeveloppementVise`, `resoudreUtilisateurDeveloppement` ; sans jeton : profil de dev si local, sinon 401 |
| `src/realtime/index.js` | Handshake : jeton, sinon `auth.devUserId` / `x-dev-user-id` avec le même contrôle de boucle locale |
| `src/modules/session/session.routes.js` (nouveau) | `GET /me` → `{ user, activeOrganizationId, permissions, devOpenAccess }` |
| `src/shared/smsNotification.js` (nouveau) | `envoyerSmsNotification` → `sendAlertSms` (numéro du profil, adhésion active) |
| `src/shared/events.js` | Canal SMS opt-in ; paramètre `sms.organizationIds` ; suppression de l'envoi brut |
| `src/modules/messaging/*` | Sujets `DIRECT`/`GROUP` ; `POST /messaging/attachments/upload-url` (MIME + 10 Mo, URL signée) ; idempotence facultative sur création de conversation et de groupe ; `message.received` → `IN_APP`, `PUSH`, `SMS` |
| `src/modules/calls/calls.routes.js` | `POST /calls` : `Idempotency-Key` facultative (`comm.call.start`) |
| `src/middleware/idempotency.js` | Portées `comm.*` ; la purge ne touche que `comm.*` |
| `src/routes/index.js`, `src/app.js` | Montage : health, `/me`, `/me/push-devices`, `/notifications`, `/messaging`, `/calls`, `/sms`, `/webhooks/twilio`, `/webhooks/livekit` ; OpenAPI filtrée (144 → 35 chemins) |
| `src/config/smsChannel.js` (nouveau), `src/integrations/sms.js` | Réglages SMS extraits de `hardware.js` (archivé) |
| `.env.example` | 38 clés V1 mortes retirées ; section `DEV_OPEN_ACCESS` / `DEV_USER_ID` |
| `package.json` | Scripts `test`, `test:e2e`, `check` |
| Tests ajoutés | `tests/devOpenAccess.test.mjs`, `tests/smsNotificationOptIn.test.mjs`, `tests/attachments.test.mjs`, `tests/e2e/communication.e2e.test.mjs` ; `tests/helpers/fakePrisma.mjs` : `include` imbriqués, `where` de relation, `select` sur `findUnique`, relation `profile.memberships` |

### 3.2 Web

| Fichier | Modification |
|---|---|
| `services/identite.ts` (nouveau) | Jeton externe, sinon `X-Dev-User-Id` (`VITE_DEV_USER_ID`) ; auth Socket.IO équivalente |
| `store/auth.ts` | `init()` → `GET /me` ; aucun login/logout ; état `anonymous` avec erreur affichée |
| `components/layout/AppLayout.tsx`, `Header.tsx` | Navigation Communication seule ; sélecteur d'organisation ; bandeau « contexte indisponible » ; **`<CallOverlay />` rendu** |
| `components/ui/AuthGate.tsx` | Plus aucun lien de connexion : chargement, explication, « Réessayer » |
| `lib/space-nav.ts`, `design-system/components/Sidebar.tsx` | Messages · Appels audio · Notifications · Préférences ; icône `appel` |
| `services/endpoints.ts`, `services/http.ts`, `services/realtime.ts`, `features/calls/realtime.ts` | API de communication seules ; identité via `identite.ts` |
| `pages/app/Messages.tsx` | Pièces jointes via `messagingApi.attachmentUploadUrl` (sans `/confirm`) ; signalement retiré ; `accept` aligné sur le serveur |
| `hooks/useLocaleSync.ts` | Lecture seule (plus de `PATCH /me`) |
| `App.tsx` | Import `NotFound` corrigé |
| `tests/messagerie-*.test.tsx` | Cas de signalement retirés ; cible tactile testée sur « Bloquer l'expéditeur » |

### 3.3 Mobile

| Fichier | Modification |
|---|---|
| `services/api/identite.ts` (nouveau), `lib/config.ts` | `EXPO_PUBLIC_DEV_USER_ID` → `X-Dev-User-Id` / `auth.devUserId` |
| `store/auth.ts` | `GET /me` ; **hors ligne : reprise du dernier profil connu** pour démarrer `OfflineSyncEngine` et la file locale ; aucun login/logout/refresh V1 |
| `services/api/http.ts`, `services/realtime.ts` | Identité via `identite.ts` ; en-tête MFA V1 retiré |
| `services/api/endpoints.ts` | `sessionApi`, `messagingApi` (+ `attachmentUploadUrl`), `blocksApi`, `notificationApi` uniquement |
| `services/OfflineSyncEngine.ts` | Pièces jointes via `/messaging/attachments/upload-url`, sans `/confirm` |
| `components/app/AppHeader.tsx`, `MenuEspace.tsx`, `lib/space-nav.ts`, `lib/redirects.ts` | Menu Communication seul ; plus de lien site public, profil, paramètres, espaces V1 |
| `components/ui/States.tsx` | `AuthGate` sans connexion ni inscription : explication et « Réessayer » |
| `features/messaging/conversation/*` | `FeuilleBlocage` (remplace `FeuilleSignalement`) ; **bouton vidéo retiré** ; partage de parcelle retiré ; carte parcelle d'anciens messages → application Cartes |
| `messageContent.ts` | Types MIME = copie exacte de `TYPES_PIECES_JOINTES` serveur (vidéo et WAV retirés, AAC ajouté) |
| `services/api/types.ts` | `ConversationSubject = 'DIRECT' \| 'GROUP'` ; `SessionUser`, `SessionContext` |
| `hooks/useLocaleSync.ts` | Lecture seule |
| `app.json` | Textes d'autorisation caméra, photos, localisation alignés sur la messagerie |
| `tests/*.test.mts` | Câblage du blocage ; « aucun bouton vidéo » ; formats refusés |

### 3.4 Vérification « appels AUDIO uniquement »

- Jeton LiveKit : `canPublishSources: [TrackSource.MICROPHONE]`, `canPublishData: false`, aucun droit d'administration (`backend/src/integrations/livekit.js`, testé dans `tests/calls.test.mjs`).
- Clients : seul `setMicrophoneEnabled` est appelé (Web et Mobile) ; aucune piste caméra ni partage d'écran dans `features/calls`.
- iOS CallKit : `supportsVideo: false` (`apps/Mobile/src/features/calls/systemCall.ts`).
- La permission caméra Mobile reste **uniquement** pour la photo jointe à un message.

### 3.5 Archives `_retrait-v1/`

91 fichiers déplacés, arborescence conservée : backend 51, Web 15, Mobile 25. Ce sont des modules V1 orphelins et les copies d'origine des fichiers réécrits. Rien n'a été restauré ni recréé. Le dossier peut être supprimé après revue.

---

## 4. Preuves (commandes exécutées le 2026-12-09)

| Cible | Commande | Résultat |
|---|---|---|
| Backend — unitaires | `npm test` | **163/163** |
| Backend — e2e in-process | `npm run test:e2e` | **11/11** |
| Backend — syntaxe | `npm run check` | **102/102** fichiers |
| Backend — configuration | `node scripts/check-env.mjs` | **0 écart** |
| Backend — contrat HTTP | `node scripts/smoke-http.mjs` | 36 opérations, 401×36, **aucune route fantôme** |
| Backend — démarrage réel | `node src/server.js` (PORT 4100, `JOBS_ENABLED=false`, base injoignable volontaire) | `GET /api/v1/health` **200** ; `GET /me` sans identité **401** ; `GET /farms` **404** ; aucun avertissement IPv6 |
| Web — types | `npx tsc --noEmit` | **0 erreur** (base de départ : 1) |
| Web — build | `npx vite build` | **OK** (avertissement : bloc LiveKit 537 kB > 350 kB) |
| Web — tests | `npx vitest run` | **60/60** |
| Mobile — types | `npx tsc --noEmit` | **0 erreur** |
| Mobile — tests | `node --test tests/` | **94/94** |

**Contenu de l'e2e in-process** (`tests/e2e/communication.e2e.test.mjs`). Il utilise l'application Express réelle et Socket.IO réel sur un port local, avec des requêtes HTTP réelles ; Prisma et le stockage sont des doubles, et `DATABASE_URL` est injoignable par construction. Il couvre :
- la santé ;
- les routes V1 en 404 ;
- `GET /me` avec le profil de dev ;
- le refus si `X-Forwarded-For` ou `Forwarded` est présent ;
- un profil inconnu (401) et un profil suspendu (403) ;
- un Bearer invalide (401) ;
- l'upload d'une pièce jointe : vidéo refusée (422), schéma strict, note vocale acceptée ;
- l'écriture refusée pour un profil non vérifié ;
- le handshake Socket.IO de dev accepté puis la **réception temps réel** de `notification:new` ;
- le handshake relayé refusé et le profil inconnu refusé.

---

## 5. Limites, écarts et points ouverts

| Statut | Point | Détail / arbitrage demandé |
|---|---|---|
| **BLOQUÉ** | Tests d'intégration sur **vraie base** (envoi de message et rejeu `localTempId` sans doublon, `POST /messaging/sync`, `POST /calls` → sonnerie → `accept` → jeton → raccrocher/refuser/expirer) | Aucun PostgreSQL local (ni Docker ni CLI Supabase). L'installation de `embedded-postgres` a été **refusée** par la politique d'exécution ; le Supabase distant est **partagé**, aucune donnée de test n'y a été écrite. Ces chemins reposent sur `$queryRaw` / `$executeRaw` : un double en mémoire ne les prouverait pas. **Décision requise** : autoriser `embedded-postgres`, fournir un Postgres local, ou une base Supabase de test dédiée. |
| **BLOQUÉ** | `scripts/check-migrations.mjs` | Requiert `pg` + `embedded-postgres` (non installés). |
| **NON PROUVÉ** | Envoi réel FCM / APNs / Twilio / LiveKit | Logique couverte par tests unitaires (push, repli Twilio, silence, jetons audio) ; aucun appel fournisseur réel. |
| **ÉCART CHARTE** (préexistant) | Lecture directe des tables V1 `Profile` / `Membership` via Prisma (base partagée) | Contraire à §3.5 / §8.3 (pas d'accès SQL interservices). **Arbitrage** : contrat V1 (API `/me` ou projection autorisée). |
| OUVERT | Aucune UI de consentement SMS | L'API `/sms/consent` est montée ; l'écran `sms-consent` redirige vers Notifications. Non recréé (consigne). Sans consentement, aucun SMS n'est envoyé. |
| LIMITE | Langue choisie à l'écran non persistée côté serveur | `PATCH /me` relevait du module de compte V1. |
| LIMITE | Mode dev sur téléphone physique | Par défaut (`DEV_OPEN_ACCESS_SCOPE=loopback`) : refusé. Option explicite `DEV_OPEN_ACCESS_SCOPE=lan` : adresses PRIVÉES du réseau local admises (192.168/16, 10/8, 172.16/12, IPv6 locales), jamais publiques ni relayées ; toujours interdit en production (testé : `tests/devOpenAccess.test.mjs`). |
| LIMITE | `DEV_USER_ID` doit viser un profil **vérifié** pour écrire | Règle V1 conservée (403 `accountNotVerified`). |
| INFO | `backend/docs/` supprimé par un tiers pendant la session | `env.js` cite encore `backend/docs/SUPABASE_CONNEXIONS.md` dans un avertissement. |
| INFO | Journaux `prisma:error` au démarrage si la base est injoignable | Le serveur reste disponible (`/health` 200). |

---

## 6. Traçabilité

- **Décisions appliquées** : charte AGK-ARCH-GLOBAL-001 (§6.3 répartition Push/Messages/Appels/Offline, §6.5 identité V1, §15 interdits) ; consignes de mission : appels audio uniquement, aucun écran de connexion, rien restauré, aucune intégration CORE-MESH prématurée, zéro commit.
- **Documents** : ce fichier (nouveau) ; `.env.example` backend, Web et Mobile mis à jour.
- **Git** : **aucun commit ni remote** — dépôt local, fichiers non suivis.

### Démarrage local sans écran de connexion

1. `backend/.env` : `DEV_OPEN_ACCESS=true`, `DEV_USER_ID=<UUID d'un profil V1 existant, ACTIF et vérifié>`, puis `npm start`.
2. Web : `npm run dev` (option : `VITE_DEV_USER_ID` pour un autre profil).
3. Mobile : émulateur Android ou Expo Web ; option : `EXPO_PUBLIC_DEV_USER_ID`.
