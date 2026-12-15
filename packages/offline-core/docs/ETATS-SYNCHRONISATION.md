# Les six états de synchronisation

Document de référence — contrat d'interface entre les applications et le moteur.

Le cahier des charges (§5) impose **exactement** six états :

`LOCAL_ONLY` · `PENDING_SYNC` · `SYNCING` · `SYNCED` · `SYNC_FAILED` · `CONFLICT`

Aucun autre n'existe dans le code. Un test vérifie que des états couramment rencontrés ailleurs (`QUEUED`, `DONE`, `ERROR`, `OFFLINE`, `PENDING`) sont **absents**.

---

## Table des transitions

```
                    ┌──────────────┐
                    │  LOCAL_ONLY  │  saisie créée, pas encore en file
                    └──────┬───────┘
                           │ enqueue()
                    ┌──────▼────────┐
              ┌─────┤ PENDING_SYNC  ├─────┐
              │     └──────┬────────┘     │
              │            │ sync()       │ annulation
              │     ┌──────▼───────┐      │
              │     │   SYNCING    │      │
              │     └──┬────────┬──┘      │
              │        │        │         │
              │  succès│        │échec    │
              │   ┌────▼───┐ ┌──▼────────┐│
              │   │ SYNCED │ │SYNC_FAILED├┘
              │   └────┬───┘ └──┬───────┬─┘
              │        │        │       │
              │        │  réessai│ conflit
              │        │  ┌─────▼──┐ ┌──▼────────┐
              └────────┴──►        │ │ CONFLICT  │
                          └────────┘ └──┬───────┬┘
                                        │       │
                                   résolu│       │résolu
                                 ┌───────▼──┐ ┌──▼────────┐
                                 │  SYNCED  │ │PENDING_SYNC│
                                 └──────────┘ └────────────┘
```

### Transitions autorisées

| Depuis | Vers | Déclencheur |
|---|---|---|
| `LOCAL_ONLY` | `PENDING_SYNC` | `enqueue()` |
| `PENDING_SYNC` | `SYNCING` | début d'envoi |
| `PENDING_SYNC` | `LOCAL_ONLY` | annulation par l'utilisateur |
| `SYNCING` | `SYNCED` | confirmation serveur (`APPLIED` ou `DUPLICATE`) |
| `SYNCING` | `SYNC_FAILED` | erreur de transport ou refus serveur |
| `SYNCING` | `CONFLICT` | divergence de version détectée en cours d'envoi |
| `SYNCING` | `PENDING_SYNC` | **reprise** : envoi interrompu (application fermée, processus tué, réseau coupé brutalement) |
| `SYNC_FAILED` | `PENDING_SYNC` | reprise planifiée |
| `SYNC_FAILED` | `CONFLICT` | l'échec révèle une divergence |
| `SYNCED` | `PENDING_SYNC` | nouvelle modification de la même entité |
| `CONFLICT` | `SYNCED` | l'utilisateur retient la version serveur |
| `CONFLICT` | `PENDING_SYNC` | l'utilisateur retient sa version et relance |

### Transitions **interdites** (et pourquoi)

| Transition | Raison |
|---|---|
| `LOCAL_ONLY` → `SYNCED` | Sauterait la confirmation serveur : fausse synchronisation |
| `SYNCED` → `SYNCING` | Une opération confirmée ne se rejoue pas |
| `CONFLICT` → `SYNCING` | Il faut d'abord trancher la divergence |
| `PENDING_SYNC` → `SYNCED` | Idem que la première ligne |

Toute transition hors table lève : `transition interdite: X -> Y (op Z)`.

---

## Ce que chaque état signifie pour l'utilisateur

| État | Ce que voit l'utilisateur | Ce qui se passe réellement |
|---|---|---|
| `LOCAL_ONLY` | Rare — état transitoire | L'opération existe en mémoire, pas encore persistée en file |
| `PENDING_SYNC` | Compteur « en attente » | Persistée sur l'appareil, attendra le réseau |
| `SYNCING` | Bandeau orange « synchronisation… » | Requête en vol |
| `SYNCED` | Compteur « synchronisées » | **Le serveur a confirmé** |
| `SYNC_FAILED` | Compteur « échecs » | Échec réseau ou serveur, réessai automatique programmé |
| `CONFLICT` | Compteur « conflits » + écran d'arbitrage | Les deux versions sont conservées, une décision est attendue |

---

## Signalisation obligatoire (cahier des charges §8)

Les deux interfaces affichent en permanence, depuis `createSyncStatus()` :

