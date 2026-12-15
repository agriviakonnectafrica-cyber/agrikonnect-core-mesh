| Champ | Valeur |
|---|---|
| Référence | AGRIKONNECT-CORE-API-CONTRACTS-001 |
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Périmètre | CORE-MESH, COMP-01..06 et interfaces uniquement |
| Autorisation déclarée | `GATE-C` déclarée franchie par `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 ; acte non disponible dans le workspace, contenu non vérifié |
| Porte de sortie | **`GATE-E` non prononcée** |
| Exécution | **Aucun DDL, aucune migration, aucun code de production, aucun déploiement** |

> **PROPOSITION NON APPROUVÉE.** La déclaration du propriétaire relative à `GATE-C` est conservée comme telle ; elle n'est pas présentée comme une vérification documentaire. Les validations ci-dessous portent sur les artefacts de contrats, pas sur une implémentation.

# CORE-API-CONTRACTS-001 — Contrats REST/OpenAPI 3.1

## 1. Résultat

Les huit spécifications OpenAPI 3.1 sont **valides** et totalisent **73 chemins / 103 opérations**. Elles décrivent des contrats proposés, non des endpoints disponibles.

| Service | Fichier | Chemins | Opérations | Schémas | Statut |
|---|---|---:|---:|---:|---|
| CORE-EVT-01 | `CORE-API-CONTRACTS-001/openapi/core-evt-01.openapi.yaml` | 11 | 16 | 32 | PROPOSED |
| CORE-EVT-02 | `CORE-API-CONTRACTS-001/openapi/core-evt-02.openapi.yaml` | 8 | 8 | 25 | PROPOSED |
| CORE-PAY-01 | `CORE-API-CONTRACTS-001/openapi/core-pay-01.openapi.yaml` | 9 | 14 | 32 | PROPOSED |
| CORE-PAY-02 | `CORE-API-CONTRACTS-001/openapi/core-pay-02.openapi.yaml` | 9 | 9 | 25 | PROPOSED |
| CORE-MDM-01 | `CORE-API-CONTRACTS-001/openapi/core-mdm-01.openapi.yaml` | 9 | 14 | 32 | PROPOSED |
| CORE-MDM-02 | `CORE-API-CONTRACTS-001/openapi/core-mdm-02.openapi.yaml` | 9 | 14 | 32 | PROPOSED |
| CORE-INT-01 | `CORE-API-CONTRACTS-001/openapi/core-int-01.openapi.yaml` | 12 | 19 | 36 | PROPOSED |
| CORE-OBS-01 | `CORE-API-CONTRACTS-001/openapi/core-obs-01.openapi.yaml` | 6 | 9 | 28 | PROPOSED |

## 2. Conventions communes

- Base relative : `/api/v1` ; versions majeures futures sous un nouveau préfixe, sans rupture silencieuse.
- Placement 5/3 strict : DB_01 pour PAY-01, PAY-02, MDM-01, MDM-02, OBS-01 ; DB_02 pour EVT-01, EVT-02, INT-01.
- Authentification M2M OAuth 2.0 Client Credentials, OIDC et mTLS lorsque confirmé ; scopes minimaux par ressource/action. Les URL Keycloak `.invalid` sont des marqueurs non opérationnels.
- Erreurs `D08` : `code`, `message`, `correlationId`, `timestamp`, `retryable`, détails non sensibles et identifiants de trace facultatifs.
- Pagination par curseur opaque (`cursor`, `limit`) sur les collections ; la borne effective reste **TBD (RES-10)**.
- Écritures avec `Idempotency-Key` ; relecture d'une même clé avec contenu différent : `409`. Les réponses peuvent porter `Idempotency-Replayed`.
- `ETag`/`If-Match` sur les mutations de ressources ; aucune mise à jour perdue silencieuse.
- Aucun `DELETE`. Les annulations, révocations, désactivations et retraits sont des actions historisées.
- Aucun `tenantId`/`tenant_id`, aucune RLS, aucun accès SQL interservice, aucune FK interbase.
- `AUDIT_RECORD.PK = id` ; `AUDIT_INTEGRITY_CHECK.audit_record_id` reste nullable pour les contrôles de lot, avec cardinalité `1:N` conditionnelle.
- Montants sérialisés en chaînes décimales avec devise conditionnelle ; la précision `NUMERIC(19,4)` reste une proposition `RES-17`.
- Secrets et credentials en clair interdits. Les configurations/transformations/audit sensibles sont exclus ou `writeOnly` ; seules des références protégées restent échangeables.
- Les catalogues de statuts et cycles d'action restent `PROPOSED` ou `PENDING_APPROVAL` ; aucune implémentation n'est présumée.

## 3. Dépendances d'idempotence durable

Les contrats imposent la clé et la sémantique de répétition sûre, mais **ne prétendent pas que le stockage durable existe**. Avant `GATE-E`, il faut :

1. confirmer les unicités métier déjà proposées en Phase 2 pour les opérations de paiement ;
2. pour chaque POST/PATCH sans unicité métier suffisante, ajouter par addendum une table de déduplication durable, avec empreinte de requête, réponse rejouable, expiration et verrouillage adapté ;
3. pour les consommateurs d'événements, retenir `technical_inbox_receipt` ou un mécanisme équivalent, unique par `(consumerService, idempotencyKey)`, dans la même transaction locale que l'effet métier ;
4. compléter les colonnes d'enveloppe absentes de l'outbox/relay proposé (`partition_key`, `data_classification`, `producer_instance`, etc.) par addendum, sans modifier silencieusement le DDL de Phase 2 ;
5. tester rejeu, concurrence, expiration, reprise après panne et absence de double effet. Les durées de conservation restent `RES-08/RES-12`.

## 4. Détail des opérations

### CORE-EVT-01 — core_event_registry

Base `AGRIKONNECT_DB_02` ; composant `COMP-01 / COMP-02`.

| Méthode | Chemin | Opération | Scopes / sécurité |
|---|---|---|---|
| `GET` | `/api/v1/event-consumer-registrations/{id}` | `getEventConsumerRegistration` | oauth2 : core_evt_01.read |
| `POST` | `/api/v1/event-consumer-registrations/{id}/revocation` | `revokeEventConsumerRegistration` | oauth2 : core_evt_01.admin |
| `GET` | `/api/v1/event-definitions` | `listEventDefinition` | oauth2 : core_evt_01.read |
| `POST` | `/api/v1/event-definitions` | `createEventDefinition` | oauth2 : core_evt_01.write |
| `GET` | `/api/v1/event-definitions/{id}` | `getEventDefinition` | oauth2 : core_evt_01.read |
| `PATCH` | `/api/v1/event-definitions/{id}` | `updateEventDefinition` | oauth2 : core_evt_01.write |
| `GET` | `/api/v1/event-definitions/{id}/consumer-registrations` | `listEventConsumerRegistration` | oauth2 : core_evt_01.read |
| `POST` | `/api/v1/event-definitions/{id}/consumer-registrations` | `createEventConsumerRegistration` | oauth2 : core_evt_01.write |
| `GET` | `/api/v1/event-definitions/{id}/producer-registrations` | `listEventProducerRegistration` | oauth2 : core_evt_01.read |
| `POST` | `/api/v1/event-definitions/{id}/producer-registrations` | `createEventProducerRegistration` | oauth2 : core_evt_01.write |
| `GET` | `/api/v1/event-definitions/{id}/schema-versions` | `listEventSchemaVersion` | oauth2 : core_evt_01.read |
| `POST` | `/api/v1/event-definitions/{id}/schema-versions` | `createEventSchemaVersion` | oauth2 : core_evt_01.write |
| `GET` | `/api/v1/event-producer-registrations/{id}` | `getEventProducerRegistration` | oauth2 : core_evt_01.read |
| `POST` | `/api/v1/event-producer-registrations/{id}/revocation` | `revokeEventProducerRegistration` | oauth2 : core_evt_01.admin |
| `GET` | `/api/v1/event-schema-versions/{id}` | `getEventSchemaVersion` | oauth2 : core_evt_01.read |
| `POST` | `/api/v1/event-schema-versions/{id}/publication` | `publishEventSchemaVersion` | oauth2 : core_evt_01.publish |

### CORE-EVT-02 — core_event_relay

Base `AGRIKONNECT_DB_02` ; composant `COMP-01 / COMP-02`.

| Méthode | Chemin | Opération | Scopes / sécurité |
|---|---|---|---|
| `GET` | `/api/v1/event-delivery-attempts/{id}` | `getEventDeliveryAttempt` | oauth2 : core_evt_02.read |
| `GET` | `/api/v1/event-relay-checkpoints` | `listEventRelayCheckpoint` | oauth2 : core_evt_02.read |
| `GET` | `/api/v1/event-relay-checkpoints/{id}` | `getEventRelayCheckpoint` | oauth2 : core_evt_02.read |
| `GET` | `/api/v1/event-relay-jobs` | `listEventRelayJob` | oauth2 : core_evt_02.read |
| `GET` | `/api/v1/event-relay-jobs/{id}` | `getEventRelayJob` | oauth2 : core_evt_02.read |
| `POST` | `/api/v1/event-relay-jobs/{id}/cancellation` | `cancelEventRelayJob` | oauth2 : core_evt_02.operate |
| `GET` | `/api/v1/event-relay-jobs/{id}/delivery-attempts` | `listEventDeliveryAttempt` | oauth2 : core_evt_02.read |
| `POST` | `/api/v1/event-relay-jobs/{id}/retry` | `retryEventRelayJob` | oauth2 : core_evt_02.operate |

### CORE-PAY-01 — core_payment_connector

Base `AGRIKONNECT_DB_01` ; composant `COMP-03`.

| Méthode | Chemin | Opération | Scopes / sécurité |
|---|---|---|---|
| `GET` | `/api/v1/payment-operations` | `listPaymentProviderOperation` | oauth2 : core_pay_01.read |
| `POST` | `/api/v1/payment-operations` | `createPaymentProviderOperation` | oauth2 : core_pay_01.operate |
| `GET` | `/api/v1/payment-operations/{id}` | `getPaymentProviderOperation` | oauth2 : core_pay_01.read |
| `GET` | `/api/v1/payment-operations/{id}/interactions` | `listPaymentProviderInteraction` | oauth2 : core_pay_01.read |
| `POST` | `/api/v1/payment-operations/{id}/reconciliation` | `reconcilePaymentOperation` | oauth2 : core_pay_01.reconcile |
| `GET` | `/api/v1/payment-provider-configurations` | `listPaymentConnectorConfiguration` | oauth2 : core_pay_01.read |
| `POST` | `/api/v1/payment-provider-configurations` | `createPaymentConnectorConfiguration` | oauth2 : core_pay_01.configure |
| `GET` | `/api/v1/payment-provider-configurations/{id}` | `getPaymentConnectorConfiguration` | oauth2 : core_pay_01.read |
| `PATCH` | `/api/v1/payment-provider-configurations/{id}` | `updatePaymentConnectorConfiguration` | oauth2 : core_pay_01.configure |
| `GET` | `/api/v1/payment-provider-interactions/{id}` | `getPaymentProviderInteraction` | oauth2 : core_pay_01.read |
| `GET` | `/api/v1/payment-providers` | `listPaymentProvider` | oauth2 : core_pay_01.read |
| `POST` | `/api/v1/payment-providers` | `createPaymentProvider` | oauth2 : core_pay_01.configure |
| `GET` | `/api/v1/payment-providers/{id}` | `getPaymentProvider` | oauth2 : core_pay_01.read |
| `PATCH` | `/api/v1/payment-providers/{id}` | `updatePaymentProvider` | oauth2 : core_pay_01.configure |

### CORE-PAY-02 — core_payment_webhook

Base `AGRIKONNECT_DB_01` ; composant `COMP-03`.

| Méthode | Chemin | Opération | Scopes / sécurité |
|---|---|---|---|
| `GET` | `/api/v1/payment-webhook-event-references/{id}` | `getPaymentWebhookEventReference` | oauth2 : core_pay_02.read |
| `POST` | `/api/v1/payment-webhook-event-references/{id}/publication` | `publishPaymentWebhookReference` | oauth2 : core_pay_02.operate |
| `GET` | `/api/v1/payment-webhook-processing/{id}` | `getPaymentWebhookProcessing` | oauth2 : core_pay_02.read |
| `GET` | `/api/v1/payment-webhook-receipts` | `listPaymentWebhookReceipt` | oauth2 : core_pay_02.read |
| `GET` | `/api/v1/payment-webhook-receipts/{id}` | `getPaymentWebhookReceipt` | oauth2 : core_pay_02.read |
| `GET` | `/api/v1/payment-webhook-receipts/{id}/event-references` | `listPaymentWebhookEventReference` | oauth2 : core_pay_02.read |
| `GET` | `/api/v1/payment-webhook-receipts/{id}/processing-attempts` | `listPaymentWebhookProcessing` | oauth2 : core_pay_02.read |
| `POST` | `/api/v1/payment-webhook-receipts/{id}/reprocessing` | `reprocessPaymentWebhook` | oauth2 : core_pay_02.reprocess |
| `POST` | `/api/v1/payment-webhooks/{providerCode}/{environment}` | `receivePaymentWebhook` | providerSignature |

### CORE-MDM-01 — core_reference_data

Base `AGRIKONNECT_DB_01` ; composant `COMP-04`.

| Méthode | Chemin | Opération | Scopes / sécurité |
|---|---|---|---|
| `GET` | `/api/v1/reference-change-history` | `listReferenceChangeHistory` | oauth2 : core_mdm_01.read |
| `GET` | `/api/v1/reference-change-history/{id}` | `getReferenceChangeHistory` | oauth2 : core_mdm_01.read |
| `GET` | `/api/v1/reference-domains` | `listReferenceDomain` | oauth2 : core_mdm_01.read |
| `POST` | `/api/v1/reference-domains` | `createReferenceDomain` | oauth2 : core_mdm_01.edit |
| `GET` | `/api/v1/reference-domains/{id}` | `getReferenceDomain` | oauth2 : core_mdm_01.read |
| `PATCH` | `/api/v1/reference-domains/{id}` | `updateReferenceDomain` | oauth2 : core_mdm_01.edit |
| `GET` | `/api/v1/reference-domains/{id}/versions` | `listReferenceVersion` | oauth2 : core_mdm_01.read |
| `POST` | `/api/v1/reference-domains/{id}/versions` | `createReferenceVersion` | oauth2 : core_mdm_01.edit |
| `GET` | `/api/v1/reference-items/{id}` | `getReferenceItem` | oauth2 : core_mdm_01.read |
| `PATCH` | `/api/v1/reference-items/{id}` | `updateReferenceItem` | oauth2 : core_mdm_01.edit |
| `GET` | `/api/v1/reference-versions/{id}` | `getReferenceVersion` | oauth2 : core_mdm_01.read |
| `GET` | `/api/v1/reference-versions/{id}/items` | `listReferenceItem` | oauth2 : core_mdm_01.read |
| `POST` | `/api/v1/reference-versions/{id}/items` | `createReferenceItem` | oauth2 : core_mdm_01.edit |
| `POST` | `/api/v1/reference-versions/{id}/transition` | `transitionReferenceVersion` | oauth2 : core_mdm_01.publish |

### CORE-MDM-02 — core_identifier_mapping

Base `AGRIKONNECT_DB_01` ; composant `COMP-04`.

| Méthode | Chemin | Opération | Scopes / sécurité |
|---|---|---|---|
| `GET` | `/api/v1/identifier-mapping-history/{id}` | `getIdentifierMappingHistory` | oauth2 : core_mdm_02.read |
| `GET` | `/api/v1/identifier-mapping-validations/{id}` | `getIdentifierMappingValidation` | oauth2 : core_mdm_02.read |
| `GET` | `/api/v1/identifier-mappings` | `listIdentifierMapping` | oauth2 : core_mdm_02.read |
| `POST` | `/api/v1/identifier-mappings` | `createIdentifierMapping` | oauth2 : core_mdm_02.edit |
| `GET` | `/api/v1/identifier-mappings/{id}` | `getIdentifierMapping` | oauth2 : core_mdm_02.read |
| `PATCH` | `/api/v1/identifier-mappings/{id}` | `updateIdentifierMapping` | oauth2 : core_mdm_02.edit |
| `GET` | `/api/v1/identifier-mappings/{id}/history` | `listIdentifierMappingHistory` | oauth2 : core_mdm_02.read |
| `POST` | `/api/v1/identifier-mappings/{id}/resolution` | `resolveIdentifierMapping` | oauth2 : core_mdm_02.resolve |
| `GET` | `/api/v1/identifier-mappings/{id}/validations` | `listIdentifierMappingValidation` | oauth2 : core_mdm_02.read |
| `POST` | `/api/v1/identifier-mappings/{id}/validations` | `createIdentifierMappingValidation` | oauth2 : core_mdm_02.validate |
| `GET` | `/api/v1/identifier-namespaces` | `listIdentifierNamespace` | oauth2 : core_mdm_02.read |
| `POST` | `/api/v1/identifier-namespaces` | `createIdentifierNamespace` | oauth2 : core_mdm_02.edit |
| `GET` | `/api/v1/identifier-namespaces/{id}` | `getIdentifierNamespace` | oauth2 : core_mdm_02.read |
| `PATCH` | `/api/v1/identifier-namespaces/{id}` | `updateIdentifierNamespace` | oauth2 : core_mdm_02.edit |

### CORE-INT-01 — core_external_integration

Base `AGRIKONNECT_DB_02` ; composant `COMP-05`.

| Méthode | Chemin | Opération | Scopes / sécurité |
|---|---|---|---|
| `GET` | `/api/v1/connector-configurations` | `listConnectorConfiguration` | oauth2 : core_int_01.read |
| `POST` | `/api/v1/connector-configurations` | `createConnectorConfiguration` | oauth2 : core_int_01.configure |
| `GET` | `/api/v1/connector-configurations/{id}` | `getConnectorConfiguration` | oauth2 : core_int_01.read |
| `PATCH` | `/api/v1/connector-configurations/{id}` | `updateConnectorConfiguration` | oauth2 : core_int_01.configure |
| `GET` | `/api/v1/integration-definitions` | `listIntegrationDefinition` | oauth2 : core_int_01.read |
| `POST` | `/api/v1/integration-definitions` | `createIntegrationDefinition` | oauth2 : core_int_01.configure |
| `GET` | `/api/v1/integration-definitions/{id}` | `getIntegrationDefinition` | oauth2 : core_int_01.read |
| `PATCH` | `/api/v1/integration-definitions/{id}` | `updateIntegrationDefinition` | oauth2 : core_int_01.configure |
| `GET` | `/api/v1/integration-errors/{id}` | `getIntegrationError` | oauth2 : core_int_01.read |
| `GET` | `/api/v1/integration-executions` | `listIntegrationExecution` | oauth2 : core_int_01.read |
| `POST` | `/api/v1/integration-executions` | `createIntegrationExecution` | oauth2 : core_int_01.execute |
| `GET` | `/api/v1/integration-executions/{id}` | `getIntegrationExecution` | oauth2 : core_int_01.read |
| `POST` | `/api/v1/integration-executions/{id}/cancellation` | `cancelIntegrationExecution` | oauth2 : core_int_01.execute |
| `GET` | `/api/v1/integration-executions/{id}/errors` | `listIntegrationError` | oauth2 : core_int_01.read |
| `POST` | `/api/v1/integration-executions/{id}/retry` | `retryIntegrationExecution` | oauth2 : core_int_01.execute |
| `GET` | `/api/v1/transformation-definitions` | `listTransformationDefinition` | oauth2 : core_int_01.read |
| `POST` | `/api/v1/transformation-definitions` | `createTransformationDefinition` | oauth2 : core_int_01.configure |
| `GET` | `/api/v1/transformation-definitions/{id}` | `getTransformationDefinition` | oauth2 : core_int_01.read |
| `PATCH` | `/api/v1/transformation-definitions/{id}` | `updateTransformationDefinition` | oauth2 : core_int_01.configure |

### CORE-OBS-01 — core_audit_event

Base `AGRIKONNECT_DB_01` ; composant `COMP-06`.

| Méthode | Chemin | Opération | Scopes / sécurité |
|---|---|---|---|
| `GET` | `/api/v1/audit-contexts/{id}` | `getAuditContext` | oauth2 : core_obs_01.read |
| `GET` | `/api/v1/audit-integrity-checks` | `listAuditIntegrityCheck` | oauth2 : core_obs_01.read |
| `POST` | `/api/v1/audit-integrity-checks` | `createAuditIntegrityCheck` | oauth2 : core_obs_01.integrity |
| `GET` | `/api/v1/audit-integrity-checks/{id}` | `getAuditIntegrityCheck` | oauth2 : core_obs_01.read |
| `GET` | `/api/v1/audit-records` | `listAuditRecord` | oauth2 : core_obs_01.read |
| `POST` | `/api/v1/audit-records` | `createAuditRecord` | oauth2 : core_obs_01.ingest |
| `GET` | `/api/v1/audit-records/{id}` | `getAuditRecord` | oauth2 : core_obs_01.read |
| `GET` | `/api/v1/audit-records/{id}/contexts` | `listAuditContext` | oauth2 : core_obs_01.read |
| `POST` | `/api/v1/audit-records/{id}/contexts` | `createAuditContext` | oauth2 : core_obs_01.ingest |


## 5. Limites

La validation OpenAPI établit la conformité structurelle des documents. Elle ne valide ni les routes APISIX, ni les jetons Keycloak, ni les scopes en runtime, ni les signatures fournisseurs, ni les performances, ni l'idempotence implémentée. Ces vérifications relèvent des phases ultérieures et des portes applicables.
