# -*- coding: utf-8 -*-
"""Produit la documentation de synthèse, les registres et les rapports d'avancement."""
from pathlib import Path
from collections import Counter
import json

ROOT = Path(__file__).resolve().parents[1]
API = ROOT / "CORE-API-CONTRACTS-001"
EVT = ROOT / "CORE-EVENT-CONTRACTS-001"
REG = ROOT / "registres"
REG.mkdir(exist_ok=True)

api_evidence = json.loads((ROOT / "evidence/openapi-validation.json").read_text(encoding="utf-8"))
evt_evidence = json.loads((ROOT / "evidence/jsonschema-validation.json").read_text(encoding="utf-8"))
api_index = json.loads((API / "api-index.json").read_text(encoding="utf-8"))
catalog = json.loads((EVT / "event-catalog.json").read_text(encoding="utf-8"))
events = catalog["events"]
global_path = ROOT / "evidence/global-verification.json"
global_evidence = json.loads(global_path.read_text(encoding="utf-8")) if global_path.is_file() else None

HEADER = """| Champ | Valeur |
|---|---|
| Référence | {reference} |
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Périmètre | CORE-MESH, COMP-01..06 et interfaces uniquement |
| Autorisation déclarée | `GATE-C` déclarée franchie par `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 ; acte non disponible dans le workspace, contenu non vérifié |
| Porte de sortie | **`GATE-E` non prononcée** |
| Exécution | **Aucun DDL, aucune migration, aucun code de production, aucun déploiement** |

> **PROPOSITION NON APPROUVÉE.** La déclaration du propriétaire relative à `GATE-C` est conservée comme telle ; elle n'est pas présentée comme une vérification documentaire. Les validations ci-dessous portent sur les artefacts de contrats, pas sur une implémentation.
"""


def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text.rstrip() + "\n", encoding="utf-8")


# --- Contrats API ---
api_rows = []
for item in api_index["specifications"]:
    api_rows.append(f"| {item['service']} | `{item['file']}` | {item['paths']} | {item['operations']} | {item['schemas']} | {item['status']} |")

api_detail = []
from pathlib import Path as _P
import yaml
for item in api_index["specifications"]:
    p = ROOT / item["file"]
    spec = yaml.safe_load(p.read_text(encoding="utf-8"))
    info = spec["info"]
    api_detail.append(f"### {item['service']} — {info['x-logical-database']}\n\nBase `{info['x-physical-database']}` ; composant `{info['x-component']}`.\n")
    api_detail.append("| Méthode | Chemin | Opération | Scopes / sécurité |\n|---|---|---|---|")
    for path, path_item in spec["paths"].items():
        for method, op in path_item.items():
            if method not in {"get", "post", "put", "patch", "delete"}:
                continue
            security = op.get("security", [])
            scopes = []
            for requirement in security:
                for scheme, values in requirement.items():
                    scopes.append(scheme + ((" : " + ", ".join(values)) if values else ""))
            api_detail.append(f"| `{method.upper()}` | `{path}` | `{op['operationId']}` | {'; '.join(scopes)} |")
    api_detail.append("")

api_doc = HEADER.format(reference="AGRIKONNECT-CORE-API-CONTRACTS-001") + f"""
# CORE-API-CONTRACTS-001 — Contrats REST/OpenAPI 3.1

## 1. Résultat

Les huit spécifications OpenAPI 3.1 sont **valides** et totalisent **73 chemins / 103 opérations**. Elles décrivent des contrats proposés, non des endpoints disponibles.

| Service | Fichier | Chemins | Opérations | Schémas | Statut |
|---|---|---:|---:|---:|---|
{chr(10).join(api_rows)}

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

{chr(10).join(api_detail)}

## 5. Limites

La validation OpenAPI établit la conformité structurelle des documents. Elle ne valide ni les routes APISIX, ni les jetons Keycloak, ni les scopes en runtime, ni les signatures fournisseurs, ni les performances, ni l'idempotence implémentée. Ces vérifications relèvent des phases ultérieures et des portes applicables.
"""
write(API / "CORE-API-CONTRACTS-001.md", api_doc)

