| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-EVENT-TRANSPORT-001 |
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Périmètre | CORE-MESH, COMP-01..06 et interfaces uniquement |
| Autorisation déclarée | `GATE-C` déclarée franchie par `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 ; acte non disponible dans le workspace, contenu non vérifié |
| Porte de sortie | **`GATE-E` non prononcée** |
| Exécution | **Aucun DDL, aucune migration, aucun code de production, aucun déploiement** |

> **PROPOSITION NON APPROUVÉE.** La déclaration du propriétaire relative à `GATE-C` est conservée comme telle ; elle n'est pas présentée comme une vérification documentaire. Les validations ci-dessous portent sur les artefacts de contrats, pas sur une implémentation.

# Enveloppe, Outbox/relay et idempotence

## 1. Enveloppe standard

Champs obligatoires : `eventId`, `eventType`, `eventVersion`, `schemaVersion`, `occurredAt`, `emittedAt`, `producerService`, `correlationId`, `idempotencyKey`, `partitionKey`, `dataClassification`, et exactement un des deux modes `payload` / `payloadReference`.

Champs facultatifs : `producerInstance`, `causationId`, `traceparent`. Les instants sont RFC 3339/UTC. Les UUID d'occurrence (`eventId`) sont contraints en UUIDv7 ; les identifiants de corrélation/causalité restent des UUID sans version imposée.

## 2. Publication fiable

1. Le service écrit son état local et `technical_outbox_event` dans la **même transaction locale**.
2. `CORE-EVT-02` lit l'outbox, publie vers Redis Streams, puis marque le résultat.
3. Une panne entre publication et marquage peut créer un doublon : la garantie est **at-least-once**, jamais exactly-once de bout en bout.
4. Le consommateur valide le contrat, déduplique par `(consumerService, idempotencyKey)`, applique l'effet et enregistre le reçu dans la même transaction locale, puis acquitte.
5. Les checkpoints sont suivis par source/nom/partition. L'ordre est local à `partitionKey`, sans ordre global.

## 3. Redis Streams

- Flux : `core-mesh.<domain>.<entity>.v1`.
- Groupe proposé : `cg.<consumer-service>.<event-type>.v1`.
- DLQ proposée : `core-mesh.dlq.<domain>.v1`.
- Backoff exponentiel avec jitter et circuit breaker : principes retenus, paramètres non chiffrés (`RES-12`).
- Seuils de tentatives, baux, taille de lot, rétention des flux et DLQ : **TBD**.
- Le broker Redis Streams phase 1 est retenu ; cela ne vaut pas approbation de ses paramètres non arbitrés.

## 4. Addenda nécessaires avant implémentation

- `technical_outbox_event` : ajouter si retenus `schema_version`, `partition_key`, `data_classification`, `producer_instance` ; vérifier les colonnes de corrélation/causalité.
- `event_relay_job` : compléter `event_type`, `partition_key`, `data_classification`, `causation_id`, `producer_instance` si retenus.
- `technical_inbox_receipt` : proposition de magasin de déduplication consommateur, unicité `(consumer_service, idempotency_key)`, conservation et purge à arbitrer.
- Aucun de ces addenda n'est appliqué au modèle Phase 2 par ce livrable. Aucun DDL n'est exécuté.

## 5. Sécurité et exploitation

Les payloads sont minimisés. Les références de stockage ne sont pas des URL publiques. Les secrets, tokens, mots de passe, clés privées, payloads bruts fournisseur et données d'audit libres sont exclus. La classification pilote l'accès et la rétention, toutes deux à approuver.
