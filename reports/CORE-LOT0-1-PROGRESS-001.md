# CORE-LOT0-1-PROGRESS-001 — Rapport d'exécution des Lots 0 et 1

**Mission :** Lot 0 (socle partagé `@agrikonnect/core-common`) et Lot 1 (`CORE-OBS-01`).
**Date d'exécution :** 8 décembre 2026 (UTC).
**Statut :** **EXÉCUTÉ — TESTS VERTS — PRÊT POUR REVUE**. La mise en production reste **BLOQUÉE**.

---

## 1. Objet et périmètre

Ce rapport consigne l'exécution réelle — build, lint, tests unitaires et tests d'intégration sur
services vivants — des Lots 0 et 1 du Core Mesh, après le franchissement officiel de `GATE-F`
et la réception du verdict Étape D **CONFORME**.

Il ne remplace ni le verdict Étape D, ni une validation de production. Il atteste uniquement
que le socle partagé et le service `CORE-OBS-01` fonctionnent pour les exigences testées, sur
l'infrastructure de test locale décrite au § 3.

---

## 2. Résultat de synthèse

| Contrôle | Commande | Résultat | Durée |
|---|---|---|---|
| Compilation TypeScript | `npm run build` | **PASS** | 7,0 s |
| Analyse statique (sources) | `npm run lint` | **PASS** | 5,5 s |
| Analyse statique (tests) | `npm run lint:tests` | **PASS** | 5,3 s |
| Tests unitaires Lot 0 | `npm run test:unit` | **12 / 12 PASS** | 1,5 s |
| Tests unitaires Lot 1 | `npm run test:unit` | **7 / 7 PASS** | 1,9 s |
| Tests d'intégration `CORE-OBS-01` | `npm run test:integration` | **9 / 9 PASS** | 7,8 s |
| **Total automatisé** | | **28 / 28 PASS** | |

Journal brut : `evidence/tests/{build,lint,lint-tests,unit,integration}.log`.
Inventaire figé (58 fichiers) : `evidence/lots/MANIFEST-LOT0-1.sha256`,
SHA-256 du manifeste `cf93f9e60608dfabb858c567adac0cb13652ac0e4a2831e5b266e7acaa06ce1b`,
contrôle rejouable par `bash evidence/lots/VERIFY.sh` (**56/56 OK, aucun écart**).
L'empreinte de ce rapport est publiée hors du document, dans
`reports/CORE-LOT0-1-PROGRESS-001.md.sha256` (une valeur auto-référencée serait instable).

---

## 3. Environnement d'exécution

| Élément | Valeur |
|---|---|
| PostgreSQL | `127.0.0.1:55433`, base `AGRIKONNECT_DB_01`, schéma `core_audit_event` |
| Vault (dev) | `127.0.0.1:18200`, mount `transit/`, clé `obs01-audit-integrity` |
| Redis | `127.0.0.1:56380`, streams dédiés par exécution |
| Keycloak | `127.0.0.1:18080`, realm `agrikonnect-test`, clients M2M à scopes distincts |
| Configuration externe | `/tmp/agrikonnect-core-mesh-test/runtime-settings.json`, répliqué par exécution |
| Secrets | hors workspace, jamais copiés dans `evidence/` |

Les tests d'intégration utilisent **les services réels** : aucun mock de PostgreSQL, de Vault,
de Redis ou de Keycloak. Les jetons sont émis par Keycloak en `client_credentials`.

---

## 4. Couverture des exigences

### 4.1 Lot 0 — socle partagé (12 tests)

| Domaine | Ce qui est prouvé |
|---|---|
| Identifiants | 2 000 UUIDv7 consécutifs conformes RFC 9562 (version 7, variante RFC, ordre lexicographique croissant) ; rejet des UUID v4 et des majuscules. |
| Temps | Normalisation RFC 3339 → UTC microseconde ; troncature (jamais arrondi) au-delà de 6 décimales ; rejet des dates impossibles (`2026-02-30`) et des instants sans fuseau ; seconde intercalaire `:60` reportée. |
| Canonicalisation | JCS RFC 8785 (tri des clés, refus de `NaN`) ; exigence NFC sur les chaînes. |
| Configuration externe | Les **81 paramètres** sont validés, gelés (`Object.isFrozen`), et refusent tout ajout (`supplémentaires=1`) ou oubli (`manquants=1`) ; les **33 usages de clés** sont validés sans aucune matière secrète. |
| Corrélation | Propagation `correlation_id` / `causation_id`, conservation du `traceparent` W3C entrant, rejet des en-têtes invalides. |
| Pagination | Curseurs opaques bornés, limites issues de la configuration approuvée. |
| Masquage | Secrets, JWT, données métier et références personnelles masqués dans les journaux JSON ; aucune fuite de secret constatée. |
| Isolation SQL | Refus de tout accès hors schéma propriétaire (`public.`, schéma tiers). |