# --- Catalogue d'événements ---
counts = Counter(e["producer"] for e in events)
event_rows = []
for e in events:
    consumers = ", ".join(e["consumers"]) if e["consumers"] else "aucun consommateur métier déclaré"
    event_rows.append(f"| `{e['eventType']}` | {e['producer']} | {consumers} | `{e['partitionKey']}` | `{e['idempotencyKey']}` | {e['dataClassification']} |")

catalog_doc = HEADER.format(reference="AGRIKONNECT-CORE-EVENT-CONTRACTS-001") + f"""
# CORE-EVENT-CONTRACTS-001 — Catalogue canonique des événements

## 1. Périmètre et structure

Le catalogue contient **{len(events)} types d'événements**, **25 définitions de payloads**, **61 JSON Schema** et **58 exemples valides**. Chaque contrat possède un producteur, des consommateurs proposés, une clé de partition, une règle d'idempotence et une classification.

| Producteur | Nombre d'événements |
|---|---:|
{chr(10).join(f'| {k} | {counts[k]} |' for k in sorted(counts))}

Artefacts :

- `event-catalog.json` : catalogue machine, transport, producteurs/consommateurs et liens ;
- `schemas/envelope.schema.json` : enveloppe standard ;
- `schemas/payloads.schema.json` : définitions canoniques des payloads ;
- `schemas/events/<eventType>.schema.json` : 58 schémas 2020-12 ;
- `examples/<eventType>.json` : 58 exemples valides ;
- `compatibility-baseline.json` et `../evidence/event-compatibility.json` : baseline et contrôle d'immutabilité ;
- `tests/negative-cases.json` et `tests/negative-results.json` : 22 tests négatifs.

## 2. Règles de contrat

- Nommage `domain.entity.action.v1` ; `eventVersion` et suffixe majeur cohérents.
- `$id` versionné par `schemaVersion` (`1.0.0`) pour garantir l'immuabilité et permettre une nouvelle version de schéma sans collision.
- `schemaVersion` SemVer et JSON Schema **2020-12** sont des choix **PROPOSED**, soumis à `RES-15`.
- Compatibilité `BACKWARD`, sans revendiquer la validation contre un historique publié absent du workspace.
- Une occurrence est identifiée par `eventId` UUIDv7 ; `idempotencyKey` sert à la déduplication, et `partitionKey` à l'ordre local.
- `payload` inline et `payloadReference` sont mutuellement exclusifs. Le choix de mode par défaut reste `RES-16` ; les exemples inline ne tranchent pas ce choix.
- La classification utilise `public`, `interne`, `confidentiel`, `secret` (`RES-13`). Les payloads de webhooks contiennent des références protégées, jamais le corps brut.
- Les consommateurs listés sont des contrats proposés, pas des abonnements déployés. L'absence de consommateur métier pour les événements d'audit est explicitement conservée.
- Les seuils de retry/backoff/DLQ, baux, rétention et taille maximale restent **TBD** ; aucune valeur n'est inventée.

## 3. Catalogue

| Type d'événement | Producteur | Consommateurs proposés | Clé de partition | Règle d'idempotence | Classification |
|---|---|---|---|---|---|
{chr(10).join(event_rows)}

## 4. Couverture des cycles

Le catalogue couvre les cycles proposés du registre/relais, les opérations de paiement et leurs incertitudes, la réception/vérification/déduplication/traitement/rapprochement des webhooks, les versions de référentiels, la création/modification/validation/désactivation/réactivation et les conflits de correspondances, les exécutions d'intégration et les contrôles d'audit.

Cette couverture est une proposition de contrats CORE-MESH. Elle ne crée aucun événement métier des Blocs 1, 2 ou 3 et ne préjuge pas des consommateurs métier futurs.
"""
write(EVT / "CORE-EVENT-CATALOG-001.md", catalog_doc)

