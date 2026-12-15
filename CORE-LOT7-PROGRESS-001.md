# CORE-LOT7-PROGRESS-001 — Rapport d'avancement Lot 7

**Mission** : AGRIKONNECT-CORE-EXEC-PROMPT-005 v1.0 (11 décembre 2026)
**Lot** : 7 — `CORE-PAY-02` Payment Webhook Service
**Base** : AGRIKONNECT_DB_01 · schéma `core_payment_webhook`
**Statut de production** : **BLOQUÉE** (réserves R2–R6 du verdict Lot 6 maintenues ; R1 levé)
**Statut du lot** : **COMPLET** — tous les critères d'acceptation vérifiés par exécution réelle.

---

## 1. Examiné

### 1.1 Contrats et référentiels (lus, jamais modifiés)

| Élément | Emplacement | Constat |
|---|---|---|
| OpenAPI `core-pay-02` v1.0 | `contracts/CORE-API-CONTRACTS-001/openapi/core-pay-02.openapi.yaml` | 9 opérations, statut `PROPOSED` — livré sur contrat **intact** |
| Catalogue Phase 4 | `contracts/CORE-EVENT-CONTRACTS-001/event-catalog.json` | 58 événements, dont **10** pour PAY-02 |
| Schémas d'enveloppe et de charge | `.../schemas/envelope.schema.json`, `payloads.schema.json` | Contraintes XOR, classification, traceparent |
| Exemples | `.../examples/payment.webhook.*.json` | Base des tests unitaires de payload |
| Migrations Étape D | `core-mesh-etape-d/migrations/pay-02/V001–V004` | 7 tables, 2 triggers, contraintes CHECK — **zéro ALTER** |
| Catalogue de paramètres | `infra/config/81-parameters.json`, `33-key-usages.json` | 81 paramètres via Vault KV v2 |
| Socle `@agrikonnect/core-common` | `packages/core-common/` | Config, Database, Outbox, D08, time, security, observability, redis, audit |
| Modèle structurel | `services/core-pay-01/` | Structure de référence (secret-resolver, audit-trail, tsconfig, jest) |

### 1.2 Points de vigilance identifiés AVANT implémentation

1. **`payment_webhook_receipt` est immuable** (trigger `trg_payment_webhook_receipt_immutable`, SQLSTATE 55000) → le reçu est *insert-only* ; **le statut final est figé à l'INSERT**. Tout état mutable vit dans `payment_webhook_processing`.
2. **`technical_outbox_event`** impose `payload` XOR `payload_reference`, `idempotency_key` unique, regex stricte sur `traceparent`.
3. **Quarantaine** exige `quarantine_reason` **et** `quarantined_at` simultanément (contrainte CHECK).
4. **`DatabaseService.assertOwnSchema`** : le service ne sort jamais de `core_payment_webhook`.
5. **Signature Transit non vérifiable localement** → `KEY_UNAVAILABLE`, comportement *fail-closed*.
6. Le contrat étant `PROPOSED`, **aucune migration n'est appliquée hors du banc de test**.

---

## 2. Réalisé

### 2.1 Décisions structurantes (toutes tracées dans le code)

| # | Décision | Justification |
|---|---|---|
| D1 | **Vérification de signature AVANT tout insert** | Un corps non authentifié ne doit jamais créer de ligne. Aucune trace, aucun événement Outbox si la vérification échoue avant la transaction. |
| D2 | **Statut final figé à l'INSERT du reçu** | Le reçu est immuable par trigger ; l'état mutable est porté par `payment_webhook_processing`. |
| D3 | **Déduplication `notificationId` d'abord, `payload_hash` sinon** | Les fournisseurs n'envoient pas tous d'identifiant ; l'empreinte couvre ce cas. |
| D4 | **Signature invalide ⇒ `QUARANTINED` + événement catalogue** | Rejet contrôlé et traçable, jamais de perte silencieuse. |
| D5 | **Oubox dans la MÊME transaction que le reçu** | Atomicité : aucun reçu sans ses événements, aucun événement sans reçu. |
| D6 | **Reprocessing = nouvelle tentative sans toucher au reçu** | Preuve préservée ; `processing_attempt = MAX + 1` sous transaction. |
| D7 | **Le corps fournisseur n'est JAMAIS stocké** | Seule une référence protégée `vault://payments/webhooks/<provider>/<env>/<sha256>` est persistée. |
| D8 | **`duplicate` est un fait DU REÇU, pas de l'appel** | Sa clé Outbox est stable par reçu ; la collision concurrente est absorbée (voir §5.1). |

