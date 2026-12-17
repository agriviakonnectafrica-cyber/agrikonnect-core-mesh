# CORE-COM-ADD-02 — Révision contractuelle additive de COMP-05

| Champ | Valeur |
|---|---|
| Statut | **PROPOSED**, à soumettre à la revue architecte |
| Date | 2026-12-16 |
| Révise | [`CORE-COM-ADD-01`](../CORE-COM-ADD-01/README.md), **sans le modifier** (additif : ADD-01 reste la trace historique) |
| Service | CORE-COM-01 (COMP-05), AGRIKONNECT_DB_02 |
| Fichiers scellés | Aucun modifié : ADD-01, `contracts/MANIFEST.sha256`, `CORE-API-CONTRACTS-001`, `CORE-EVENT-CONTRACTS-001` (contrôle ADD-01 du vérificateur) |
| Vérification | 24/24 contrôles, 19 cas négatifs tous rejetés (`evidence/verification.json`) |

## 1. Ce que cette révision acte

| Décision | Effet |
|---|---|
| D-ADD02-01 | COMP-05 est recentré sur la messagerie, les appels **audio seuls** (aucune vidéo) et le push. Les modules statuts et SMS sont retirés : aucune route `/statuses` ni `/sms`, l'événement `comm.status.published.v1` n'est plus émis. |
| D-ADD02-02 | Les SMS sortants passent à **COMP-06 (CORE-INT-01)**, comme exécution d'intégration `SMS_OUTBOUND` (`POST /api/v1/integration-executions`). Forme de la demande : `schemas/outbound-sms-request.v1.schema.json`, sans numéro ni texte libre. |
| D-ADD02-03 | **Gel additif** des 5 tables `comm_statuses`, `comm_status_views`, `sms_messages`, `sms_consents`, `sms_batch_logs` : conservées en base, plus aucune écriture applicative, aucune migration destructive. Source de vérité : `TABLES_GELEES` du catalogue COMP-05. |
| D-ADD02-04 | **File unique `sync_operations`** du moteur `@agrikonnect/offline-core`. Pour un message, `localTempId = clientOpId` : le serveur dédoublonne par cet identifiant (`core_offline_sync.sync_operation_receipt`). Forme : `schemas/sync-operation.v1.schema.json`. |
| D-ADD02-05 | **Isolation** dans AGRIKONNECT_DB_02 : `core_communication` et `core_offline_sync` ont chacun leurs rôles, sans clé étrangère ni jointure entre eux. |
| D-ADD02-06 | La source d'outbox `core_communication.comm_outbox_events` est **déclarée pour CORE-EVT-02, non collectée**, avec un rôle en lecture seule (`core_evt_02_comm_outbox_reader`). Aucun flux vers V1. |

Le détail lisible par machine est dans `revision.json`, validé par `schemas/revision-add-com-02.schema.json`.

## 2. Contenu

| Élément | Rôle |
|---|---|
| `CORE-API-CONTRACTS-ADD-COM-02/openapi/core-com-01.add-02.openapi.yaml` | OpenAPI **3.1** de COMP-05 après révision : 41 chemins, 48 opérations, généré depuis le contrat que l'application sert |
| `CORE-API-CONTRACTS-ADD-COM-02/CORE-API-CONTRACTS-ADD-COM-02.md` | Écart d'ADD-01 à ADD-02, et l'écart corrigé du contrat servi |
| `schemas/` | JSON Schema **2020-12** : opération hors ligne, demande SMS vers COMP-06, révision |
| `examples/` | Une instance valide par schéma |
| `tests/negative-cases.json` | 19 instances qui doivent être rejetées |
| `tools/` | Générateur déterministe et vérificateur |
| `evidence/` | Résultats, régénérés à chaque vérification |
| `MANIFEST.sha256` | Empreintes de ce dossier seulement |

## 3. Vérifier

```bash
cd contracts/CORE-COM-ADD-02
uv run --with PyYAML==6.0.4 python tools/generate_add_com_02.py
uv run --with openapi-spec-validator==0.9.0 --with openapi-schema-validator==0.9.0 \
       --with jsonschema==4.26.0 --with referencing==0.37.0 --with PyYAML==6.0.4 \
       --with rfc3339-validator==0.1.4 python tools/verify_add_com_02.py
sha256sum -c MANIFEST.sha256
```

Le vérificateur confronte les décisions au code : tables gelées, événements servis, entité hors ligne, migrations des deux schémas, configuration d'outbox. Si le code s'écarte de la révision, il échoue.