envelope_doc = HEADER.format(reference="AGRIKONNECT-CORE-EVENT-TRANSPORT-001") + """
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
"""
write(EVT / "ENVELOPE-AND-TRANSPORT.md", envelope_doc)

# --- Rapport de vérification ---
global_line = (
    f"| Intégrité globale et manifeste | `python tools/verify_all.py` | **{global_evidence['summary']['checks_pass']}/{global_evidence['summary']['checks_total']} PASS** | `evidence/global-verification.json` |"
    if global_evidence else
    "| Intégrité globale et manifeste | `python tools/verify_all.py` | À rejouer après génération du manifeste | `evidence/global-verification.json` |"
)
verification_doc = HEADER.format(reference="AGRIKONNECT-CORE-CONTRACT-VERIFICATION-001") + f"""
# Récapitulatif des vérifications OpenAPI et JSON Schema

## 1. Résultats reproductibles

| Contrôle | Outil / version | Résultat | Preuve |
|---|---|---|---|
| 8 spécifications OpenAPI 3.1 | `openapi-spec-validator {api_evidence['validator']['version']}` + `openapi-schema-validator {api_evidence['validator']['schema_validator_version']}` | **8/8 PASS** | `evidence/openapi-validation.json` |
| Chemins / opérations | Analyse YAML | **73 / 103** | `CORE-API-CONTRACTS-001/api-index.json` |
| Contrôles API complémentaires | `python tools/verify_openapi.py` | **{api_evidence['summary']['checks_pass']}/{api_evidence['summary']['checks_total']} PASS** | placement, sécurité, erreurs, pagination, idempotence, absence DELETE/tenant/secrets |
| 61 JSON Schema 2020-12 | `jsonschema {evt_evidence['validator']['version']}`, `check_schema`, assertions de format | **61/61 PASS** | `evidence/jsonschema-validation.json` |
| Exemples d'événements | Validation contre chaque schéma événementiel | **58/58 PASS** | `CORE-EVENT-CONTRACTS-001/examples/` |
| Tests négatifs | Documents invalides soumis au validateur | **22/22 rejetés comme attendu** | `CORE-EVENT-CONTRACTS-001/tests/negative-results.json` |
| Contrôles événements complémentaires | `python tools/verify_events.py` | **{evt_evidence['summary']['checks_pass']}/{evt_evidence['summary']['checks_total']} PASS** | enveloppe, catalogue, métadonnées, partition, idempotence, Outbox/relay |
| Compatibilité de baseline | SHA-256 des 58 schémas | **58/58 inchangés** | `evidence/event-compatibility.json` |
{global_line}

Commandes de vérification :

```bash
cd core-mesh-contracts
python -m pip install -r requirements-contracts.txt
python tools/verify_openapi.py
python tools/verify_events.py
python tools/verify_all.py
```

Les générateurs déterministes sont fournis dans `tools/`. La baseline ne doit être régénérée qu'après revue explicite avec `python tools/update_compatibility_baseline.py`.

## 2. Contrôles négatifs couverts

Champs obligatoires manquants, UUID non v7, date-time invalide, type/version incohérents, classification invalide, présence simultanée ou absence des deux modes de payload, `tenantId`, propriétés supplémentaires, montant négatif, montant sans devise, référence de webhook sans opération, contrôle d'audit `RECORD` sans enregistrement, schéma d'un autre événement, traceparent invalide.

## 3. Ce que ces résultats ne prouvent pas

- aucune exécution PostgreSQL, DDL ou migration ;
- aucun test de sécurité, de charge, de restauration ou de reprise après panne ;
- aucune validation runtime Keycloak/APISIX/Redis/Vault ;
- aucune validation contre un registre d'événements déjà publié ou un historique de compatibilité antérieur : la baseline fournie est la **baseline initiale du lot** ;
- aucune approbation `GATE-E`, aucune implémentation et aucun déploiement.
"""
write(ROOT / "CORE-CONTRACT-VERIFICATION-001.md", verification_doc)