### 2.2 Code livré — `services/core-pay-02/src/` (16 fichiers, 3 187 lignes)

```
app.module.ts                     câblage Nest (config, DB, sécurité, audit, métriques)
main.ts                           bootstrap + express.json({ verify }) — corps brut préservé
config/secret-resolver.ts         résolution Vault KV v2 des secret_ref fournisseur
domain/signature.ts               HMAC par fournisseur, message canonique, fenêtre anti-rejeu
domain/provider-catalog.ts        catalogue fournisseur fail-closed (aucun fournisseur par défaut)
domain/status-catalog.ts          transitions d'état autorisées
domain/event-payloads.ts          charges conformes aux exemples + clés d'idempotence Outbox
domain/redaction.ts               expurgation des secrets avant journalisation/audit
domain/webhook-receipt.service.ts orchestrateur (réception, quarantaine, rejeu, reprocessing)
persistence/webhook.repository.ts insert-only + assertReceiptImmutable
http/webhook.controller.ts        9 opérations OpenAPI
http/webhook.dtos.ts              validation stricte des entrées
http/webhook.presenter.ts         projection API sans champ interne
audit/webhook-audit-trail.ts      acte d'audit signé HMAC (Vault Transit) → CORE-OBS-01
health/health.controller.ts       /health/live, /health/ready (dépendances réelles)
telemetry/webhook.metrics.ts      compteurs Prometheus, séries initialisées à zéro
```

### 2.3 Sécurité de réception

- **Message canonique** : `<timestamp>.<corps brut>`, HMAC-SHA256, comparaison en temps constant (`timingSafeEqual`).
- **Formats d'en-tête** : `sha256=<hex>` ou `<hex>` ; horodatage epoch 10/13 chiffres ou RFC 3339.
- **Anti-rejeu** : fenêtre `core.webhook.timestamp_window` (PT5M) + tolérance d'horloge ; dépassement ⇒ `REPLAY_WINDOW_EXCEEDED` et quarantaine.
- **Algorithmes étrangers** : `ALGORITHM_MISMATCH` — jamais d'acceptation silencieuse.
- **Secret indisponible** : `KEY_UNAVAILABLE`, fail-closed.
- **Rotation** : chevauchement `core.webhook.rotation_overlap` (PT24H) géré par le résolveur.
- **Zéro secret en workspace** : tous les `secret_ref` sont résolus dynamiquement depuis Vault KV v2.

### 2.4 Idempotence stricte

- Rejeu **séquentiel** : HTTP 200 + en-tête `Idempotency-Replayed: true`, aucun second traitement.
- Rejeu **concurrent** : la base arbitre (`23505` converti en rejeu) ; **exactement un** reçu créé.
- Déduplication sans identifiant fournisseur : par `payload_hash`.
- Unicité partielle `(provider_code, provider_environment, external_notification_id)`.

### 2.5 Outbox atomique et événements réels Phase 4

10 événements, tous au catalogue, tous publiés dans `technical_outbox_event` :

| Événement | Clé d'idempotence | Classification |
|---|---|---|
| `payment.webhook.received.v1` | `<receiptId>:RECEIVED` | SECRET |
| `payment.webhook.verified.v1` | `<receiptId>:VERIFIED` | SECRET |
| `payment.webhook.invalid_signature.v1` | `<receiptId>:INVALID_SIGNATURE` | SECRET |
| `payment.webhook.duplicate.v1` | `<receiptId>:DUPLICATE` | SECRET |
| `payment.webhook.rejected.v1` | `<receiptId>:REJECTED` | SECRET |
| `payment.webhook.processing_started.v1` | `<processingId>:PROCESSING` | CONFIDENTIEL |
| `payment.webhook.processing_succeeded.v1` | `<processingId>:SUCCEEDED` | CONFIDENTIEL |
| `payment.webhook.processing_retry_scheduled.v1` | `<processingId>:RETRY_SCHEDULED` | CONFIDENTIEL |
| `payment.webhook.processing_failed.v1` | `<processingId>:FAILED` | CONFIDENTIEL |
| `payment.webhook.reconciled.v1` | `<eventReferenceId>` | CONFIDENTIEL |

Stream : `core-mesh.payment.webhook.v1` · `schemaVersion` : `1.0.0`.

### 2.6 Audit signé vers CORE-OBS-01

Acte d'audit transmis avec signature HMAC produite par **Vault Transit** (clé `pay02-audit-integrity`, non exportable), vérifiable par CORE-OBS-01. Repli local en preuve si OBS est indisponible — jamais de perte silencieuse.

### 2.7 Provisioning reproductible (banc de test)