### 4.2 Lot 1 — `CORE-OBS-01`

**Tests unitaires (7)** — garde-fous HTTP (UUIDv7, `Idempotency-Key` 1–255), erreurs D08 typées
non rétentives, comparaison HMAC en temps constant, enveloppe canonique de chaînage (refus des
traces non chaînées), non-divulgation de `eventData` dans la réponse publique, couverture des
six chemins `/api/v1` du contrat OpenAPI local.

**Tests d'intégration (9)** — sur services réels :

1. **Chaîne probante** : création d'une trace, HMAC calculé par **Vault Transit réel**, relecture identique, vérification cryptographique indépendante `PASS`.
2. **Idempotence** : rejeu de la même `Idempotency-Key` → même `id`, `Idempotency-Replayed: true` ; même clé avec contenu différent → `409 IDEMPOTENCY_CONFLICT` ; aucun doublon silencieux.
3. **RBAC/D08** : jeton absent → `401 UNAUTHENTICATED` ; scope insuffisant → `403 FORBIDDEN` ; `Idempotency-Key` absente → `400 VALIDATION_FAILED` ; champ inconnu → `400` avec `details` ; `sourceServiceCode` hors périmètre → `422 UNPROCESSABLE_ENTITY`.
4. **Contextes et pagination** : rattachement de contexte, curseur opaque sans doublon ni perte sur deux pages, curseur falsifié → `400`.
5. **Contrôles d'intégrité** : `RECORD` → `PASS` (HMAC recalculé et comparé) ; `BATCH` → manifeste scellé, `chain_status PASS`, export d'ancrage `ANCHORED` + `PENDING_ANCHOR` ; scope `ingest` refusé sur le contrôle d'intégrité (`403`).
6. **Append-only** : `UPDATE` et `DELETE` refusés sur `audit_record` comme sur `audit_integrity_check` (double défense : privilège runtime absent, puis trigger `append-only`) ; la trace reste vérifiable après tentative.
7. **Scellement de lot et vérification autonome** : lot non vide, paquet de preuve à plat (`SHA256SUMS`, manifeste JCS, index, enveloppe, `anchor.hmac`, rapport), vérification `verifyAnchorPackage()` `PASS` (SHA-256, JCS, HMAC Transit, racine de lot, chaque trace référencée), copies hors ligne rejouables à l'identique, **altération d'un octet du manifeste détectée** (`SHA256_batch-manifest.json`).
8. **Horodatage** : `recordedAt` à moins de 5 s de l'horloge murale, format UTC microseconde.
9. **Santé, métriques, confidentialité** : `/health/live` et `/health/ready` `UP` avec `postgresql`, `vault`, `redis` ; `/metrics` expose `core_http_requests_total` et `core_http_request_duration_seconds` sans secret ; aucune donnée sensible dans les réponses ni les preuves ; isolation SQL active.

---

## 5. Défauts trouvés et corrigés pendant l'exécution

Quatre défauts réels ont été révélés par les tests et corrigés ; aucun n'est documentaire.