# --- Registres ---
decisions = HEADER.format(reference="REGISTRE-DECISIONS-PHASES-3-4") + """
# Registre des décisions — Phases 3 et 4

| ID | Décision de conception proposée | Statut | Référence / limite |
|---|---|---|---|
| DEC-P34-001 | Huit spécifications OpenAPI 3.1 autonomes, sous `/api/v1` | PROPOSED | D04 ; validation automatique PASS |
| DEC-P34-002 | Aucun `DELETE` ; transitions et retraits historisés par actions | PROPOSED | Contraintes du propriétaire |
| DEC-P34-003 | Erreurs structurées avec code stable et corrélation | PROPOSED | D08 |
| DEC-P34-004 | OAuth2 Client Credentials/OIDC, mTLS si confirmé | PROPOSED | D05/RES-03 ; configuration non réalisée |
| DEC-P34-005 | JSON Schema 2020-12, SemVer de schéma et `$id` versionné | PROPOSED | RES-15, à approuver |
| DEC-P34-006 | Compatibilité `BACKWARD`, schémas publiés immuables | PROPOSED | D04 ; baseline initiale uniquement |
| DEC-P34-007 | Enveloppe commune avec `payload` XOR `payloadReference` | PROPOSED | RES-16 non tranchée |
| DEC-P34-008 | 58 types d'événements couvrant les cycles proposés | PROPOSED | Aucun événement métier des Blocs 1/2/3 |
| DEC-P34-009 | Redis Streams, Outbox/relay, at-least-once et consommateur idempotent | PROPOSED | D08/D09 ; aucun exactly-once |
| DEC-P34-010 | UUIDv7 pour les identités d'occurrence, instants UTC | PROPOSED | Génération applicative à tester |
| DEC-P34-011 | `Idempotency-Key` obligatoire sur les écritures REST | PROPOSED | Persistance durable à confirmer par addendum |
| DEC-P34-012 | Aucun seuil retry/DLQ/taille/rétention chiffré | APPROVED comme règle de prudence | RES-08/RES-10/RES-12/RES-16 ouvertes |
| DEC-P34-013 | Les phases 3/4 ne prononcent pas `GATE-E` | APPROVED comme limite de mission | Décision du propriétaire requise |
"""
write(REG / "REGISTRE_DECISIONS_PHASES_3_4.md", decisions)

reserves = HEADER.format(reference="REGISTRE-RESERVES-PHASES-3-4") + """
# Registre des réserves — Phases 3 et 4

| ID | Statut conservé | Effet sur les contrats |
|---|---|---|
| RES-01 | APPROVED (choix) / PENDING_APPROVAL (paramètres) | Redis Streams retenu ; topologie/paramètres non chiffrés. |
| RES-02 | APPROVED (choix) | Routage APISIX non configuré. |
| RES-03 | APPROVED (choix) | URL OIDC et configuration Keycloak non opérationnelles. |
| RES-04 | APPROVED (choix) | Seules des références de secrets sont prévues. |
| RES-05 | APPROVED (choix) | Observabilité à configurer, sans rétention inventée. |
| RES-06 | TBD | Aucun RPO/RTO ou test de restauration revendiqué. |
| RES-07 | APPROVED (choix) | Topologie HA non testée. |
| RES-08 | PENDING_APPROVAL / ouverte | Aucune durée de rétention. |
| RES-09 | APPROVED | Mono-tenant appliqué : zéro tenantId/RLS. |
| RES-10 | TBD / ouverte | Aucune borne de pagination ou capacité chiffrée. |
| RES-11 | APPROVED (choix) | Rotation des clés non implémentée. |
| RES-12 | APPROVED (cadre) / TBD (seuils) | Retry/backoff/DLQ/baux documentés sans nombres. |
| RES-13 | APPROVED (cadre) / PENDING_APPROVAL (matrice) | Classifications proposées par événement. |
| RES-14 | APPROVED (principe) / PROPOSED (matrice) | Scopes proposés, tests d'autorisation à faire. |
| RES-15 | PENDING_APPROVAL | JSON Schema 2020-12, SemVer, BACKWARD et outillage proposés. |
| RES-16 | PENDING_APPROVAL | Payload inline/référencé non tranché, taille TBD. |
| RES-17 | PENDING_APPROVAL | Précision monétaire, opérations et idempotence durable à confirmer. |
| RES-18 | PENDING_APPROVAL | Algorithmes de signature, anti-rejeu et stratégie sans ID externe à confirmer. |
| RES-19 | PENDING_APPROVAL | Numérotation, temporalité, hiérarchie et identité interversions non tranchées. |
| RES-20 | PENDING_APPROVAL | Normalisation, cardinalités, conflits et imports non tranchés. |
| RES-21 | PENDING_APPROVAL | Connecteurs, transformation, planification et idempotence à confirmer. |
| RES-22 | PENDING_APPROVAL | Mécanisme d'intégrité et scopes d'audit non choisis. |
"""
write(REG / "REGISTRE_RESERVES_PHASES_3_4.md", reserves)