| Script | Rôle |
|---|---|
| `infra/scripts/provision-test-postgres-pay-02.sh` | Rôles `core_pay_02_{owner,migrator,runtime,readonly}`, schéma, 4 migrations journalisées (checksums réels), privilèges sans DELETE |
| `infra/scripts/provision_pay_02_test_services.py` | Vault KV + policy + token, Keycloak (4 clients M2M), catalogue fournisseur, runtime, clé Transit, admission du client d'audit par OBS |

Les deux scripts sont **idempotents** et paramétrés par `TEST_ROOT` (aucun chemin en dur).

---

## 3. Testé

### 3.1 Chaîne de qualité — exécution réelle (workspace racine, 8 workspaces)

| Gate | Commande | Résultat | Journal |
|---|---|---|---|
| Build | `npm run build` | **PASS (0)** | `evidence/lot7/gate-build.log` |
| Lint | `npm run lint` | **PASS (0)** | `evidence/lot7/gate-lint.log` |
| Lint tests | `npm run lint:tests` | **PASS (0)** | `evidence/lot7/gate-lint-tests.log` |
| Tests unitaires | `npm run test:unit` | **489/489 PASS** | `evidence/lot7/gate-test-unit.log` |
| Tests d'intégration | `npm run test:integration` | **230/230 PASS, EXIT=0** | `evidence/lot7/gate-test-integration-all.log` |
| Scan de secrets | `python3 infra/scripts/scan-secrets.py` | **VIERGE** (110 fichiers) | — |

### 3.2 Détail des tests unitaires — CORE-PAY-02 (121)

| Suite | Cas | Objet |
|---|---|---|
| `signature.spec.ts` | 24 | Formats d'en-tête, fenêtre, skew, algorithmes, timing-safe, échec fermé |
| `provider-catalog.spec.ts` | 16 | Catalogue fail-closed, absence de fournisseur par défaut, validation |
| `redaction.spec.ts` | 20 | Expurgation (jetons, clés, références), absence de fuite |
| `contracts.spec.ts` | 34 | 9 opérations OpenAPI, 10 événements catalogue, CHECKs, triggers, grants |
| `event-payloads.spec.ts` | 13 | Charges conformes aux exemples, clés d'idempotence stables et bornées |
| `d08-errors.spec.ts` | 14 | Enveloppe D08, expurgation dans les erreurs |

**Total workspace : 489 unitaires** (368 des lots antérieurs + 121 CORE-PAY-02).

### 3.3 Détail des tests d'intégration — CORE-PAY-02 (33)

Infrastructure **réelle**, aucun mock : PostgreSQL 17.12, Vault 1.17.6, Redis, Keycloak 26.0.7, CORE-OBS-01. Service lancé en processus réel (`node dist/main.js`, port 13020).

| Bloc | Cas | Vérification |
|---|---|---|
| Santé | 2 | `/health/live`, `/health/ready` (PostgreSQL et Vault UP), `/metrics` sans étiquette sensible |
| Authn/Authz | 3 | 401 sans jeton, 401 audience étrangère, 403 scope insuffisant |
| Réception valide | 2 | 202 + reçu + traitement + 3 événements Outbox ; **corps jamais stocké** |
| Idempotence | 3 | Rejeu 200 + `Idempotency-Replayed` ; **course concurrente : 1×202 + 3×200** ; dédup par empreinte |
| Rejets | 4 | Signature forgée ⇒ quarantaine + preuve ; hors fenêtre ; sans en-tête ; fournisseur inconnu |
| Reprocessing | 3 | Nouvelle tentative, reçu inchangé ; 409 sur reçu invalide ; 400/422 sans motif |
| Atomicité | 3 | Aucune trace si échec pré-transaction ; reçu + Outbox même transaction ; pas de DELETE |
| Isolation | 2 | Trigger d'immutabilité (55000, message « immuable ») ; schéma unique, 0 FK inter-schéma |
| Audit | 2 | Acte signé Vault Transit vérifiable par OBS ; clé dédiée présente |
| API | 6 | 404 D08, pagination par curseur, tentatives, références, lecture, publication idempotente |
| Catalogue | 2 | Aucun événement hors catalogue ; classification SECRET/CONFIDENTIEL |
| OBS | 1 | CORE-OBS-01 joignable et enregistre les traces du service |

### 3.4 Non-régression confirmée

