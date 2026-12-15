# Architecture technique — Offline-First

Document de référence pour l'équipe de développement et pour la revue d'architecture.

---

## 1. Principe directeur

> **Une seule logique, deux plateformes.**

Le cahier des charges impose que Web et Mobile « partagent les mêmes règles métier et les mêmes contrats de données » (§12). La façon la plus fiable de tenir cette promesse n'est pas de vérifier que deux implémentations se ressemblent — c'est d'**écrire le code une seule fois**.

`packages/offline-core` contient donc :

- la définition des 7 entités et de leurs champs autorisés ;
- la liste fermée des 6 états de synchronisation et la table des transitions permises ;
- la construction et la validation des opérations ;
- le moteur de synchronisation ;
- la politique de réessai ;
- la résolution des conflits ;
- le statut observable consommé par les deux interfaces.

Web et Mobile n'implémentent que deux choses : **un stockage** et **un transport**. Ces deux éléments sont injectés dans le moteur à sa construction. Le moteur ne sait pas sur quelle plateforme il tourne.

---

## 2. Flux d'une saisie hors connexion

```
1. L'utilisateur remplit un formulaire
        │
2. buildOperation()                    ← validation du contrat, AVANT tout envoi
   ├─ champs inconnus ?      → ContractError
   ├─ champ requis manquant ? → ContractError
   ├─ update sur entité scientifique ? → ContractError
   └─ update sans baseVersion ? → ContractError
        │
3. opération créée, état LOCAL_ONLY
   (identifiant UUID v4, utilisateur, appareil, horodatage)
        │
4. enqueue() → PENDING_SYNC
        │
5. écriture dans IndexedDB (Web) ou SQLite (Mobile)
        │
6. l'interface affiche : « N opérations en attente »
```

À aucun moment le réseau n'est sollicité. Fermer l'application ne perd rien : le stockage est transactionnel.

---

## 3. Flux d'une synchronisation

```
sync()
  │
  ├─ 1. lire les opérations en attente, triées par date de saisie
  │      (une saisie du matin partira avant une saisie de l'après-midi)
  │
  ├─ 2. pour chaque opération :
  │      PENDING_SYNC → SYNCING → envoi RPC sync_push
  │          │
  │          ├─ APPLIED     → SYNCED, version serveur enregistrée
  │          ├─ DUPLICATE   → SYNCED (déjà appliquée : aucun doublon écrit)
  │          ├─ CONFLICT    → CONFLICT, conflit consigné localement ET serveur
  │          └─ erreur      → SYNC_FAILED, tentatives++, backoff exponentiel
  │
  └─ 3. tirage : sync_pull(since) → mise à jour des enregistrements locaux
         et avancement du curseur
```

**Point essentiel** : une opération n'est `SYNCED` que si le serveur l'a **confirmée**. Jamais de succès optimiste. C'est ce qui garantit qu'une coupure ne se traduit jamais par une perte silencieuse.

---

## 4. Le moteur côté serveur : une seule RPC

Toute la logique d'application est dans `public.sync_push(jsonb)`. Aucune règle métier n'est dupliquée dans une couche applicative intermédiaire.

### SECURITY INVOKER — pas d'escalade de privilèges

```sql
create or replace function public.sync_push(p_operations jsonb)
returns jsonb
language plpgsql
security invoker        -- ← exécute avec les droits de l'appelant
set search_path = public, auth
```

Conséquence directe : **la RLS s'applique réellement**. Un utilisateur qui tenterait de pousser une opération sur un autre tenant ne verrait sa ligne ne pas correspondre à `current_tenant()` — l'insertion échouerait.

C'est vérifié par test : un utilisateur crée un enregistrement dans son propre tenant, jamais dans celui d'un autre, et aucun des deux ne voit les données de l'autre.

### Le contrat d'idempotence

```sql
select * into v_rec from public.sync_receipts where op_id = (v_op->>'op_id')::uuid;
if found then
  -- DUPLICATE : rien n'est réécrit
  continue;
end if;
```

Le journal `sync_receipts` a `op_id` en clé primaire. Une opération ne peut donc **structurellement** pas être appliquée deux fois.

### Le contrat de version

```sql
update public.agricultural_records t set ... , version = t.version + 1
 where t.id = v_id and t.tenant_id = v_tenant and t.version = v_base;
get diagnostics v_n = row_count;
if v_n = 0 then
  v_conflict := true;   -- aucune ligne touchée => divergence
end if;
```