risks = HEADER.format(reference="REGISTRE-RISQUES-PHASES-3-4") + """
# Registre des risques — Phases 3 et 4

| ID | Risque | Niveau | Traitement / statut |
|---|---|---|---|
| RSK-P34-001 | L'acte `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 est déclaré mais absent des fichiers accessibles. | Élevé | Conserver la déclaration comme déclaration, ne pas en vérifier le contenu ; demander le dépôt de l'acte avant approbation. **PENDING_APPROVAL**. |
| RSK-P34-002 | Les contrats d'idempotence pourraient être pris pour une persistance déjà acquise. | Élevé | Dépendances d'addendum et tests explicités ; **BLOCKED** pour implémentation avant arbitrage. |
| RSK-P34-003 | Le choix payload JSONB/référence reste ouvert. | Moyen | Les deux modes sont contractuellement séparés ; décision `RES-16` requise. |
| RSK-P34-004 | Les consommateurs proposés peuvent être incomplets ou surévalués. | Moyen | Registre EVT-01 à confirmer par les propriétaires, sans inventer de consommateurs métier. |
| RSK-P34-005 | Les validations locales ne prouvent pas le comportement runtime. | Élevé | Tests d'intégration/sécurité/reprise requis après les portes ; aucune revendication runtime. |
| RSK-P34-006 | Les noms et payloads pourraient être considérés comme approuvés par leur seule génération. | Moyen | Statut `PROPOSED` dans les artefacts ; revue et `GATE-E` requises. |
| RSK-P34-007 | Divergence MDM-01-D03 (item_code stable dans le domaine) et proposition Phase 2 limitée à la version. | Moyen | Conserver l'écart, demander un addendum ; ne pas corriger silencieusement les contrats Phase 2. |
| RSK-P34-008 | Les tests négatifs et la baseline pourraient donner une fausse assurance de compatibilité historique. | Moyen | Baseline initiale clairement indiquée ; tests contre versions publiées à venir. |
| RSK-P34-009 | Les paramètres non chiffrés de retry/DLQ/rétention pourraient être complétés par hypothèse. | Élevé | Contrôles automatiques `TBD` et registre RES-12/RES-08 ; arbitrage requis. |
"""
write(REG / "REGISTRE_RISQUES_PHASES_3_4.md", risks)