| # | Défaut | Preuve du défaut | Correction | Fichier |
|---|---|---|---|---|
| D-01 | **Horloge décalée de l'uptime machine** (~7 960 s). `performance.timeOrigin` était traitée comme une origine Unix puis additionnée à `hrtime` : toute fenêtre temporelle de lot devenait fausse. | `nowUtcMicros()` = `23:58:08Z` alors que `Date.now()` = `21:45:29Z`. | Ancrage de l'origine monotone sur `Date.now()` au chargement, avance par `hrtime` uniquement. Précision microseconde et monotonie conservées. | `packages/core-common/src/time/instant.ts` |
| D-02 | **Précision sub-microseconde rejetée.** Un instant RFC 3339 à 7–9 décimales levait une exception au lieu d'être tronqué. | Test unitaire `instant RFC 3339` en échec sur `.1234567Z`. | Troncature à 6 décimales, jamais d'arrondi (monotonie et non-dépassement garantis). | `packages/core-common/src/time/instant.ts` |
| D-03 | **Paquet d'ancrage non vérifiable.** L'export écrivait les fichiers dans `batch-<id>/` mais `verifyAnchorPackage()` cherchait `SHA256SUMS` à la racine ; les copies hors ligne renommaient les fichiers (`<batch>-SHA256SUMS`), rendant `sha256sum -c` inopérant. | `ANCHOR_DIRECTORY_NOT_FOUND` ; `sha256sum -c` : 7 fichiers introuvables sur 7. | Paquet autonome écrit à plat dans `batch-<id>/` pour **chaque** destination (principale, hors ligne A, hors ligne B), mêmes noms de fichiers, relecture et contrôle d'empreintes après écriture ; `verifyAnchorPackage()` accepte le répertoire de lot ou la racine des preuves. | `services/core-obs-01/src/integrity/integrity.service.ts` |
| D-04 | **Manifeste de lot inexploitable et vérification O(n) requêtes.** `previousHmac` était `null` et `lastHmac` réduit à l'état courant ; chaque trace vérifiée déclenchait une requête SQL pool séparée et une connexion Vault neuve. | Manifeste `recordCountTotal = 0` sur fenêtre glissante ; vérification de 75 traces > 180 s. | Manifeste décrivant l'état de chaîne complet par partition (`previousHmac` réel, séquences bornées) ; lecture SQL groupée `id = ANY($1)` ; pool HTTP persistant vers Vault (`undici`, 16 connexions). | `integrity.service.ts`, `audit.repository.ts`, `packages/core-common/src/config/vault.client.ts` |

Après correction, la vérification de 91 traces scellées prend **1,45 s** (contre plus de 180 s).

---

## 6. Traçabilité des preuves matérielles

- Base de test après exécution : **93 traces** réparties sur 4 partitions (`CORE-MDM-01` 38,
  `CORE-OBS-01` 33, `CORE-INT-01` 11, `CORE-PAY-01` 11), séquences contiguës à partir de 1,
  `recorded_at >= occurred_at` vérifié pour toutes les lignes.
- Dernier lot scellé : **91 traces**, manifeste `PASS`, ancrage `ANCHORED`, deux copies hors ligne.
- Les trois paquets (principal, `offline-A`, `offline-B`) sont **identiques octet pour octet**
  (`diff -r` sans écart, `SHA256SUMS` de même empreinte `28b349b330d5ecb5…`).
- Chaque paquet contient 7 fichiers + `SHA256SUMS`, tous contrôlés par `sha256sum -c` : **7/7 OK**.
- Contrôles d'intégrité cumulés en base : **22 lots `PASS`**, 22 exports `ANCHORED`, 19 contrôles
  `RECORD` `PASS`, **0 mutation `TAMPERED`** acceptée. Relevé machine : `evidence/lots/db-state.txt`.

---

## 7. Limites explicites

1. **Pas de validation de production.** L'environnement reste mono-hôte, Vault en mode `dev`,
   Keycloak en `start-dev`, PostgreSQL local. Aucun SLO/RPO/RTO définitif n'est prouvé ici.
2. **Copies hors ligne locales.** `offlineCopies[].offline = true` mais `offsite = false` : les
   copies sont sur le même hôte. Une copie physique hors site n'est **pas** démontrée.
3. **Performances de laboratoire.** Les débits mesurés (Vault ~709 HMAC/s, vérification de lot
   ~63 traces/s) valent pour cet hôte saturé, pas pour une cible dimensionnée.
4. **`RES-22`** reste `TESTED — 30/30 PASS` au titre de l'Étape D ; les présents tests
   d'intégration ne le remplacent pas, ils en vérifient l'implémentation applicative.
5. **Aucune exigence de production n'est levée** : la mise en production demeure bloquée
   jusqu'à revue de ce rapport et décision explicite.

---

## 8. Décision attendue

Le lot est **exécuté, testé et reproductible** dans l'environnement de test. La suite attend :

1. la **revue** de ce rapport et des journaux `evidence/` ;
2. la vérification du manifeste `evidence/lots/MANIFEST-LOT0-1.sha256` ;
3. la décision d'ouverture ou non de la **Vague 2**.

Aucune action de production n'est engagée par ce rapport.
