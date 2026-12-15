# Audit de livraison finale — Implantation directe CORE-MESH, isolation V1, Statuts 24 h, Profil de communication, Push/SMS, Appels audio, Offline

Référence : AGK-COMM-REL-001 · **Version 1.2** · 2026-12-09
Complète `AUDIT-COMM-OFFLINE.md` sans le modifier. La version 1.1 de ce fichier, avec sa propre annexe v1.0, est conservée telle quelle en annexe (charte § 0 point 6).
Documents associés :

- `INTEGRATION-V1-V10-COREMESH.md` **v1.2** ;
- `COREMESH-DIRECT-IMPLANTATION-MAP.md` **v1.0** (nouveau).

**Verdict.** Toutes les suites exécutées passent :

| Suite | Résultat |
|---|---|
| Backend unitaires | 205/205 |
| Backend e2e | 18/18 |
| Backend, PostgreSQL réel (schéma isolé `comm_offline_test`) | 18/18 |
| Web vitest | 76/76 |
| Mobile | 110/110 |

S'y ajoutent les contrôles de compilation et de contrat (§ 4). Le code ne contient **plus aucune dépendance SQL aux tables V1**. Le service n'est ni déployé, ni approuvé pour la production, et aucune migration n'a été appliquée à `public`.

**Trois actions vous reviennent** (détail au § 6) :

1. **Appliquer la migration `20261210000000_comm_directory_outbox_audit`** sur votre base de développement, ou ne pas lancer le nouveau code dessus. Sans elle, le backend de dev **échouera** : les lectures d'annuaire répondent 500, et les écritures aussi, car l'Outbox est transactionnelle. Ce n'est pas exécuté : c'est votre décision.
2. **Déclarer vos identités de développement** dans `backend/dev/identites.local.json`, à copier depuis `dev/identites.example.json`. L'accès ouvert ne lit plus les profils V1.
3. **Relancer `npx prisma generate` backend arrêté.** Le backend de dev (PID 29156, démarré à 16:11) verrouille le moteur natif. Il exécute déjà le nouveau code, donc il est concerné par l'action 1.

**Zéro commit.** `git rev-list --all --count` vaut `0` et `git remote -v` ne renvoie rien.

---

## 1. Diagnostic et cause racine (RCA)