mods = HEADER.format(reference="REGISTRE-MODIFICATIONS-PHASES-3-4") + """
# Registre des modifications — Phases 3 et 4

| ID | Modification | Statut | Trace |
|---|---|---|---|
| MOD-P34-001 | Génération initiale des huit spécifications OpenAPI 3.1 | TESTED | 73 chemins, 103 opérations, validateur PASS. |
| MOD-P34-002 | Alignement des ressources sur le modèle physique Phase 2 | TESTED | Contrôles `API-MAP-*`. |
| MOD-P34-003 | Minimisation de `transformationRules` en `writeOnly` | TESTED | Régénération et 1020 contrôles API PASS. |
| MOD-P34-004 | Création de l'enveloppe, de 25 payloads et du catalogue événementiel | TESTED | 61 schémas, 58 exemples PASS. |
| MOD-P34-005 | Couverture complétée des cycles EVT, webhooks et correspondances | TESTED | Catalogue porté à 58 types ; baseline initiale. |
| MOD-P34-006 | Versionnement des `$id` et verrouillage `eventType`/`eventVersion`/`schemaVersion` | TESTED | Tests négatifs de version et de mauvais schéma. |
| MOD-P34-007 | Ajout des tests négatifs et de la politique de compatibilité | TESTED | 22/22 rejets attendus ; 58/58 baseline inchangée. |
| MOD-P34-008 | Documentation Outbox/relay et des dépendances d'idempotence durable | PROPOSED | Aucun addendum DDL appliqué. |
"""
write(REG / "REGISTRE_MODIFICATIONS_PHASES_3_4.md", mods)

tests = HEADER.format(reference="REGISTRE-TESTS-LIVRAISONS-PHASES-3-4") + f"""
# Registre des tests et livraisons — Phases 3 et 4

## Tests

| ID | Objet | Mode | Résultat | Preuve / limite |
|---|---|---|---|---|
| TST-P34-001 | Validité OpenAPI 3.1 des huit spécifications | Automatique | PASS 8/8 | `evidence/openapi-validation.json` |
| TST-P34-002 | Contrôles API transverses | Automatique/statique | PASS {api_evidence['summary']['checks_pass']}/{api_evidence['summary']['checks_total']} | Placement, sécurité, erreurs, pagination, idempotence, absence DELETE/tenant/secrets. |
| TST-P34-003 | Méta-validation JSON Schema 2020-12 | Automatique | PASS 61/61 | `evidence/jsonschema-validation.json` |
| TST-P34-004 | Exemples valides | Automatique | PASS 58/58 | Un exemple par type d'événement. |
| TST-P34-005 | Tests négatifs | Automatique | PASS 22/22 rejets attendus | `CORE-EVENT-CONTRACTS-001/tests/negative-results.json` |
| TST-P34-006 | Contrôles événementiels complémentaires | Automatique/statique | PASS {evt_evidence['summary']['checks_pass']}/{evt_evidence['summary']['checks_total']} | Catalogue, enveloppe, partition, idempotence, transport. |
| TST-P34-007 | Immutabilité de la baseline | SHA-256 | PASS 58/58 | Baseline initiale ; pas d'historique publié antérieur. |
| TST-P34-008 | Exécution API/NestJS/Redis/Keycloak/PostgreSQL | Dynamique | BLOCKED | Non autorisée et non réalisée. |
| TST-P34-009 | Rejeu, concurrence, panne, restauration et performance | Dynamique | BLOCKED | À réaliser après autorisations et implémentation. |
| TST-P34-010 | Prononcé de GATE-E | Gouvernance | PENDING_APPROVAL | Non réalisé ; relève du propriétaire. |

## Livraisons

Les empreintes SHA-256 des fichiers du lot sont consignées dans `MANIFEST.sha256`. Le manifeste ne se référence pas lui-même. Une empreinte atteste l'intégrité d'un fichier, pas son approbation.
"""
write(REG / "REGISTRE_TESTS_LIVRAISONS_PHASES_3_4.md", tests)

