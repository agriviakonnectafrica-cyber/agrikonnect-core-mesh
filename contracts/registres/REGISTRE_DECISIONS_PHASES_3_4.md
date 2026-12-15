| Champ | Valeur |
|---|---|
| Référence | REGISTRE-DECISIONS-PHASES-3-4 |
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED / PENDING_APPROVAL** |
| Périmètre | CORE-MESH, COMP-01..06 et interfaces uniquement |
| Autorisation déclarée | `GATE-C` déclarée franchie par `AGRIKONNECT-CORE-GATE-C-PRONONCE-001` v1.0 ; acte non disponible dans le workspace, contenu non vérifié |
| Porte de sortie | **`GATE-E` non prononcée** |
| Exécution | **Aucun DDL, aucune migration, aucun code de production, aucun déploiement** |

> **PROPOSITION NON APPROUVÉE.** La déclaration du propriétaire relative à `GATE-C` est conservée comme telle ; elle n'est pas présentée comme une vérification documentaire. Les validations ci-dessous portent sur les artefacts de contrats, pas sur une implémentation.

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
