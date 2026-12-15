# CORE-PHASE2-PROGRESS-001 — Rapport d'avancement Phase 2

| Champ | Valeur |
|---|---|
| Version | 1.0 — 8 décembre 2026 |
| Statut | **PROPOSED — Phase 2 documentaire livrée, GATE-C non prononcée** |
| Périmètre | CORE-MESH exclusivement |
| Exécution | Aucun DDL, aucune migration, aucun code de production, aucun test PostgreSQL |

> **STATUT : PROPOSED — PROPOSITION NON APPROUVÉE.** DDL non exécuté, migration non exécutée, aucun code de production. Aucune création de base, de schéma ou de rôle n'est réalisée par ce livrable. GATE-D, GATE-E et GATE-F restent requises selon leur objet.

## 1. Examiné

- Mission Phase 2 et prérequis déclarés : GATE-A/GATE-B franchies, DB-C01..DB-C09 et placement 5/3 validés.
- 8 modèles logiques et 30 entités de l'ERD v1.1 harmonisé.
- Dictionnaire de données, décisions D01..D20, registre des réserves, plan de préparation et registre des portes.
- Harmonisations GATE-A : webhook, audit, PK `id`, cardinalité conditionnelle et divergences de nommage.
- Règles d'isolation : deux bases, zéro FK interschéma/interbase, zéro accès SQL croisé, mono-tenant.
- Les divergences de statuts entre les documents ont été relevées et conservées.

## 2. Réalisé

- 8 dossiers `CORE-PHYSICAL-DESIGN-001`, un par base logique/service.
- 8 propositions `DDL_PROPOSITION.sql`, toutes marquées NON EXÉCUTÉES.
- 30 tables logiques traduites avec PK `id`, types, FK, UNIQUE, CHECK et index.
- 16 tables techniques clairement séparées : 8 outbox et 8 journaux de migration.
- Rôles, comptes techniques et privilèges minimaux par service ; lecture sensible restreinte.
- Protections append-only/immutabilité, migrations Expand/Contract documentées, volumétrie/rétention sans valeurs inventées.
- Revue `CORE-SQL-REVIEW-001`, registres de décisions/réserves/risques/modifications/tests/livraisons.
- Preuve machine `evidence/static-verification.json` et manifeste SHA-256.

## 3. Testé

- **791 contrôles statiques PASS sur 791**, zéro échec.
- **460 instructions SQL analysées syntaxiquement** sans exécution.
- Vérification des 29 FK intra-schéma et de leurs cibles uniques.
- Vérification des 46 tables, des privilèges, des noms d'objets, de l'absence de tenant/RLS/base supplémentaire et des exigences d'audit.
- **Non testé :** exécution PostgreSQL, création effective des rôles, application des privilèges, triggers, concurrence, performance, restauration et reprise.

## 4. Restant

- Revue par l'Architecte et le propriétaire, puis prononcé explicite de GATE-C.
- Arbitrage des 16 tables techniques et des ajouts physiques listés dans les dossiers.
- Réconciliation documentaire DB-C/GATE-B/placement/réserves par addenda.
- Arbitrages RES-06/08/10/12/13/14 et RES-15..22 nécessaires avant DDL final.
- Choix de l'outil de migration, plan de tests dynamiques et preuves d'isolation/restauration.
- Aucune Phase 3 OpenAPI, Phase 4 JSON Schema, Phase 5 sécurité détaillée ou Phase 6 exploitation n'est ouverte par cette livraison.

## 5. Décisions nécessaires

| Priorité | Décision | Responsable | Blocage |
|---|---|---|---|
| GATE-C | Accepter/refuser les 8 outbox et 8 journaux techniques ; confirmer les traductions physiques. | Architecte + propriétaire | Prononcé GATE-C |
| GATE-C | Confirmer le traitement des divergences documentaires sans réécriture des sources. | Architecte | Traçabilité |
| GATE-D | Choisir l'outil de migration et approuver le DDL final après réserves applicables. | Propriétaire + Architecte | DDL/migrations |
| GATE-D | Valider précision monétaire, payloads, idempotence, rétention, volumétrie et intégrité. | Propriétaires de domaine | DDL final et exploitation |
| GATE-F | Autoriser explicitement toute implémentation service par service. | Propriétaire | Code de production |

## 6. Risques principaux

Les risques complets figurent dans `registres/REGISTRE_RISQUES_PHASE2.md`. Les plus sensibles sont : élargissement non arbitré aux tables techniques, secret imbriqué dans JSONB, périmètre d'idempotence erroné, volumétrie/rétention inconnues, duplication de payloads et fausse assurance d'intégrité d'audit. Aucun n'est masqué par le résultat des contrôles statiques.

## 7. Fichiers créés

- `README.md`
- `CORE-SQL-REVIEW-001.md`
- `CORE-PHASE2-PROGRESS-001.md`
- `CORE-PHYSICAL-DESIGN-001/<8 dossiers>/CORE-PHYSICAL-DESIGN-001.md`
- `CORE-PHYSICAL-DESIGN-001/<8 dossiers>/DDL_PROPOSITION.sql`
- `registres/REGISTRE_DECISIONS_PHASE2.md`
- `registres/REGISTRE_RESERVES_PHASE2.md`
- `registres/REGISTRE_RISQUES_PHASE2.md`
- `registres/REGISTRE_MODIFICATIONS_PHASE2.md`
- `registres/REGISTRE_TESTS_LIVRAISONS_PHASE2.md`
- `evidence/static-verification.json`
- `tools/model.py`, `tools/generate_phase2.py`, `tools/verify_phase2.py` — outillage documentaire, sans connexion PostgreSQL.
- `MANIFEST.sha256`

## 8. Prochaines actions

1. Soumettre les huit dossiers et la revue à l'Architecte.
2. Trancher les propositions techniques et enregistrer les décisions dans une nouvelle version.
3. Produire les addenda de réconciliation documentaire nécessaires.
4. Prononcer ou refuser GATE-C explicitement ; ne pas l'auto-attribuer.
5. Après GATE-C seulement, préparer le dossier GATE-D et les tests sur PostgreSQL isolé.
6. Ne commencer ni OpenAPI, ni JSON Schema, ni implémentation dans cette livraison.

**Arrêt respecté après la Phase 2.**