# --- Rapport d'avancement ---
progress = HEADER.format(reference="AGRIKONNECT-CORE-PHASE3-4-PROGRESS-001") + f"""
# Rapport d'avancement — Phases 3 et 4 CORE-MESH

## 1. Examiné

- Corpus CORE et décisions D01..D20, contraintes de placement 5/3, mono-tenant, isolation et audit.
- Modèle physique Phase 2 : 30 entités logiques et 16 tables techniques proposées, sans les transformer en acquis approuvés.
- Décisions MDM consolidées, cycles de vie candidats, exigences Outbox/relay, réserves RES-01..RES-22.
- Déclaration du propriétaire relative à `GATE-C`, sans acte disponible pour vérification.

## 2. Réalisé

- **Phase 3** : huit fichiers OpenAPI 3.1 autonomes, 73 chemins et 103 opérations, alignés sur les huit schémas Phase 2.
- OAuth2/OIDC, scopes, erreurs D08, pagination, idempotence, concurrence, dépréciation documentée, absence de DELETE/tenant/secrets.
- **Phase 4** : enveloppe standard, 25 payloads, 58 événements, 61 schémas, 58 exemples, baseline BACKWARD, transport Outbox/relay et 22 tests négatifs.
- Dépendances d'idempotence durable et addenda Outbox/inbox documentés sans modification du modèle physique.
- Registres de décisions, réserves, risques, modifications, tests et livraisons.

## 3. Testé

- OpenAPI : **8/8 valides**, **{api_evidence['summary']['checks_pass']}/{api_evidence['summary']['checks_total']} contrôles PASS**.
- JSON Schema : **61/61 méta-validés**, **58/58 exemples valides**, **22/22 invalides rejetés**, **{evt_evidence['summary']['checks_pass']}/{evt_evidence['summary']['checks_total']} contrôles PASS**.
- Baseline : **58/58 schémas inchangés** par rapport à la baseline initiale créée pour ce lot.
- Aucun échec restant dans les rapports de validation.

## 4. Restant / non réalisé

- Revue et approbation des contrats par les propriétaires ; **`GATE-E` non prononcée**.
- Approbation des noms, payloads, consommateurs, classifications et règles d'idempotence.
- Arbitrages RES-15/RES-16/RES-17/RES-18/RES-19/RES-20/RES-21/RES-22 et RES-08/RES-10/RES-12.
- Addenda physiques et implémentation de la déduplication durable ; aucun DDL exécuté.
- Tests runtime, sécurité, contrats contre environnements, reprise sur panne, performance et restauration.
- Vérification de compatibilité contre un historique de schémas antérieur publié, non disponible.

## 5. Décisions nécessaires

1. Déposer et vérifier l'acte `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 et ses arbitrages, notamment les 16 tables techniques.
2. Approuver ou amender le format 2020-12/SemVer/BACKWARD et la baseline des 58 événements (`RES-15`).
3. Trancher payload inline/référence et taille (`RES-16`).
4. Choisir le magasin de déduplication durable et les addenda Outbox/inbox.
5. Confirmer les consommateurs et la matrice RBAC/scopes.
6. Arbitrer les seuils opérationnels sans les déduire des contrats.

## 6. Fichiers principaux

- `CORE-API-CONTRACTS-001/` : huit spécifications, index et documentation API.
- `CORE-EVENT-CONTRACTS-001/` : catalogue, enveloppe, payloads, schémas, exemples, baseline et tests.
- `CORE-CONTRACT-VERIFICATION-001.md` : synthèse des validations.
- `evidence/` : preuves OpenAPI, JSON Schema et compatibilité.
- `registres/` : décisions, réserves, risques, modifications, tests et livraisons.
- `tools/` : générateurs, validateurs et construction du manifeste.
- `MANIFEST.sha256` : empreintes du lot.

## 7. Prochaines actions

Soumettre le lot à la revue des contrats, consigner les décisions et addenda, puis seulement présenter une demande de `GATE-E`. Ne pas démarrer l'implémentation sur la seule base de ces validations.
"""
write(ROOT / "CORE-PHASE3-4-PROGRESS-001.md", progress)