| Information exigée | Source |
|---|---|
| Statut de connexion | `state.online` |
| Statut hors-ligne | Bandeau `Hors connexion — les saisies restent sur cet appareil` |
| Opérations en attente | `state.pending` |
| Opérations synchronisées | `state.synced` |
| Erreurs de synchronisation | `state.failed` + `state.lastError` |
| Date de dernière synchronisation | `state.lastSyncAt`, formatée en français |
| Déclenchement manuel | Bouton « Synchroniser maintenant » |

`status.describe()` produit une ligne lisible :
`Hors connexion · 3 opération(s) en attente · 1 conflit(s) à arbitrer · dernière synchro : 12/12/2026 14:32:05`

---

## Erreurs et réessais

### Erreurs réessayées

| Cause | `kind` |
|---|---|
| Réseau coupé | `network` |
| Délai dépassé | `timeout` |
| Erreur serveur 5xx | `server` |

### Refus (`REJECTED`) ou conflit (`CONFLICT`) : la distinction est structurante

Ces deux réponses serveur produisent deux états client différents, et il ne faut
jamais les confondre :

| Réponse serveur | Ce qui s'est passé | Ce qu'on peut faire | État client |
|---|---|---|---|
| `REJECTED` | L'opération est **refusée**, la base n'a pas bougé | Rien à arbitrer : la donnée serveur fait foi | `SYNC_FAILED` (terminal) |
| `CONFLICT` | Les deux versions existent et divergent | Un humain ou une règle doit trancher | `CONFLICT` |

C'est le cas des données scientifiques. Une mesure d'instrument réécrite renvoie
`REJECTED` + `SCIENTIFIC_IMMUTABLE` : la mesure d'origine reste intacte et aucune
version concurrente n'est conservée. Il n'y a donc **aucun conflit ouvert** pour
les mesures, et `sync_conflicts` n'en enregistre pas. Le test
`backend/test/postgrest-real.mjs` le vérifie explicitement contre PostgREST :
un `SCIENTIFIC_IMMUTABLE` ne crée pas de ligne de conflit, alors qu'un
`VERSION_MISMATCH` en crée une, de statut `OPEN`.

**Conséquence pour l'interface** : une opération en `SYNC_FAILED` pour cause
scientifique doit afficher un message de refus (et non une demande d'arbitrage),
sans bouton « résoudre le conflit ».

### Erreurs non réessayées (fatales)

| Code | Pourquoi inutile de réessayer |
|---|---|
| `AUTH_REQUIRED` | La session est absente : réessayer ne la créera pas |
| `PROFILE_REQUIRED` | Aucun profil : problème d'administration |
| `SCIENTIFIC_IMMUTABLE` | La nature de l'opération est fautive, pas le réseau |
| `UNKNOWN_ENTITY` | Le contrat est violé |
| `UNKNOWN_KIND` | Idem |
| `MALFORMED_OPERATION` | Idem |

### Reprise d'une synchronisation interrompue

Une application fermée pendant un envoi laisse l'opération marquée `SYNCING` en
base locale, sans plus personne pour la terminer. Le moteur la reconnaît comme
**orpheline** et la remet en file au démarrage suivant :

| Condition | Détection |
|---|---|
| état `SYNCING` | et |
| `attempts` vide ou nul | et |
| `lastError` vide | ⇒ opération interrompue, pas en échec |

`SYNCING → PENDING_SYNC → SYNCING` est alors rejoué, et le rejeu est sûr :
l'`op_id` est unique, un second envoi rend `DUPLICATE` côté serveur, et aucune
seconde écriture n'a lieu. La reprise est journalisée (`resumed`) pour rester
diagnosticable.

**Ce défaut a été trouvé par le parcours navigateur, pas par relecture.** Une
opération interrompue était auparavant perdue en silence : ni renvoyée, ni
signalée. Le cahier des charges exige la reprise des synchronisations
interrompues ; elle est désormais assurée et verrouillée par
`packages/offline-core/test/reprise-interrompue.test.js` (6 tests).

### Politique de backoff

| Tentative | Délai (sans gigue) |
|---|---|
| 1 | 1 s |
| 2 | 2 s |
| 3 | 4 s |
| 4 | 8 s |
| 5 | 16 s |
| … | … |
| 8+ | plafond 5 min |

Gigue appliquée : ±30 %. Deux appareils qui échouent simultanément ne retentent jamais au même instant.

Après 8 tentatives, l'état reste `SYNC_FAILED` : **l'opération n'est jamais abandonnée silencieusement**. Elle reste visible et rejouable.
