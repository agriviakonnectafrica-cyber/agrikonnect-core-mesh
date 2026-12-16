# OUTBOX-ETAT-001 — État des outbox face au relais CORE-EVT-02

Date : 2026-12-16. Lot : CORE-MESH-PREPROD-FINISH-001. Production : **bloquée**.

La configuration de collecte est `infra/config/outbox-sources.json`. Le chargeur d'EVT-02 (`loadOutboxSources`) ne lit que la clé `sources`. `declaredSources` documente une source préparée mais **non collectée**.

## 1. Tableau d'état

| Composant | Table d'outbox | Base | Écrite par le service | Collectée par EVT-02 | Accès du collecteur |
|---|---|---|---|---|---|
| MDM-01 | `core_reference_data.technical_outbox_event` | DB_01 | oui | **oui** | SELECT + UPDATE de 4 colonnes de publication |
| MDM-02 | `core_identifier_mapping.technical_outbox_event` | DB_01 | oui | **oui** | idem |
| EVT-01 | `core_event_registry.technical_outbox_event` | DB_02 | oui | **oui** | idem |
| EVT-02 | `core_event_relay.technical_outbox_event` | DB_02 | oui | **oui** | idem |
| PAY-01 | `core_payment_connector.technical_outbox_event` | DB_01 | oui (outbox transactionnelle de `core-common`) | **non** | aucun |
| PAY-02 | `core_payment_webhook.technical_outbox_event` | DB_01 | oui (idempotence `uq_technical_outbox_event_idempotency`) | **non** | aucun |
| INT-01 | `core_external_integration.technical_outbox_event` | DB_02 | oui | **non** | aucun |
| COMP-05 | `core_communication.comm_outbox_events` | DB_02 | oui (`eventPublisherPort`) | **non, déclarée** | rôle `core_evt_02_comm_outbox_reader`, SELECT seul |

## 2. Ce que cela veut dire

- **PAY-01, PAY-02, INT-01** écrivent leurs événements dans la même transaction que l'opération, donc rien ne se perd. Mais ces événements restent en attente dans leur table : aucun relais ne les publie. Les ajouter à `sources` demande un `grant_read_and_mark` dans `provision-outbox-connector-evt-02.sh` et une validation.
- **COMP-05** a une table de forme différente : pas de colonne `publication_status`, seulement `relayed_at`. Le rôle lecteur n'a **aucun droit d'écriture**, `relayed_at` compris. À l'activation, l'état de publication vivra dans `core_event_relay`, chez le relais, jamais dans la table productrice.

## 3. Preuve

`infra/scripts/provision-outbox-reader-comm-05.sh` crée le rôle et la politique RLS en lecture, puis rejoue sous l'identité du rôle :

- 1 lecture acceptée ;
- 8 refus : INSERT, UPDATE, DELETE, TRUNCATE, lecture de `messages` et de `comm_audit_events`, accès à `core_offline_sync`, création d'objet ;
- un inventaire des privilèges, qui doit être exactement `core_communication.comm_outbox_events:SELECT`.

Le banc complet l'exécute à l'étape 4a. Le test unitaire `services/core-evt-02/test/unit/outbox-sources-declarees.spec.ts` échoue si la source passe dans `sources` ou reçoit un droit d'écriture.

## 4. Activation (hors de ce lot)

Elle demande la validation écrite du fondateur, puis trois choses :

1. déplacer la source dans `sources` ;
2. adapter le collecteur à la forme `comm_outbox_events` ;
3. ouvrir le flux vers V1 selon le procès-verbal d'activation (`COREMESH_COMM_ENABLED`, non modifié ici).
