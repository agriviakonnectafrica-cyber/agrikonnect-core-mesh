# COMP03-CONCEPTION-B-001 — Relais de `comm_outbox_events` vers CORE-EVT-02 (conception B, non activée)

Date : 2026-12-17. Statut : **COMP-03 clos pour cette mission (décision Q3-A du fondateur)**. Ce document fixe la conception B pour le jour où l'activation sera validée par écrit. Rien n'est activé : la source reste dans `declaredSources` de `outbox-sources.json`, et `services/core-evt-02/test/unit/outbox-sources-declarees.spec.ts` échoue si elle passe dans `sources` ou reçoit un droit d'écriture.

État de départ : voir `OUTBOX-ETAT-001.md` (rôle `core_evt_02_comm_outbox_reader`, SELECT seul, prouvé à l'étape 4a du banc).

## 1. Périmètre

- Source unique : `core_communication.comm_outbox_events` (COMP-05, base `AGRIKONNECT_DB_02`).
- Hors périmètre : `domain_events` de la V1 (option C, refusée) ; PAY-01, PAY-02, INT-01 (autres lots).
- Conséquence connue : sans l'option C, une révocation de session V1 n'atteint pas le temps réel de CORE-MESH par ce relais. Elle passe par le canal S2S `POST /integration/sessions/revoke` (worker `coremesh_session_revocations`, livré en Phase 2).

## 2. Lecture

| Règle | Valeur | Raison |
|---|---|---|
| Ordre | `ORDER BY sequence ASC` (colonne `BIGINT` unique, auto-incrémentée) | ordre total stable, indépendant des horloges |
| Curseur | dernier `sequence` livré, stocké dans `core_event_relay` (jamais dans la table productrice) | le rôle lecteur n'a aucun droit d'écriture, `relayed_at` compris |
| Lot | 100 lignes par passage, intervalle `core.relay.collect_interval` | même paramètre que les autres sources |
| Trou de séquence | toléré (transaction annulée) ; une ligne visible plus tard avec un `sequence` inférieur au curseur est reprise par une relecture de garde des 5 dernières minutes, dédoublonnée par `id` | une transaction longue peut valider après une plus courte |
| Visibilité | lecture en `READ COMMITTED` ; seules les lignes validées sont vues | jamais d'événement d'une transaction annulée |

## 3. Publication

- Enveloppe : la colonne `envelope` telle quelle (charte § 8.4, sans donnée personnelle), validée contre le schéma `comm.<type>.v<schemaVersion>` de `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/schemas/events/` (7 schémas aujourd'hui).
- Clé d'idempotence côté relais : `core-com-01:<id>`. Un rejeu ne crée jamais un second événement.
- Un événement dont le schéma est inconnu ou invalide va directement en `DEAD_LETTER` avec le motif `SCHEMA_INVALID`, sans contenu dans le motif.

## 4. Reprises et lettres mortes

- Machine d'états existante d'EVT-02 (`job-state-machine.ts`) : `PROCESSING → DELIVERED | RETRY_SCHEDULED | DEAD_LETTER`.
- Reprises bornées par `core.retry.max_attempts` (10) avec l'attente croissante de `retry-policy.ts`.
- Une lettre morte n'est jamais supprimée. Alerte ERROR `relay.lettre_morte` (source, type, motif, compte ; jamais l'enveloppe), rappel au plus horaire, comme `audit_obs.lettre_morte` côté COMP-05.
- Rejeu : la procédure de rejeu d'EVT-02 crée de nouvelles tentatives sur la même ligne (le compteur continue), en simulation par défaut, sur liste d'`id` explicite.

## 5. Rétention (30 jours)

- La table productrice ne connaît pas l'état de livraison. La purge est donc faite par COMP-05, qui lit une vue de livraison fournie par le relais :
  `core_event_relay.v_comm_outbox_livres(source_event_id, delivered_at)` avec un GRANT SELECT au seul rôle applicatif de COMP-05.
- Tâche COMP-05 `outbox.purge` (quotidienne) : supprime les lignes `occurred_at < now() - 30 jours` **et** présentes dans la vue. Une ligne non livrée, ou en lettre morte, n'est jamais purgée.
- Migration additive uniquement (création de la vue et du GRANT). Aucune migration scellée n'est modifiée.

## 6. Sécurité

- Le rôle lecteur garde exactement `core_communication.comm_outbox_events:SELECT` (inventaire vérifié par le banc, étape 4a).
- Politique RLS en lecture déjà en place ; aucun accès à `messages`, `comm_audit_events` ni `core_offline_sync`.
- Aucune donnée personnelle ne transite : l'enveloppe est déjà épurée à l'écriture (`eventPublisherPort`).

## 7. Activation (validation écrite du fondateur exigée)

1. Migration additive de la vue de livraison et de son GRANT.
2. Adapter le collecteur à la forme `comm_outbox_events` (curseur par `sequence`, relecture de garde).
3. Déplacer la source de `declaredSources` vers `sources` et mettre à jour `outbox-sources-declarees.spec.ts` dans le même lot.
4. Banc complet Phase 5 vert, puis procès-verbal d'activation.

## 8. Retour arrière (moins de 5 minutes, sans SQL destructif)

Remettre la source dans `declaredSources` et redémarrer EVT-02. Les lignes déjà livrées restent livrées ; les autres restent dans la table productrice et seront reprises à la réactivation grâce au curseur. La vue et le GRANT peuvent rester en place.

## 9. Tests à écrire à l'activation

| Id | Vérifie |
|---|---|
| B-1 | ordre strict par `sequence` sur 1 000 lignes, curseur repris après redémarrage |
| B-2 | transaction longue validée après une plus courte : ligne reprise par la relecture de garde, une seule publication |
| B-3 | schéma invalide : `DEAD_LETTER` immédiat, motif sans contenu |
| B-4 | 10 échecs : `DEAD_LETTER`, alerte ERROR, rejeu en simulation puis réel |
| B-5 | purge : seules les lignes livrées de plus de 30 jours partent |
| B-6 | inventaire des privilèges inchangé : SELECT seul |