| Service | Tests d'intégration | Résultat |
|---|---|---|
| CORE-OBS-01 | 9 | PASS |
| CORE-MDM-01 | 18 | PASS |
| CORE-MDM-02 | 50 | PASS |
| CORE-EVT-01 | 40 | PASS |
| CORE-EVT-02 | 40 | PASS |
| CORE-PAY-01 | 40 | PASS |
| CORE-PAY-02 | 33 | **PASS** |
| **Total** | **230** | **EXIT=0** |

Les 197 tests des lots antérieurs demeurent verts : le Lot 7 n'a introduit aucune régression.

---

## 4. Adéquation dépôt client (leçon Lot 6)

| Contrôle | Méthode | Résultat |
|---|---|---|
| Chemins relatifs | Recherche `/home/user` dans `src/`, `test/`, scripts | **0 occurrence** |
| Chemins de test | `/tmp` uniquement via `TEST_ROOT` surchargeable | **Conforme** |
| Résolution du dépôt | `test/chemins.ts` remonte depuis `__dirname` jusqu'à `package.json` + `infra/` | **Portable Linux/macOS/Windows** |
| `contracts/` préservé | Comparaison d'horodatage post-build | **Aucune modification** |
| `core-mesh-etape-d/` préservé | Idem | **Aucune modification** |
| Dépendances infra | PostgreSQL, Vault, Redis, Keycloak, OBS vérifiés par **tests réels** | **Vérifiées** |
| Script d'installation | Bascule en place (staging + `mv` atomique) | **Contourne « Device or resource busy »** |

Les **6 correctifs de provisioning du §5 de `CORE-LOT6-R1-EVIDENCE-001`** sont intégrés aux nouveaux scripts du Lot 7, sans toucher aux fichiers scellés des Lots 0–6.

---

## 5. Incidents rencontrés et correctifs

### 5.1 Course de rejeu concurrent — **défaut réel trouvé par le test**

**Symptôme** : sur 4 requêtes simultanées, 1 à 2 recevaient `409 CONFLICT` au lieu du rejeu `200`.

**Cause racine** : `replayExisting` émet `payment.webhook.duplicate.v1` avec la clé Outbox stable `<receiptId>:DUPLICATE`. Deux rejeux concurrents du **même** reçu tentent d'insérer la **même** ligne Outbox ; le second échoue en `23505` sur `uq_technical_outbox_event_idempotency`, remonté en 409 générique.

**Correctif** : l'événement `duplicate` décrit un fait **du reçu**, pas de l'appel. L'insertion tolère *uniquement* la collision d'unicité de cette contrainte ; toute autre erreur remonte. La preuve du rejeu reste la réponse 200 + `Idempotency-Replayed`.

**Preuve** : 6 exécutions consécutives complètes → **33/33 PASS** à chaque fois. Un test unitaire de régression verrouille la stabilité et le bornage des clés.

### 5.2 Configuration runtime incomplète

Le bloc `audit` (AuditSettings) est **obligatoire** au socle ; il était absent du runtime de test. Ajouté au runtime **et** au script de provisioning (reproductible).

### 5.3 Admission du client d'audit par CORE-OBS-01

OBS refuse tout client absent de son `allowedClientIds` (aucune admission implicite). Deux corrections au provisioning pay-02 : ajout de `core-pay-02-audit-client` à la liste d'OBS, et attribution du scope `core_obs_01.ingest`. Sans cela, l'audit aurait été silencieusement refusé.

### 5.4 Métriques vides au démarrage

Le registre Prometheus ne rend que les séries déjà observées. Les compteurs sont désormais **initialisés à zéro** au démarrage : un tableau de bord ne voit plus une absence ambiguë.

### 5.5 Scan de secrets — faux positifs

Trois occurrences ont été traitées : le jeton **public documenté** du Vault de développement (`test-root-token-not-production`, ajouté aux valeurs factices), et deux faux JWT de test renommés en valeurs `FAKE-*`. Le scan couvre désormais `services/core-pay-02`, `infra/scripts` et `evidence/lot7`.

---

## 6. Restant

| Élément | État |
|---|---|
| Code CORE-PAY-02 | **COMPLET** |
| Tests unitaires (121) et d'intégration (33) | **COMPLETS ET VERTS** |
| Non-régression (197) | **VERTE** |
| Gates build / lint / lint:tests | **PASS** |
| Scan de secrets | **VIERGE** |
| `CORE-LOT7-PROGRESS-001.md` | **CE DOCUMENT** |
| `MANIFEST-LOT7.sha256` | À produire (étape archive) |
| Script d'installation | **`infra/scripts/INSTALL-LOT7.sh`** |
| Archive horodatée + `.sha256` | À produire (étape archive) |
| **Lot 8 (CORE-INT-01)** | **NON OUVERT** — arrêt complet après Lot 7 |