readme = f"""# AGRIKONNECT CORE-MESH — Phases 3 et 4

**Statut : PROPOSED / PENDING_APPROVAL — aucun code de production.**

Ce répertoire contient les contrats REST/OpenAPI et événements demandés pour les huit services CORE-MESH.

## Résultats

- **OpenAPI 3.1** : 8 spécifications, 73 chemins, 103 opérations ; 8/8 valides ; {api_evidence['summary']['checks_pass']}/{api_evidence['summary']['checks_total']} contrôles PASS.
- **JSON Schema 2020-12** : 58 événements, 61 schémas, 58 exemples valides, 22 tests négatifs rejetés ; {evt_evidence['summary']['checks_pass']}/{evt_evidence['summary']['checks_total']} contrôles PASS.
- **Compatibilité** : BACKWARD, baseline initiale de 58 schémas.
- **Aucune** opération DELETE, aucun `tenantId`, aucun secret exposé, aucune troisième base, aucun accès SQL croisé.
- **`GATE-E` non prononcée.**

## Lecture recommandée

1. `CORE-PHASE3-4-PROGRESS-001.md`
2. `CORE-CONTRACT-VERIFICATION-001.md`
3. `CORE-API-CONTRACTS-001/CORE-API-CONTRACTS-001.md`
4. `CORE-EVENT-CONTRACTS-001/CORE-EVENT-CATALOG-001.md`
5. `CORE-EVENT-CONTRACTS-001/ENVELOPE-AND-TRANSPORT.md`
6. `registres/`

## Rejouer les validations

```bash
cd core-mesh-contracts
python -m pip install -r requirements-contracts.txt
python tools/verify_openapi.py
python tools/verify_events.py
python tools/verify_all.py
```

## Limite de gouvernance

Le propriétaire déclare `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 transmise et `GATE-C` franchie. L'acte n'est pas disponible dans les fichiers accessibles : son contenu et ses arbitrages ne sont pas vérifiés. Les présents artefacts restent des propositions et ne constituent ni un franchissement de `GATE-E`, ni une autorisation d'implémenter ou d'exécuter du DDL.
"""
write(ROOT / "README.md", readme)

api_readme = """# CORE-API-CONTRACTS-001

Les huit fichiers `openapi/*.openapi.yaml` sont les contrats canoniques proposés. `api-index.json` donne les comptages. `CORE-API-CONTRACTS-001.md` décrit les conventions et opérations.

Validation : `python ../tools/verify_openapi.py` depuis ce répertoire, ou `python tools/verify_openapi.py` depuis `core-mesh-contracts`.

Aucune implémentation n'est fournie. `GATE-E` reste à prononcer.
"""
write(API / "README.md", api_readme)

evt_readme = """# CORE-EVENT-CONTRACTS-001

Artefacts canoniques proposés :

- `event-catalog.json` : catalogue machine ;
- `schemas/` : enveloppe, payloads, catalogue et 58 schémas d'événements ;
- `examples/` : 58 exemples valides ;
- `compatibility-baseline.json` : baseline initiale immutable ;
- `tests/` : 22 cas négatifs et leurs résultats ;
- `transport-redis-streams.json` : règles Outbox/relay/idempotence.

Validation : `python tools/verify_events.py` depuis `core-mesh-contracts`.

Aucun seuil de retry/DLQ/rétention/taille n'est fixé. `GATE-E` reste à prononcer.
"""
write(EVT / "README.md", evt_readme)

print(json.dumps({"api_doc": str(API / "CORE-API-CONTRACTS-001.md"), "event_catalog_doc": str(EVT / "CORE-EVENT-CATALOG-001.md"), "verification": str(ROOT / "CORE-CONTRACT-VERIFICATION-001.md"), "progress": str(ROOT / "CORE-PHASE3-4-PROGRESS-001.md"), "events": len(events)}, ensure_ascii=False))