| # | Constat de départ (v1.1) | Cause racine |
|---|---|---|
| R1 | Lectures SQL directes de `profiles`, `memberships`, `organizations` (ARB-1 : 10 familles d'usages listées en v1.1), alors que la consigne impose « aucune dépendance SQL directe aux tables V1 » | L'atelier a été extrait du monolithe V1 : le schéma Prisma embarquait les modèles V1 (Profile, Membership, Organization…), utilisés comme annuaire |
| R2 | Outbox écrite dans `domain_events` et audit dans `audit_logs`, deux tables V1 | Même héritage. Un service CORE-MESH ne doit écrire que dans son schéma (charte § 7.2) |
| R3 | 35 copies de migrations V1 dans l'atelier ; `seed.js` de référentiels V1 ; code MFA et paramètres d'administration (`mfa.service.js`, `mfaProof.js`, `settingsKey.js`) sans route montée | Copie intégrale du dépôt V1 lors de l'extraction |
| R4 | Accès ouvert de développement dépendant d'un profil V1 en base | Même héritage |
| R5 | `test:db:prepare` : dérive « détectée » à tort, code 1 | Sous Windows (`shell: true`), `cmd.exe` coupait l'URL de test à chaque `&` : l'URL était passée en argument de `prisma migrate diff` |
| R6 | Cycle d'imports `messaging ⇄ commProfile` | Table des types MIME logée dans le service de messagerie |
| R7 | Double Prisma de test peuplé de modèles V1 (`order`, `farm`, `profile`…) ; 663 traductions sur 780 jamais émises ; `check-migrations.mjs` inexécutable (`pg` et `embedded-postgres` absents) | Fichiers morts hérités |

## 2. Analyse d'impact et risques

**Périmètre.** CORE-MESH uniquement : CORE-INT-01, socle `core-common`, contrats CORE-EVT-01/02. Aucun bloc métier n'est modifié. Rien de ce qui a été supprimé n'est restauré : ni fermes, parcelles, coopératives, admin, blog, pages publiques, ni écran de connexion. Audio seul.

**Identité.**

- V1 reste propriétaire. L'identité est consommée comme `IdentityContext` ; les permissions qu'il porte font foi.
- Aucune authentification parallèle n'est créée.
- L'auto-enrôlement dans l'annuaire est une **projection propre**, pas une copie du référentiel V1.

**Contrats (compatibilité).**

- Additif : `POST /integration/directory`, portée `directory`.
- `/me` est inchangé pour les clients : Web et Mobile sont recompilés sans modification.
- Les 7 événements `comm.*.v1` sont inchangés ; seule leur table de stockage change, désormais `comm_outbox_events`.

**Données.**

- Migration additive `20261210` : 5 tables, RLS et `REVOKE`.
- Baseline `20261208` : à marquer appliquée sur la base partagée, jamais rejouée.
- Aucune migration destructive.

**Risques.**

- **Base de dev sans `20261210`** : le nouveau code échoue (500), voir action 1. C'est le risque principal à l'instant.
- **Annuaire incomplet tant que V1 ne pousse pas ses fiches** (ARB-1b). Seules les personnes ayant utilisé la communication sont connues, et seules les organisations dont `publicProfile` a été transmis sont listables.
- **Schéma `public` partagé** avec l'historique de migrations V1 : recommandation d'un schéma dédié (MAP § 8, ARB-3).
- **Permissions.** La matrice locale de repli ne couvre que les permissions de communication ; les rôles d'administration V1 ne donnent plus de droit implicite (`requireAdmin`, MFA retirés).

## 3. Implémentation

### 3.1 Backend : isolation V1

| Élément | Avant | Après |
|---|---|---|
| `prisma/schema.prisma` | Modèles V1 et relations vers Profile et Organization | **22 modèles de communication** seulement, aucune relation sortante, `directUrl = COMM_MIGRATION_DATABASE_URL` (garde-fou des migrations) |
| Annuaire | SQL V1 | `ports/directoryPort.js` + `comm_directory_users`, `comm_directory_organizations`, `comm_directory_memberships`, alimentés par l'IdentityContext (auto-enrôlement), `POST /integration/directory` et `dev/identites.local.json` |
| Outbox | `domain_events` | `comm_outbox_events` (`sequence`, `envelope`, `relayed_at`) |
| Audit | `audit_logs` | `comm_audit_events` |
| Permissions | `requireRole`, `requireAdmin`, `requireMfa`, `requireSuperAdmin` | `autorise(req, permission)` : permissions de l'IdentityContext, sinon matrice de communication (`shared/permissions.js`) |
| Interrupteurs d'exploitation | table `settings` V1 | `COMM_MODULES_DISABLED`, `COMM_MAINTENANCE` |
| Accès ouvert local | profil V1 en base, portée `loopback` par défaut | identité **déclarée** ou **connue de l'annuaire** ; portée **`lan` par défaut** (Wi-Fi privé `192.168.x.x`, `10.x.x.x`, `172.16–31.x.x`), jamais relayée, jamais en production |
| Migrations | 35 copies V1 | `20261208000000_comm_baseline`, `20261209000000_comm_status_profile` (inchangée), `20261210000000_comm_directory_outbox_audit` |

**Fichiers supprimés.** Une sauvegarde de chacun est conservée hors du dépôt, dans le scratchpad de session :

- `prisma/seed.js` ;
- les 35 migrations V1, dont les originaux restent dans le dépôt V1 ;
- `src/shared/mfa.service.js`, `src/shared/mfaProof.js`, `src/config/settingsKey.js` ;
- `scripts/check-migrations.mjs` (remplacé par `test:db:prepare`) ;
- `storage/`, vide.

### 3.2 Backend : découpage par domaines (portage NestJS)

- `src/domains/catalogue.js` (`@ts-check`, typé en JSDoc) déclare les **7 domaines** : push, calls-audio, messaging, status-24h, comm-profile, sms-delivery, offline-sync, ainsi que le socle. Pour chacun : cible CORE-MESH, lot, modules, opérations, tables, événements, routes et dépendances.
- `tests/domains.test.mjs` le maintient vrai, et vérifie que le graphe des domaines est **sans cycle**.
- Le cycle `messaging ⇄ commProfile` est supprimé par `src/shared/media/typesMime.js` (fonctions pures, ré-exportées par `messaging.service` pour la compatibilité).

### 3.3 Backend : contrats, tests et outillage

- **OpenAPI.** Ajout de `POST /api/v1/integration/directory` avec un schéma complet (53 chemins). La description générale est corrigée : elle renvoyait à un fichier absent.
- **Préparation de la base de test.** `scripts/test-db/schema-isole.mjs` : l'URL n'est plus passée en argument (`--from-schema-datasource`), le code « dérive » (2) est distingué de « erreur » (1), et stderr est affiché, masqué.
- **Double Prisma de test.** Modèles dérivés **du schéma**. Un modèle absent (V1) est **refusé**. Les filtres sur une relation déclarée et les `where` imbriqués sont désormais supportés.
- **Catalogue i18n** : 780 → **117** entrées, toutes encore émises par `src/`.
- **Nouveaux tests.**
  - `tests/v1Isolation.test.mjs` : schéma, délégués utilisés, SQL brut et migrations.
  - `tests/directoryPort.test.mjs` : projection, inactivation, valeurs absentes, limitation, panne non bloquante, lectures filtrées, import idempotent.
  - `tests/domains.test.mjs`.
  - `tests/i18n.test.mjs` : doublons, paramètres, aucune entrée morte.
  - e2e : annuaire, avec portée, rejeu et identités déclarées.
  - DB : seules des tables de communication, sous RLS, sans clé étrangère sortante ; `/integration/directory` sur PostgreSQL réel.
- **Tests mis à jour** : devOpenAccess, ports, notifyManyF04, smsNotificationOptIn, e2e et DB (annuaire au lieu des profils V1 ; assertions sur `comm_outbox_events`).

### 3.4 Clients Web et Mobile

Aucune modification dans cette passe : le contrat `/me` est inchangé. La navigation à 4 onglets, les statuts et le profil de communication de la v1.1 restent en place (annexe).

## 4. Preuves (commandes réellement exécutées le 2026-12-09)

| Commande (répertoire) | Résultat exact |
|---|---|
| `npm run check` (backend) | `122/122 fichiers valides (node --check)` |
| `node scripts/check-env.mjs` | `Aucun écart : toute variable utilisée est documentée, toute variable documentée est utilisée.` (11 lues par `src/`, 83 dans `.env.example`, 85 clés de schéma) |
| `npm run check:contracts` | `Contrat OpenAPI aligné : 53 chemins.` · `Schémas d’événements à jour.` |
| `node scripts/smoke-http.mjs` (base injoignable `127.0.0.1:9`, accès ouvert coupé) | 63 opérations, `200×1 · 401×61 · 403×1`, `Aucune route fantôme` |
| `npm test` (base injoignable) | `tests 205 · pass 205 · fail 0` |
| `npm run test:e2e` (base injoignable) | `tests 18 · pass 18 · fail 0` |
| `npm run test:db:prepare` (schéma `comm_offline_test` seul) | les 3 migrations `✓`, puis `✓ aucune dérive entre les 3 migrations et schema.prisma` |
| `npm run test:db` (exécuté deux fois, avant et après le découpage MIME) | `tests 18 · pass 18 · fail 0` les deux fois, sans avertissement de nettoyage |
| Comptage de toutes les tables de `comm_offline_test` après le second passage | `lignes restantes: 0` |
| `tsc --noEmit --allowJs --checkJs --strict` sur `src/domains/catalogue.js` et `src/shared/media/typesMime.js` | code de sortie 0 |
| `npx tsc --noEmit` (apps/web) | code de sortie 0 |
| `npx vite build` (apps/web) | `✓ built in 15.46s` |
| `npx vitest run` (apps/web) | `Test Files 7 passed (7)` · `Tests 76 passed (76)` |
| `npx tsc --noEmit` (apps/Mobile) | code de sortie 0 |
| `npm test` (apps/Mobile) | `tests 110 · pass 110 · fail 0` |
| `git rev-list --all --count` ; `git remote -v` | `0` ; aucune ligne |

Les 18 scénarios réels couvrent les quatre parcours exigés :

1. statuts, vues, disparition et purge après 24 h (statut, vues et média) ;
2. `/comm-profile`, opt-in Push et SMS, `quietHours` appliquées (`USER_QUIET_HOURS`) ;
3. messagerie, rejeu idempotent `localTempId` (une seule ligne, identifiant serveur = identifiant local), puis `/messaging/sync` ;
4. appel audio complet (sonnerie, acceptation, jeton `canPublishSources = ['microphone']`, fin ; refus ⇒ `DECLINED`, sonnerie expirée ⇒ `MISSED`).

S'ajoutent les scénarios d'isolation V1 et d'annuaire décrits au § 3.3.

## 5. Lancement local

1. Copier `backend/dev/identites.example.json` en `backend/dev/identites.local.json` et l'adapter (UUID, organisations, rôles).
2. Mettre `DEV_OPEN_ACCESS=true` et `DEV_USER_ID=<un des UUID>`. `DEV_OPEN_ACCESS_SCOPE=lan` (défaut) admet un téléphone sur le même Wi-Fi privé.
3. La base de dev doit avoir reçu `20261210` (action 1).
4. Lancer comme avant (annexe, A.5).

## 6. Points d'exploitation à connaître

### 6.1 Base de développement : migration à décider

Ordre sur la base partagée existante, si vous l'autorisez :

1. `prisma migrate resolve --applied 20261208000000_comm_baseline` : les 14 tables existent déjà, la baseline ne doit pas être rejouée ;
2. `20261209000000_comm_status_profile` si elle n'est pas encore appliquée ;
3. `20261210000000_comm_directory_outbox_audit`.

Il faut fournir `COMM_MIGRATION_DATABASE_URL`. Ce schéma `public` porte aussi l'historique de migrations de V1 : voir la recommandation de schéma dédié (MAP § 8) avant toute décision. **Rien de cela n'a été exécuté.**

### 6.2 Moteur Prisma verrouillé

`npx prisma generate` échoue toujours sur le renommage du moteur natif (`EPERM`). Le client JavaScript, lui, est à jour : il contient `commDirectoryUser`, et toutes les suites ci-dessus tournent avec lui. Le verrou vient du backend de dev relancé de votre côté (`node src/server.js`, PID **29156**, démarré à 16:11 ; l'ancien PID 8320 n'existe plus). Je ne l'ai pas arrêté. Ce processus a démarré **après** les modifications du code : il sert donc le nouveau code, et ses lectures d'annuaire comme ses écritures (Outbox) échoueront tant que `20261210` n'est pas appliquée à sa base. Je ne l'ai pas interrogé, pour ne rien écrire sur la base partagée. Les fichiers `.tmp` laissés par l'échec ont été supprimés.

**Action :** arrêter le backend de dev, lancer `npx prisma generate`, puis le relancer.

### 6.3 Incident de la passe précédente

Inchangé (annexe A.6).

## 7. Limites restantes et arbitrages

- **ARB-1 (CLOS).** La dépendance SQL à V1 est supprimée.
- **ARB-1b (PROPOSÉ).** V1 pousse ses fiches (`/integration/directory`) ou publie des événements d'identité. À arbitrer par le propriétaire V1.
- **ARB-2, ARB-3, ARB-4 (OUVERTS).** Broker ; placement DB_01 ou DB_02 et schéma dédié ; appels initiés par un service.
- **ARB-5 (PROPOSÉ).** Heure serveur pour les statuts synchronisés.
- **ERD v1.1.** CORE-INT-01 y est validé avec 5 entités d'intégration générique : les 22 tables de communication y sont **absentes**, donc PROPOSÉES. L'ERD interdit toute migration sans autorisation (§ 9). Voir MAP § 6.2.
- **Numéros de lot (0, 3, 4/5, 8)** : issus de la consigne, absents des documents CORE-MESH approuvés, donc PROPOSÉS.
- **« Services purs et typés ».** Le découpage livré est un **manifeste typé et vérifié** (`@ts-check`, `tsc --strict`, tests). Les services eux-mêmes restent en JavaScript et reçoivent la requête (`req`) : leur réécriture en TypeScript sans `req` se fera au portage NestJS, domaine par domaine. Je ne l'ai pas faite ici pour ne pas déstabiliser des parcours prouvés.
- **Non vérifié ici.**
  - Le rendu visuel réel des écrans : ni capture, ni Expo sur téléphone.
  - Un appel audio entre deux appareils réels.
  - Le dépôt réel des médias sur Supabase Storage : neutralisé dans les tests.
  - Le comportement du nouveau code sur votre base de dev sans `20261210`. Prévu en échec : non exécuté, pour ne rien écrire sur la base partagée.
- **Schéma `comm_offline_test`.** Toujours présent sur le serveur, vide (0 ligne). Sa suppression est une décision à prendre.

## 8. Traçabilité

- **Décisions appliquées** : charte AGK-ARCH-GLOBAL-001, § 0 (points 6, 9, 11, 13 et 14), § 1.2, § 6.2–6.5, § 7.2, § 8.2–8.4, § 9, § 12, § 14.3 ; ERD CORE v1.1 § 5.2, 5.6, 5.7, 5.8 et § 9.
- **Documents :**
  - `COREMESH-DIRECT-IMPLANTATION-MAP.md` v1.0 (nouveau) ;
  - `INTEGRATION-V1-V10-COREMESH.md` v1.2 (v1.1 en annexe) ;
  - ce fichier v1.2 (v1.1 en annexe) ;
  - `backend/src/docs/openapi.json` (53 chemins) ;
  - `backend/.env.example`.
- **Migrations** : `backend/prisma/migrations/` (3).
- **Commit** : aucun (exigence « zéro commit »).

---

# Annexe — Version 1.1 (conservée telle quelle, titres décalés d'un niveau)

## Audit de livraison finale — Navigation 4 onglets, Statuts 24 h, Profil de communication, Push/SMS, Appels audio, Offline

Référence : AGK-COMM-REL-001 · **Version 1.1** · 2026-12-09
Complète `AUDIT-COMM-OFFLINE.md` sans le modifier. La version 1.0 de ce fichier est conservée telle quelle en annexe (charte § 0 point 6).
Contrats d'intégration : `INTEGRATION-V1-V10-COREMESH.md` **v1.1**.

**Verdict.** Toutes les suites et tous les contrôles exécutés passent (§ 4), dont **16 scénarios sur PostgreSQL réel** dans le schéma isolé `comm_offline_test`. Ils couvrent les quatre parcours exigés :

1. statuts, vues, masquage et purge 24 h ;
2. profil de communication, Push, SMS opt-in et heures silencieuses ;
3. messagerie, rejeu idempotent `localTempId` et `/messaging/sync` ;
4. appel audio complet.

L'application n'est ni déployée, ni approuvée pour la production, et la migration n'est pas appliquée à `public`.

Deux actions vous reviennent :

- **redémarrer le backend de dev** (§ 6.1) ;
- **arbitrer ARB-1 et ARB-5** (§ 7).

**Zéro commit.** `git rev-list --all --count` vaut `0` (« your current branch 'main' does not have any commits yet ») et `git remote -v` ne renvoie rien.

---

### 1. Diagnostic et cause racine (RCA)

| # | Constat de départ | Cause racine |
|---|---|---|
| S1 | Pas de navigation basse : Discussions et Appels mélangés dans un écran à onglets internes, profil V1 accessible | Navigation héritée de V1 (menus d'espace), sans barre dédiée à la communication |
| S2 | Aucun statut éphémère (ni modèle, ni API, ni écran) | Capacité jamais construite |
| S3 | Aucun profil de communication : nom et avatar venaient du compte V1, sans réglage de visibilité ni d'heures silencieuses personnelles | Préférences dispersées (`/sms`, `/me/push-devices`, préférences de notification), sans agrégat ni réglages de confidentialité |
| S4 | Événements nommés `communication.*.v1`, alors que la consigne demande `comm.*` ; pas d'événement de statut ni de bilan Push | Catalogue initial |
| S5 | Accusés de lecture et « vu à » toujours visibles | Aucune préférence de confidentialité côté serveur |

### 2. Analyse d'impact et risques

- **Périmètre.** Le service reste dans CORE-MESH (CORE-INT-01 ; Offline serveur : CORE-EVT-02/MDM-02 côté contrat).
  - Aucun bloc métier n'est touché.
  - Rien de ce qui a été supprimé n'est restauré : ni fermes, parcelles, coopératives, admin, blog, pages publiques, ni écran de connexion.
  - L'onglet Profil n'ouvre **jamais** le profil métier V1.
- **Identité.** V1 reste propriétaire. `comm_profiles` stocke un surnom et des préférences, clé `user_id` **sans FK** vers V1. Aucune authentification parallèle.
- **Données.**
  - Migration additive `20261209000000_comm_status_profile` : 3 tables `comm_*`, 3 enums, `CHECK` 24 h, RLS, REVOKE `anon`/`authenticated`.
  - Aucune table existante modifiée, aucune suppression.
  - Appliquée **seulement** à `comm_offline_test` ; **non appliquée** à `public`.
- **Contrats.**
  - Ajouts : `/statuses` (6 opérations), `/comm-profile` (3 opérations), 2 événements.
  - Renommage des 5 événements `communication.*` en `comm.*` : sans consommateur réel, car rien n'est déployé et aucun relais n'est branché. Justification : `INTEGRATION-V1-V10-COREMESH.md` § 3.1.
  - Contrat OpenAPI : 45 → **52 chemins**.
- **Multi-tenant et confidentialité.**
  - L'audience d'un statut est calculée côté serveur. Hors audience, relation bloquée ou statut expiré : réponse 404, sans divulgation.
  - Les spectateurs ne sont visibles que de l'auteur.
  - Les accusés coupés et le « vu à » masqué sont réciproques.
  - Les payloads d'événements ne contiennent aucun texte, aucune légende ni aucun média.
- **Audio uniquement.**
  - Statuts : `video/*` est refusé en 422.
  - Web : l'enregistrement vocal appelle `getUserMedia({ audio: true, video: false })`.
  - Aucune occurrence de `getDisplayMedia`, de caméra LiveKit ni de `video: true` dans `apps/web/src`, `apps/Mobile/src` et `backend/src` (recherche exécutée).
- **Risques résiduels.**
  - ARB-1 : l'annuaire V1 est lu par SQL, avec un usage de plus, le repli du nom d'organisation des statuts.
  - ARB-5 : règle de conflit Offline des statuts, à confirmer.
  - Serveur de dev non redémarré (§ 6.1).

### 3. Implémentation

**Navigation, exactement 4 onglets** : Discussions · Statuts · Appels · Profil.

- **Mobile.**
  - `src/components/navigation/TabBar.tsx` et `barreBasse.ts` : barre rendue sous le `Stack`, `router.replace`.
  - Badges : messages non lus, et auteurs ayant des statuts non vus.
  - La barre est masquée dans un fil ouvert et dans la visionneuse ou la composition de statut.
- **Web adaptatif.**
  - `components/layout/BarreOnglets.tsx` et `lib/barreOnglets.ts` : barre basse sous `lg`, barre latérale au-delà.
  - Routes : `/messages` → `/app/messages`, `/calls` → `/app/calls`, `/status`, `/comm-profile`.
- **Discussions.** Seuls les onglets internes Directes et Groupes restent. Les Appels ont leur propre écran : historique et lancement d'appel audio.

**Statuts 24 h.**

- **Backend : `backend/src/modules/status/`.**
  - **Publication** : texte stylé (8 fonds, 4 polices), photo ou note vocale ≤ 60 s, plus une légende.
  - **Audience** : `ALL_CONTACTS` ou `SELECTED`.
  - **Rejeu** : `localTempId` (unicité `user_id, local_temp_id`) ou `Idempotency-Key`.
  - **Liste groupée** : Mon statut / Récents / Vus.
  - **Vues** : idempotentes ; la liste des spectateurs n'est visible que de l'auteur. Suppression possible.
  - **Purge** : à la volée, et tâche `status.purgeExpired` dans `backend/src/jobs/` (toutes les 5 min, médias compris).
  - **Événement** `comm.status.published.v1` dans la transaction (Outbox) ; temps réel `status:published`.
- **Web : `pages/app/Statuts.tsx`.**
  - Liste en trois sections et composition plein écran : texte, photo, vocal MediaRecorder avec arrêt automatique à 60 s, légende, audience choisie parmi les contacts de discussion.
  - Dépôt par URL signée, puis publication avec `localTempId`.
  - Visionneuse plein écran :
    - barre de progression segmentée ;
    - pause, clavier ← → Échap, zones de tap ;
    - marquage vu optimiste ;
    - compteur et liste des spectateurs ;
    - suppression.
  - Tout statut expiré est filtré à l'affichage.
- **Mobile.** Écrans `status/index`, `status/new` et `status/view`, avec les mêmes fonctions.
  - **Hors ligne** : instantané SQLite `status_cache` et file `status_outbox`.
  - **Rejeu** : par `OfflineSyncEngine.triggerSync` (`traiterFileStatuts`), avec attente exponentielle.
  - **Refus définitif** : retiré de la file et signalé, avec « Renvoyer » ou « Abandonner ».
- **Logique pure partagée.** `features/status/logiqueStatuts.ts` est identique sur Web et Mobile, hors ligne d'en-tête ; un test le vérifie.

**Profil de communication.**

- **Backend : `backend/src/modules/commProfile/`.**
  - Données : nom affiché (repli : nom du compte), avatar, humeur (suggestions « Disponible », « Au champ »…).
  - Visibilité : « vu à » `EVERYONE`/`CONTACTS`/`NOBODY`, accusés de lecture, audience par défaut des statuts.
  - Heures silencieuses personnelles, avec fuseau IANA.
  - Agrégats en lecture seule de l'opt-in SMS et des appareils Push : les points d'écriture restent `/sms/consent` et `/me/push-devices`.
- **Effets serveur.**
  - `shared/silenceUtilisateur.js` : les heures silencieuses s'appliquent aux Push `NOTIFICATION` (`integrations/push.js`) et aux SMS (`smsNotification.js`, `USER_QUIET_HOURS`). Les appels entrants, les fins d'appel et l'OTP passent toujours.
  - `messaging.service.js` : masquage réciproque des accusés de lecture.
  - `realtime/index.js` : « vu à » selon la visibilité.
  - Événement `comm.push.dispatched.v1` après chaque envoi Push.
- **Web et Mobile.** `pages/app/ProfilCommunication.tsx` et `app/comm-profile.tsx` couvrent :
  - identité, avatar et humeur ;
  - visibilité et heures silencieuses ;
  - bascule SMS (`smsApi.grant` / `withdraw`) ;
  - appareils Push (liste et retrait) ;
  - lien vers les préférences de notification.

  Seuls les champs modifiés sont envoyés (`differencesProfil`).

**Contrats et documents.**

- `contracts/events/` : 7 schémas `comm.*`.
- `openapi.json` : 52 chemins.
- `INTEGRATION-V1-V10-COREMESH.md` v1.1 : `/statuses`, `/comm-profile`, événements, renommage, migration, Vault (aucun nouveau secret), ARB-5.

### 4. Preuves (commandes réellement exécutées le 2026-12-09)

| Commande | Résultat |
|---|---|
| `backend: npm test` | **186 / 186** (dont `tests/status.test.mjs` : 13 tests) |
| `backend: npm run test:e2e` (base injoignable `127.0.0.1:9`) | **15 / 15** |
| `backend: npm run test:db` (PostgreSQL réel, `comm_offline_test`) | **16 / 16** (détail ci-dessous) |
| `backend: npm run check` | 118 / 118 fichiers valides |
| `backend: npm run check:contracts` | OpenAPI aligné (**52 chemins**) ; schémas d'événements à jour |
| `backend: node scripts/check-env.mjs` | 0 écart (82 clés) |
| `backend: node scripts/smoke-http.mjs` (base injoignable, accès ouvert coupé) | 62 opérations, aucune route fantôme (200×1, 401×60, 403×1) |
| `apps/web: npx tsc --noEmit` | exit 0 |
| `apps/web: npx vite build` | exit 0 ; chunks `Statuts-*.js`, `ProfilCommunication-*.js` produits (avertissement de taille sur LiveKit, déjà connu) |
| `apps/web: npx vitest run` | **76 / 76** (7 fichiers, dont `tests/barre-onglets-statuts.test.ts`) |
| `apps/Mobile: npx tsc --noEmit` | exit 0 |
| `apps/Mobile: npm test` | **110 / 110** (30 suites) |
| Propreté | `_retrait-v1/` absent (racine, `apps/*`, `backend`) ; aucune référence `_retrait-v1` dans `src`/`scripts` ; 0 occurrence vidéo ou partage d'écran |

**Scénarios sur base réelle** (`tests/db/communication.db.test.mjs`). Avant toute écriture, la suite vérifie que `current_schema()` vaut `comm_offline_test`. Le stockage est rendu injoignable (`SUPABASE_URL=http://127.0.0.1:9`) et le suppresseur de médias est un double de test. Les données sont nettoyées à la fin. Aucune donnée V1/prod n'est touchée.

| Parcours exigé | Tests (intitulés exacts) |
|---|---|
| 1. Statuts + vues + masquage + purge 24 h | statut texte stylé (24 h exactes, Outbox sans texte) et rejeu `localTempId` · photo + légende ; validation (vidéo refusée, clé étrangère refusée) · `GET /statuses` groupé ; contact voit, non-contact non · vues enregistrées une fois, compteur et liste pour l'auteur seul · `SELECTED` : seul le contact choisi voit · après 24 h : masqué immédiatement, puis purgé (statut, vues, média) par la tâche · blocage étendu aux statuts |
| 2. comm-profile + Push/SMS opt-in + quietHours | `/comm-profile` : défauts, mise à jour, Push/SMS opt-in agrégés, quietHours appliquées · `/me/push-devices` · consentement SMS opt-in · accusés de lecture coupés par A |
| 3. Messagerie + rejeu `localTempId` + `/messaging/sync` | conversation directe, message, rejeu du même `localTempId` sans doublon · `POST /messaging/sync` renvoie le delta |
| 4. Appel audio complet | appel → sonnerie → accept → jeton AUDIO seul → fin · refusé ⇒ `DECLINED` ; sonnerie expirée ⇒ `MISSED` |

La contrainte `CHECK` des 24 h est prouvée : une écriture SQL qui la viole est rejetée (code PostgreSQL `23514`, visible dans le journal du test, attendu).

### 5. Lancement local

C'est inchangé (annexe A.5). Avant le premier lancement sur une base de développement, il faut appliquer la migration `20261209000000_comm_status_profile`. Cette décision est la vôtre : elle n'a pas été exécutée sur `public`.

### 6. Points d'exploitation à connaître

#### 6.1 Redémarrage du backend de dev requis

`prisma generate` a échoué sur le moteur natif (`EPERM`). Cause : le serveur de dev lancé par `npm run dev` (PID **8320**, `node src/server.js`) verrouille la DLL du moteur.

- J'ai demandé à arrêter ce processus ; le **mode automatique l'a refusé**, et je ne l'ai pas contourné.
- Le client JavaScript a été régénéré (les modèles `commStatus`, `commProfile` et `commStatusView` sont présents), et toutes les suites ci-dessus passent avec lui.
- Le processus 8320 est **toujours actif** et sert l'ancien code : il ne monte ni `/statuses` ni `/comm-profile`.

**Action :** arrêter et relancer `npm run dev`.

#### 6.2 Dépendances de `check-migrations.mjs`

`scripts/check-migrations.mjs` exige `pg` et `embedded-postgres`, non installés. C'est antérieur à cette passe, et je ne les ai pas installés sans décision. La migration v1.1 a été validée autrement : par `db push` sur le schéma isolé, la contrainte SQL post-push et les 16 tests réels.

#### 6.3 Incident de la passe précédente

Écritures possibles du smoke sur `DEV_USER_ID` avant le correctif R8 : voir l'annexe A.6. C'est inchangé, et toujours non vérifié en base.

### 7. Limites restantes et arbitrages

- **ARB-1 (OUVERT)** — annuaire V1 lu par SQL. Liste à jour, avec les numéros de ligne : `INTEGRATION-V1-V10-COREMESH.md` § 7. Nouvel usage : `status.service.js:172`, nom d'organisation en repli.
- **ARB-2, ARB-3, ARB-4 (OUVERTS)** — broker ; DB_01/DB_02, qui concerne aussi les tables `comm_*` ; appels initiés par un service.
- **ARB-5 (PROPOSÉ)** — un statut publié hors ligne prend l'heure **serveur** de synchronisation comme `createdAt`, donc il vit 24 h à partir de la réception. À confirmer par le propriétaire du domaine.
- **Non vérifié ici.**
  - L'affichage visuel réel des écrans : je n'ai fait ni capture ni lancement Expo, et je n'ai pas testé sur téléphone.
  - Un appel audio de bout en bout sur deux appareils réels.
  - Le dépôt réel des médias sur Supabase Storage : il est volontairement neutralisé dans les tests.
- **Schéma `comm_offline_test`.** Il reste présent sur le serveur, vidé des données de test. Sa suppression (`DROP SCHEMA comm_offline_test CASCADE`) est une décision à prendre.

### 8. Traçabilité

- **Décisions appliquées** : charte AGK-ARCH-GLOBAL-001, § 0 (points 6, 13 et 14), § 1.2, § 3.4, § 6.2–6.5, § 7.2, § 8.2–8.4, § 9, § 12, § 14.3.
- **Documents mis à jour (nouvelle version)** :
  - `INTEGRATION-V1-V10-COREMESH.md` v1.1 ;
  - ce fichier v1.1 ;
  - `backend/contracts/events/*.schema.json` (7) ;
  - `backend/src/docs/openapi.json` (52 chemins) ;
  - migration `backend/prisma/migrations/20261209000000_comm_status_profile/`.
- **Commit** : aucun (exigence « zéro commit »).

---

## Annexe — Version 1.0 (conservée telle quelle) : Audit de livraison finale — Push, Messagerie & SMS, Appels audio, Offline

Référence : AGK-COMM-REL-001 · 2026-12-09
Complète `AUDIT-COMM-OFFLINE.md` (passe précédente) sans le modifier.
Contrats d'intégration : `INTEGRATION-V1-V10-COREMESH.md`.

**Verdict.** Toutes les suites et tous les contrôles exécutés passent (§ 4), y compris **8 scénarios sur PostgreSQL réel** dans un schéma isolé. L'application n'est ni déployée, ni approuvée pour la production. Il reste un écart d'architecture à arbitrer (ARB-1, annuaire V1) et un incident à connaître (§ 6).

**Zéro commit.** `git rev-list --all --count` vaut `0` et `git remote -v` ne renvoie rien : le dépôt reste 100 % local.

---

#### A.1. Diagnostic et cause racine (RCA)

| # | Constat | Cause racine |
|---|---|---|
| R1 | `_retrait-v1/` (91 fichiers), 4 fichiers Web et 3 Mobile orphelins, ~350 types V1 morts, clés de cache `farms/plots/admin…`, écouteurs temps réel `order:*` et `alert:new` jamais émis par le serveur | Héritage V1 retiré du routage mais pas du code |
| R2 | `openapi.json` décrivait 144 chemins V1 (fermes, admin, rapports…), dont `POST /messaging/messages/:id/report`, non monté | Contrat hérité, jamais réaligné |
| R3 | L'identité était lue par SQL direct (`profiles`, `memberships`) dans `middleware/auth.js` et `realtime/index.js` | Aucun port d'identité : couplage à la base V1 (contraire à la charte § 1.2 et § 6.5) |
| R4 | Aucun événement publié par la communication | Pas de port d'événements ni de catalogue |
| R5 | Aucune API service-à-service pour V1→V10 | Mécanisme `INTEGRATION_SERVICE_TOKENS` archivé avec V1 |
| R6 | UI Préférences : types V1 (`order.status`, `soil.diagnosis`…), sans heures silencieuses, sans consentement SMS, sans appareils Push. Web : sans filtre lu/non lu ni bandeau hors ligne | Écran hérité de V1 |
| R7 | Les indicateurs hors ligne Mobile (`BandeauSynchro`, `EnAttenteDEnvoi`) suivaient une file générique **jamais alimentée** (fermes, parcelles), et pas la file SQLite des messages | Branchement hérité |
| R8 | `smoke-http` utilisait la base et l'accès ouvert du `.env` local | Aucune isolation dans le script (voir § 6) |
| R9 | `config/databaseUrl.js` réécrivait toute URL de session en mode transaction, y compris pour un schéma isolé | Règle de production appliquée sans exception : le `search_path` du schéma de test n'était plus garanti |
| R10 | Le test `devOpenAccess` dépendait de `DEV_OPEN_ACCESS_SCOPE` du `.env` local | Portée implicite |

#### A.2. Analyse d'impact et risques

- **Blocs.** Le service relève de CORE-MESH (CORE-INT-01 ; Offline côté serveur). Aucun bloc métier n'est modifié. Rien de supprimé n'est restauré : pas de fermes, parcelles, coopératives, admin, blog ni écran de connexion.
- **Identité.** V1 reste propriétaire. Le port n'ajoute **aucune** authentification parallèle : il relaie le jeton à V1 ou à la passerelle.
- **Données.** Aucune migration ajoutée et aucun schéma `public` modifié. La base de test est le schéma **`comm_offline_test`**, sur le même serveur, créé par `prisma db push`. La fonction `agk_trace_code` y est recréée **sous un nom qualifié** dans ce schéma uniquement.
- **Compatibilité.** Changements additifs :
  - nouvelles routes `/integration` ;
  - champs `quietHours` et `alertPurpose` dans `GET /sms/settings` ;
  - nouvelles variables d'environnement, avec valeurs par défaut sûres.

  `DEV_OPEN_ACCESS` et le contrat `/me` sont inchangés.
- **Sécurité.**
  - `local_dev` et `DEV_OPEN_ACCESS` sont refusés en production : le démarrage échoue.
  - Les jetons de service sont cloisonnés aux routes `/integration`, avec des portées listées et un refus par défaut.
  - Les payloads d'événements ne contiennent aucune donnée personnelle.
  - Appels : **audio uniquement**. Le jeton LiveKit ne porte que `canPublishSources: ["microphone"]` ; aucune caméra ni partage d'écran, ce que prouve la base réelle (§ 4).
- **Risque résiduel.** ARB-1 : en `v1_http` ou `core_mesh`, l'annuaire (destinataires, langues, téléphones) n'a pas encore de contrat V1. Détail : `INTEGRATION-V1-V10-COREMESH.md` § 6.

#### A.3. Implémentation

**Propreté.**
- Suppression définitive de `_retrait-v1/` et des fichiers orphelins. La détection se fait par parcours du graphe d'imports depuis les points d'entrée (`main.tsx`, `src/app/**`, `index.js`, `server.js`, scripts, tests).
- `types.ts` : 180 types morts retirés côté Web (2 682 → 548 lignes) et 173 côté Mobile (503 lignes restantes).
- `queryKeys` est réduit à `messaging`, `notifications` et `sms`.
- Les écouteurs `order:*` et `alert:new` sont retirés.
- `lib/phone.ts` a été recréé dans les deux clients : sa règle E.164 est vérifiée par `phoneE164Alignment.test.mjs` et utilisée par l'écran de consentement SMS.

**Architecture (backend).**
- **`src/ports/identityPort.js`** : adaptateurs `local_dev`, `v1_http` et `core_mesh`.
  - `middleware/auth.js` et `realtime/index.js` n'importent plus ni Prisma ni Supabase pour l'identité.
  - L'accès ouvert de dev n'est possible qu'avec l'adaptateur local.
- **`src/ports/eventPublisherPort.js`** :
  - catalogue de 5 événements `communication.*.v1` ;
  - adaptateurs `outbox`, `http`, `log` et `none` ;
  - publication **dans la transaction**, via l'Outbox `domain_events` : envoi de message, création d'appel et fin d'appel.
  - Les schémas sont produits par `scripts/generate-event-schemas.mjs` dans `contracts/events/`.
- **`src/modules/integration/integration.routes.js`** et `middleware/serviceAuth.js` (mécanisme V1 réutilisé) :
  - `POST /integration/conversations`, `/notifications` et `/sms` ;
  - `INTEGRATION_SERVICE_SCOPES` ;
  - `Idempotency-Key` rangée par service.
- **`GET /sms/settings`** : ajout de `quietHours` et `alertPurpose`.
- **`config/env.js`** : nouvelles variables et contrôles de démarrage (identité, relais).
- **`config/databaseUrl.js`** : un schéma isolé reste en mode session (R9).
- **`scripts/sync-openapi.mjs`** : contrat aligné sur les routes montées (45 chemins ; mode `--check`).
- **`scripts/smoke-http.mjs`** : base injoignable et accès ouvert coupé, **avant** l'import de l'application.

**UI/UX (parité Web ↔ Mobile).**
- **Préférences**, Web et Mobile, sur le même modèle :
  - appareils Push enregistrés (liste et retrait) ;
  - consentement SMS **opt-in** : activation seulement avec un numéro E.164 valide, retrait toujours possible, avis de désinscription du serveur ;
  - heures silencieuses du serveur, dans le fuseau du destinataire ;
  - types `message.new`, `call.incoming`, `call.missed` × canaux `IN_APP`, `PUSH`, `SMS` (SMS désactivé par défaut).
- **Notifications Web** :
  - filtres Toutes / Non lues ;
  - « Tout marquer comme lu » ;
  - lien vers les Préférences ;
  - mise à jour en temps réel sur `notification:new`.

  Les anciennes routes `sms-consent` redirigent vers les Préférences.
- **Hors ligne Mobile** :
  - `BandeauSynchro` et `EnAttenteDEnvoi` lisent la **file SQLite des messages** (en attente, envoi de média, échec, avec « Renvoyer ») ;
  - `EnAttenteDEnvoi` s'affiche en tête de la liste des messages.
- **Hors ligne Web** : `BandeauHorsLigne`. Le Web n'ayant pas de file d'envoi locale, le bandeau le dit, puis relit les données au retour du réseau.
- **Appels** : déjà en place des deux côtés et vérifiés — sonnerie, accepter/refuser, minuterie, micro coupé, historique. Aucune vidéo.

**Livraison.**
- `package.json` à la racine et `scripts/dev.mjs` : lancement en une commande (§ 5).
- Mobile : ajout du script `npm test`.

#### A.4. Preuves (commandes réellement exécutées le 2026-12-09)

| Commande | Résultat |
|---|---|
| `backend: npm test` | **173 / 173** |
| `backend: npm run test:e2e` | **15 / 15**, dont 4 nouveaux tests du contrat `/integration` : 401 sans jeton, 403 hors portée, 422 sans clé, rejeu sans doublon, conversation `V2.ORDER` |
| `backend: npm run test:db` (PostgreSQL réel, `comm_offline_test`) | **8 / 8** (détail ci-dessous) |
| `backend: npm run check` | 111 / 111 fichiers valides |
| `backend: npm run check:contracts` | OpenAPI aligné (45 chemins) ; schémas d'événements à jour |
| `backend: node scripts/check-env.mjs` | 0 écart (82 clés) |
| `backend: node scripts/smoke-http.mjs` | 53 opérations, aucune route fantôme (200×1, 401×51, 403×1) |
| `apps/web: npx tsc --noEmit` | 0 erreur |
| `apps/web: npx vite build` | construit (avertissement de taille sur le module LiveKit, déjà connu) |
| `apps/web: npx vitest run` | **60 / 60** |
| `apps/Mobile: npx tsc --noEmit` | 0 erreur |
| `apps/Mobile: npm test` | **94 / 94** |
| `node scripts/dev.mjs --sans-mobile` | backend `/health` 200 ; Vite démarré (port 5174) ; arrêt propre des deux. La réponse HTTP de Vite n'a pas été confirmée dans la fenêtre de test. Expo non lancé dans cet essai |

**Scénarios sur base réelle** (`tests/db/communication.db.test.mjs`). Avant toute écriture, la suite vérifie que `current_schema()` vaut `comm_offline_test` et que `search_path` ne contient pas `public` ; sinon, elle s'arrête. Elle nettoie ses données à la fin.

1. `/health` répond 200 ; `/me` répond 200 en accès ouvert local, avec un profil réel en base.
2. Message avec `localTempId`, puis rejeu : **une seule ligne**, et l'identifiant serveur vaut l'identifiant local. L'événement `communication.message.sent.v1` est en Outbox, sans contenu du message.
3. `POST /messaging/sync` : delta pour l'autre participant, puis curseur vide.
4. Appel complet : `POST /calls` (sonnerie), `accept`, jeton **micro uniquement** (ni caméra, ni partage d'écran), `end` (`ENDED`). Événements `call.started` et `call.ended` en Outbox.
5. Appel refusé : `DECLINED`. Sonnerie expirée : `MISSED`.
6. `/me/push-devices` : enregistrement, liste (suffixe du jeton seulement), invisible pour un autre compte, retrait.
7. Consentement SMS opt-in : aucun par défaut ; donner, puis retirer (statut `WITHDRAWN` tracé). `quietHours` exposées, sans secret. Préférence SMS par type.
8. Blocage : les messages postés par B après son blocage ne sont pas livrés à A ; puis déblocage.

#### A.5. Lancement local en une commande

Une fois, depuis la racine :

```bash
npm run install:all
```

Créer `backend/.env`, `apps/web/.env` et `apps/Mobile/.env` à partir des `.env.example`.

| Commande | Effet |
|---|---|
| `npm run dev` | Backend + Web + Mobile (Expo `--lan`) |
| `npm run dev -- --sans-mobile` | Backend + Web |
| `npm run test:all` | Suites Backend (unitaires, e2e), Web et Mobile |
| `npm run check:all` | Syntaxe, contrats, typecheck Web et Mobile |

Base de test réelle (schéma isolé), facultatif :

```bash
npm --prefix backend run test:db:prepare
npm --prefix backend run test:db
```

**Téléphone physique en Wi-Fi.**
- `backend/.env` : `DEV_OPEN_ACCESS=true`, `DEV_OPEN_ACCESS_SCOPE=lan`, `DEV_USER_ID=<UUID d'un profil existant, ACTIF et vérifié>`.
- `apps/Mobile/.env` : `EXPO_PUBLIC_API_BASE_URL=http://<IP du poste>:4000/api/v1`.

#### A.6. Incident à connaître : écritures involontaires sur la base configurée

Avant le correctif R8, `scripts/smoke-http.mjs` démarrait l'application avec le `backend/.env` local : base Supabase configurée, `DEV_OPEN_ACCESS=true`, `DEV_USER_ID`. Il envoyait `{}` à chaque POST du contrat, et il a été exécuté **deux fois aujourd'hui** dans ces conditions. D'après le code, les effets possibles sur le profil `DEV_USER_ID` sont les suivants :

- `POST /notifications/read-all` : ses notifications in-app non lues ont pu être **marquées comme lues** (deux passages) ;
- `POST /notifications/send-test` : une **notification push de test** a pu être envoyée à ses appareils, si le push est actif (deux passages) ;
- `POST /sms/consent` : un **consentement SMS `ALERT` accordé** pour son organisation par défaut (second passage, 201 observé).

Je n'ai pas pu le vérifier : la lecture de contrôle sur cette base a été refusée par le mode automatique, et je ne l'ai pas contournée.

**Ce que je recommande :**
- retirer le consentement depuis **Préférences → Recevoir des SMS** (statut `WITHDRAWN`, historique conservé) ;
- ou décider vous-même d'une correction directe en base.

Le script ne peut désormais plus écrire nulle part : base injoignable et accès ouvert coupé, posés avant l'import de l'application.

#### A.7. Limites restantes

- **ARB-1 à ARB-4** ouverts (`INTEGRATION-V1-V10-COREMESH.md` § 6). En particulier, l'annuaire V1 est encore lu par SQL dans 11 fichiers (liste exacte : `INTEGRATION-V1-V10-COREMESH.md` § 6).
- **Vocabulaire V1 résiduel.** Environ 700 mentions de vocabulaire V1, essentiellement dans les dictionnaires i18n (`i18n/*.ts`) et dans quelques commentaires et cartes de messagerie. Elles n'ont pas été élaguées : une clé i18n retirée à tort n'est pas détectée par `tsc`. Il faut un outillage dédié, à décider.
- **Mode `http` de l'EventPublisherPort.** Pas de relecture d'Outbox ; le mode `outbox` est recommandé.
- **Non vérifiés ici.** Avertissements Expo (Sentry, `package.json` d'expo-router) ; lancement Expo et appel audio de bout en bout sur deux appareils réels ; `check-migrations.mjs` (exige `pg` et `embedded-postgres`, non installés).
- **Schéma `comm_offline_test`.** Il reste présent sur le serveur, vide de données de test après chaque passage, et sert aux prochaines exécutions. Le supprimer est une décision à prendre (`DROP SCHEMA comm_offline_test CASCADE`).

#### A.8. Traçabilité

- **Décisions appliquées** : charte AGK-ARCH-GLOBAL-001, § 1.2, § 2.1, § 6.2–6.5, § 7.2, § 8.2–8.4, § 9.2–9.3, § 12, § 14.3.
- **Documents produits** : `INTEGRATION-V1-V10-COREMESH.md`, ce fichier, `backend/contracts/events/*.schema.json`, `backend/src/docs/openapi.json` (réaligné), `backend/.env.example` (complété).
- **Commit** : aucun (exigence « zéro commit »).