Le `where ... version = v_base` est le cœur du contrôle de concurrence optimiste. Il ne sert à rien de lire la version puis de mettre à jour : la clause `where` rend l'opération atomique.

---

## 5. Immuabilité scientifique — trois verrous

| Niveau | Mécanisme | Ce qu'il empêche |
|---|---|---|
| Client | `buildOperation` lève `ContractError` | Une opération `update` sur mesure/géo n'est jamais construite |
| RPC | `sync_push` renvoie `REJECTED / SCIENTIFIC_IMMUTABLE` | Un client modifié ne peut pas contourner le contrat |
| Base | Déclencheur `forbid_scientific_overwrite` | Même un accès SQL direct ne peut pas modifier une mesure |

Le troisième verrou est le plus important : il protège la donnée **même si l'application est contournée**.

```sql
create trigger inspection_measurements_immutable
  before update or delete on public.inspection_measurements
  for each row execute function public.forbid_scientific_overwrite();
```

Une correction passe par une **nouvelle ligne** avec le même `revision_group` et un `revision_no` incrémenté. L'historique complet est préservé.

---

## 6. Gestion de la connectivité

Le Web et le Mobile ne détectent pas la connexion de la même façon.

| Plateforme | Mécanisme | Fiabilité |
|---|---|---|
| Web | `navigator.onLine` + événements `online`/`offline` | Bonne pour le réseau de l'interface, aveugle à la connectivité réelle |
| Web | Échec de requête → `SYNC_FAILED` puis réessai | La vraie source de vérité |
| Mobile | NetInfo (à brancher) + échec de requête | Idem |

**Choix d'architecture** : la connectivité *déclarée* ne sert qu'à déclencher une tentative. La connectivité *réelle* est déduite du succès ou de l'échec des requêtes. Un appareil qui affiche « en ligne » mais dont le réseau est mort produira des `SYNC_FAILED`, jamais des `SYNCED` erronés.

La gigue du backoff (±30 %) évite que plusieurs appareils d'un même village retentent simultanément sur un réseau étroit.

---

## 7. Gestion de l'espace local

| Risque | Mesure |
|---|---|
| Stockage saturé | `usage()` expose `navigator.storage.estimate()` côté Web, `page_count × page_size` côté Mobile |
| Croissance illimitée | Les opérations `SYNCED` anciennes sont purgeables ; l'interface expose les compteurs |
| Cache cartographique | Plafonné à 2 000 entrées / 30 jours dans Workbox (`expiration`) |
| Téléchargement sélectif | `OFFLINE_MANIFEST.areas.geospatial.maxBytes` = 80 Mo, `academia` = 40 Mo |

---

## 8. Décisions prises et leur justification

| Décision | Alternative écartée | Raison |
|---|---|---|
| Moteur pur, stockage injecté | Moteur spécifique par plateforme | Une seule implémentation des règles = cohérence garantie, pas espérée |
| RPC unique `sync_push` | Une route REST par entité | Une seule transaction, une seule implémentation des règles |
| RLS au niveau base | Filtrage dans la couche applicative | Une erreur applicative ne peut pas exposer des données |
| Append-only pour les mesures | Versionnement classique | Une mesure scientifique ne se « corrige » pas en écrasant : elle se révise |
| UUID v4 pour les opérations | Compteur local + identifiant d'appareil | Un compteur local seul peut entrer en collision entre appareils |
| Trois déclencheurs de synchro | Background Sync seul | Background Sync n'est pas disponible partout (Safari, mode privé) |
| Backoff avec gigue | Backoff fixe | Évite les tempêtes de reconnexion sur réseau rural |

---

## 9. Dette technique assumée

| Élément | Impact | Traitement prévu |
|---|---|---|
| `expo-sqlite` non branché | Stockage mobile testé avec `better-sqlite3` | Adaptation directe (SQL identique), à valider sur appareil |
| Upload de fichiers absent | `photo_refs` transporte des références, pas les fichiers | Implémentation Supabase Storage à ajouter |
| Tuiles cartographiques fictives | Chemin de téléchargement non exercé | Fournir un jeu de tuiles réel |
| Passerelle PostgREST partielle | Pas de `Range`, pas d'embedding | Non utilisé par l'application |
| Supabase non exécuté | Conformité reposant sur un stub fidèle | Rejouer sur projet Supabase réel avant production |

Ces éléments sont détaillés dans le README §8 et dans le rapport d'avancement.
