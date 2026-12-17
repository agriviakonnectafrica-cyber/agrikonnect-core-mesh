# CORE-INT-ADD-01 : charge métier des exécutions d'intégration (proposition)

| Champ | Valeur |
|---|---|
| Statut | **PROPOSED, NON APPLIQUÉE.** À soumettre au propriétaire du contrat CORE-INT-01 (COMP-06). |
| Date | 2026-12-17 |
| Origine | Arbitrage Q2-C du fondateur : « A maintenant, puis C ». |
| Révise | `CORE-API-CONTRACTS-001/openapi/core-int-01.openapi.yaml` (1.0.0-proposal), **sans le modifier**. |
| Nature | Additive : trois champs facultatifs. Toute requête valide aujourd'hui reste valide. |
| Vérification | `tools/verify_proposition.py` : 17/17 contrôles (`evidence/verification.json`). |

## 1. Le problème

COMP-05 doit confier ses SMS sortants à COMP-06 (D-ADD02-02, `CORE-COM-ADD-02`). La forme de la demande est fixée par `CORE-COM-ADD-02/schemas/outbound-sms-request.v1.schema.json` : aucun numéro, aucun texte libre, un destinataire opaque et un modèle versionné.

Mais l'enveloppe scellée `IntegrationExecutionCreate` (`core-int-01.openapi.yaml:1654`) est fermée (`additionalProperties: false`) et n'a **aucun champ** pour porter cette demande. Elle ne connaît que la définition, la configuration du connecteur, la transformation, une référence d'exécution, le service demandeur et la corrélation.

La note `CORE-API-CONTRACTS-ADD-COM-02.md:44` dit que `integrationType` est « un champ déjà libre ». C'est exact pour la **définition** d'intégration (`IntegrationDefinitionCreate`), pas pour l'**exécution** : l'exécution désigne la définition SMS, mais ne peut pas transporter le destinataire, le modèle ni ses paramètres.

Conséquence actuelle (option A) : le port `SMS_OUTBOUND` de COMP-05 répond 503 `COMP06_TRANSPORT_UNDEFINED`, et les OTP restent sur le repli V1 contrôlé.

## 2. La proposition

Ajouter à `IntegrationExecutionCreate` trois champs **facultatifs** (schéma complet : `proposed/integration-execution-create.add-01.schema.json`) :

| Champ | Type | Règle |
|---|---|---|
| `payloadSchema` | énumération d'identifiants `$id` | Registre fermé, tenu par le propriétaire de CORE-INT-01. Première entrée : `outbound-sms-request.v1`. |
| `payload` | objet | Charge en ligne, validée contre `payloadSchema`. Références opaques uniquement, jamais de secret ni de donnée personnelle en clair. |
| `payloadRef` | `pld_` + 16 à 64 caractères | Variante pour une charge déposée au préalable (volumineuse). Exclusive de `payload`. |

Règles d'ensemble :
- `payload` ou `payloadRef` exige `payloadSchema` ; les deux ensemble sont refusés.
- Pour `outbound-sms-request.v1` : `requestingService` vaut `CORE-COM-01`, et la charge est validée contre le schéma ADD-02 (objet fermé, motifs, bornes).
- Règle serveur (non exprimable en JSON Schema) : `executionReference` = `payload.requestId` = `Idempotency-Key`. Un rejeu renvoie l'exécution existante (201 + `Idempotency-Replayed`). Même clé avec une autre charge : 409.
- Charge refusée : 422 avec le chemin du champ fautif, sans recopier la valeur.
- Version du contrat après acceptation : `1.1.0-proposal`.

Correspondance pour un SMS :

| Champ de l'exécution | Valeur |
|---|---|
| `integrationDefinitionId` | définition `integrationType = SMS_OUTBOUND`, provisionnée par COMP-06 |
| `connectorConfigurationId` | configuration du fournisseur SMS (bac à sable d'abord) |
| `executionReference` | `requestId` de la demande |
| `requestingService` | `CORE-COM-01` |
| `correlationId` | corrélation de la requête d'origine |
| `payloadSchema` / `payload` | demande ADD-02 |

Exemple complet : `examples/integration-execution-create-sms.json`.

## 3. Ce que la vérification prouve

| Contrôle | Résultat |
|---|---|
| V1. Le fichier scellé est intact (empreinte = `contracts/MANIFEST.sha256`) | OK |
| V2. Le contrat scellé refuse aujourd'hui une exécution SMS portant sa charge (l'écart Q2-C) | OK |
| V3. La proposition accepte l'exemple | OK |
| V4. Additivité : une requête valide pour le scellé reste valide pour la proposition | OK (2 contrôles) |
| V5. 11 cas négatifs refusés (numéro en clair, texte libre, destinataire non opaque, paramètre trop long, schéma inconnu, charge sans schéma, double charge, schéma sans charge, service incohérent, champ inconnu, référence mal formée) et la variante `payloadRef` acceptée | OK (12 contrôles) |

```bash
cd contracts/CORE-INT-ADD-01-PROPOSITION
uv run --with jsonschema==4.26.0 --with referencing==0.37.0 --with PyYAML==6.0.4 python tools/verify_proposition.py
```

## 4. Prérequis avant l'activation des SMS réels

L'ordre est le suivant ; rien ne s'active sans le feu vert écrit du fondateur.

1. Proposition acceptée et publiée par le propriétaire de CORE-INT-01, en ADD officiel (nouveau dossier, manifeste propre).
2. COMP-06 implémenté : validation de la charge, résolution de `recipientRef`, idempotence durable, envoi par le connecteur en bac à sable.
3. Port `SMS_OUTBOUND` de COMP-05 branché sur ce transport (fin du 503), tests contre un puits de test uniquement.
4. Recette de bout en bout en bac à sable : zéro SMS réel payant.
5. Feu vert écrit du fondateur pour l'activation réelle.

Tant que ces étapes ne sont pas franchies, les OTP restent servis par le repli V1 contrôlé, sous plafond atomique (Q2-C).