---

## 7. Décisions nécessaires (propriétaire)

| # | Sujet | Demande |
|---|---|---|
| DN-1 | Levée des réserves **R2–R6** du verdict Lot 6 | Le Lot 7 n'y touche pas ; production toujours bloquée. Confirmer le calendrier de levée. |
| DN-2 | Statut `PROPOSED` du contrat `core-pay-02` | Le service implémente le contrat tel quel. Toute évolution ultérieure exigera une nouvelle version de contrat, jamais un amendement silencieux. |
| DN-3 | Rotation des secrets fournisseur en production | Politique de `rotation_overlap` (PT24H) à valider avec les fournisseurs réels. |
| DN-4 | Ouverture du Lot 8 | **Aucune action** sans autorisation explicite. |

---

## 8. Risques

| # | Risque | Gravité | Maîtrise |
|---|---|---|---|
| X1 | Contrat `PROPOSED` : évolution possible avant gel | Moyenne | Implémentation strictement conforme ; tests de contrat qui cassent au premier écart |
| X2 | Secrets fournisseur : disponibilité Vault = disponibilité du service | Élevée | Fail-closed assumé (`KEY_UNAVAILABLE`) + alerte ; jamais de repli sur secret local |
| X3 | Corps fournisseur non conservé : diagnostic a posteriori limité | Moyenne | Empreinte + référence protégée + audit signé ; conservation volontairement refusée pour raison de conformité |
| X4 | Horloges désynchronisées (fenêtre anti-rejeu) | Moyenne | Tolérance de skew paramétrée, dépassement tracé en quarantaine |
| X5 | Charge des rejeux fournisseur (rafales) | Faible | Déduplication par la base, un seul traitement par notification |
| X6 | Réserves R2–R6 non levées | **Bloquant production** | Aucune mise en production du lot avant levée |

---

## 9. Fichiers créés / modifiés

### 9.1 CORE-PAY-02 — code (16 fichiers)

`src/app.module.ts`, `src/main.ts`, `src/config/secret-resolver.ts`, `src/domain/{signature,provider-catalog,status-catalog,event-payloads,redaction,webhook-receipt.service}.ts`, `src/persistence/webhook.repository.ts`, `src/http/{webhook.controller,webhook.dtos,webhook.presenter}.ts`, `src/audit/webhook-audit-trail.ts`, `src/health/health.controller.ts`, `src/telemetry/webhook.metrics.ts`

### 9.2 CORE-PAY-02 — tests et configuration (10 fichiers)

`test/chemins.ts`, `test/setup.ts`, `test/helpers/integration-env.ts`, `test/unit/{signature,provider-catalog,redaction,contracts,event-payloads,d08-errors}.spec.ts`, `test/integration/pay-02.integration.spec.ts`, plus `package.json`, `tsconfig.build.json`, `tsconfig.test.json`, `jest.config.js`

### 9.3 Infrastructure

- `infra/scripts/provision-test-postgres-pay-02.sh` (créé)
- `infra/scripts/provision_pay_02_test_services.py` (créé)
- `infra/scripts/INSTALL-LOT7.sh` (créé)
- `infra/scripts/scan-secrets.py` (périmètre étendu — additif)
- `package.json` racine (scripts `build`, `test`, `test:unit`, `test:integration`, `lint`, `lint:tests` étendus à pay-02)

### 9.4 Preuves

`evidence/lot7/gate-build.log`, `gate-lint.log`, `gate-lint-tests.log`, `gate-test-unit.log`, `gate-test-integration-all.log`

### 9.5 Intouchés (vérifié)

`contracts/**`, `core-mesh-etape-d/migrations/**`, `packages/core-common/**`, `services/core-{obs,mdm,evt,pay}-0{1,2}/**` des lots antérieurs.

---

## 10. Prochaines actions

1. Générer `MANIFEST-LOT7.sha256` sur le contenu livré.
2. Construire l'archive horodatée `agrikonnect-core-mesh-lot7-<horodatage>.zip` **sans** `node_modules`, `dist`, `runtime/secrets`.
3. Produire `agrikonnect-core-mesh-lot7-<horodatage>.zip.sha256` et vérifier l'archive après création.
4. Contrôler l'installation par `INSTALL-LOT7.sh` sur une copie vierge (bascule en place).
5. **S'ARRÊTER.** Aucune ouverture du Lot 8 sans autorisation explicite du propriétaire.

---

*Rapport établi le 11 décembre 2026. Toutes les valeurs de test citées proviennent d'exécutions réelles consignées dans `evidence/lot7/`.*
