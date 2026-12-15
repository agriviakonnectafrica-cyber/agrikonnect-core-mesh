# CAHIER DES CHARGES
## CORE MESH — OFFLINE-FIRST & SYNCHRONISATION WEB/MOBILE

**Projet :** AGRIKONNECT AFRICA  
**Version :** 1.1  
**Type :** Cahier des charges fonctionnel et technique complémentaire  
**Composant propriétaire :** AGRIKONNECT CORE MESH  
**Périmètre :** Application Web React et application Mobile React Native  
**Backend :** Supabase / PostgreSQL

---

## 1. PRÉSENTATION

Dans le cadre de l'évolution d'AGRIKONNECT AFRICA, le CORE MESH intégrera une infrastructure native de gestion du fonctionnement hors connexion (Offline-First).

Cette infrastructure sera directement développée au sein du CORE MESH, qui constitue déjà le système transversal de l'écosystème AGRIKONNECT AFRICA.

Elle ne constituera donc ni un système indépendant ni une architecture parallèle.

Son objectif sera de permettre aux applications Web et Mobile de poursuivre certaines opérations sans connexion Internet, tout en garantissant la conservation, la sécurité et la synchronisation des données.

## 2. OBJECTIFS

L'infrastructure devra :

- Permettre le fonctionnement hors connexion des fonctionnalités autorisées.
- Centraliser la gestion Offline dans CORE MESH.
- Assurer le stockage temporaire des données.
- Gérer les opérations en attente.
- Synchroniser les données au retour de la connexion.
- Garantir la cohérence des données entre Web, Mobile et backend.
- Détecter et traiter les conflits.
- Éviter les pertes et les duplications.
- Respecter les rôles, permissions et règles de sécurité existants.
- Réutiliser les services transversaux déjà disponibles dans CORE MESH.

## 3. POSITIONNEMENT ARCHITECTURAL

Le moteur Offline-First sera un composant interne du CORE MESH.

Il devra fonctionner en coordination avec les infrastructures existantes du système.

### 3.1 Composants internes concernés

Le CORE MESH devra intégrer ou orchestrer les responsabilités suivantes :

**A. Offline Engine**
- Gestion du mode hors connexion.
- Coordination des opérations locales.
- Détermination des fonctionnalités disponibles Offline.

**B. Synchronization Engine**
- Synchronisation des données locales avec le backend.
- Synchronisation des modifications descendantes.
- Gestion des tentatives et reprises.

**C. Queue Manager**
- Gestion des opérations en attente.
- Ordonnancement des opérations.
- Priorisation des synchronisations.

**D. Conflict Manager**
- Détection des modifications concurrentes.
- Gestion des versions.
- Résolution des conflits.
- Conservation des historiques nécessaires.

**E. Local Storage Manager**
- Gestion du stockage local Web.
- Gestion du stockage local Mobile.
- Gestion des quotas et du nettoyage contrôlé.

**F. Network State Manager**
- Détection de l'état de connexion.
- Détection du retour d'Internet.
- Déclenchement des événements de synchronisation.

**G. Data Consistency Manager**
- Contrôle de la cohérence des données.
- Vérification des opérations synchronisées.
- Prévention des duplications.

Ces composants ne devront pas nécessairement être développés comme des services indépendants. Leur organisation interne devra respecter l'architecture et les conventions déjà établies dans CORE MESH.

## 4. TECHNOLOGIES

### 4.1 Web
- React.
- Progressive Web App (PWA).
- Service Workers.
- Workbox.
- IndexedDB.
- Background Sync lorsque pris en charge.

### 4.2 Mobile
- React Native.
- SQLite.
- Stockage sécurisé des informations sensibles.
- Mécanisme de synchronisation en arrière-plan lorsque la plateforme le permet.

### 4.3 Backend
- Supabase.
- PostgreSQL.
- Supabase Auth.
- Supabase Storage.
- API et services backend existants.

Aucune introduction de MongoDB ne sera autorisée.

## 5. INTÉGRATION AVEC LES MODULES MÉTIERS

Tous les modules concernés devront utiliser les interfaces et services exposés par CORE MESH.

Modules concernés :

- Agriculture.
- Inspections des sols et sous-sols.
- SIG et géospatial.
- GEOINT.
- IoT et capteurs intelligents.
- Drones et télédétection.
- Coopératives.
- Academia.
- Rapports et analyses.
- Gestion des producteurs et exploitations.

Les modules métiers ne devront pas développer leur propre moteur de synchronisation parallèle.

Chaque module devra déclarer les opérations autorisées hors connexion et utiliser les mécanismes centralisés de CORE MESH.

## 6. FONCTIONNALITÉS HORS CONNEXION

### 6.1 Agriculture
- Enregistrement des activités agricoles.
- Création de fiches d'exploitation.
- Collecte d'observations.
- Enregistrement des données de terrain.

### 6.2 Inspections
- Création de missions.
- Enregistrement des mesures.
- Collecte des coordonnées GPS.
- Ajout de photos et observations.
- Conservation des résultats localement.

### 6.3 SIG et GEOINT
- Consultation des cartes préchargées.
- Consultation des couches géographiques téléchargées.
- Collecte de points GPS.
- Enregistrement des observations géolocalisées.

### 6.4 IoT et drones
- Conservation des mesures reçues.
- Enregistrement des observations techniques.
- Préparation de missions.
- Synchronisation ultérieure des données.

### 6.5 Academia
- Consultation des documents téléchargés.
- Préparation de notes et travaux.
- Conservation des modifications autorisées.

### 6.6 Rapports
- Création de rapports.
- Consultation des rapports disponibles localement.
- Export lorsque les ressources nécessaires sont disponibles.
- Synchronisation avec le backend.

Les fonctionnalités nécessitant des services distants, notamment certaines analyses IA et les traitements satellitaires, devront afficher clairement leur indisponibilité hors connexion.

## 7. SYSTÈME DE SYNCHRONISATION

CORE MESH devra gérer un mécanisme centralisé de synchronisation bidirectionnelle.

### 7.1 Synchronisation montante
Transmission des opérations créées ou modifiées localement vers Supabase.

### 7.2 Synchronisation descendante
Récupération des modifications autorisées depuis le backend vers les appareils.

### 7.3 États des opérations

Chaque opération devra disposer d'un identifiant unique et d'un statut :

- LOCAL_ONLY.
- PENDING_SYNC.
- SYNCING.
- SYNCED.
- SYNC_FAILED.
- CONFLICT.

### 7.4 Règles
- Synchronisation automatique au retour de la connexion.
- Possibilité de synchronisation manuelle.
- Reprise après interruption.
- Vérification des réponses serveur.
- Prévention des doublons par identifiants et mécanismes d'idempotence.
- Journalisation des erreurs.

## 8. GESTION DES CONFLITS

Le Conflict Manager de CORE MESH devra :

- Identifier les modifications concurrentes.
- Identifier l'utilisateur et l'appareil à l'origine de chaque modification.
- Comparer les versions des données.
- Appliquer les règles de résolution adaptées au type de donnée.
- Permettre une intervention humaine lorsque nécessaire.

Les données scientifiques, les mesures de terrain et les informations géospatiales ne devront jamais être écrasées silencieusement.

Les horodatages des appareils ne devront pas être considérés seuls comme une preuve fiable de l'ordre des modifications.

## 9. SÉCURITÉ

L'infrastructure Offline devra respecter les politiques de sécurité globales d'AGRIKONNECT AFRICA.

Exigences :

- Protection des données locales.
- Chiffrement des données sensibles lorsque nécessaire.
- Respect des rôles et permissions.
- Gestion sécurisée des sessions.
- Contrôle des autorisations côté serveur lors de la synchronisation.
- Protection contre les modifications non autorisées.
- Gestion des révocations d'accès.
- Nettoyage sécurisé des données locales selon les politiques applicables.

Le stockage local ne devra jamais être considéré comme une source d'autorisation indépendante du backend.

## 10. INTERFACE UTILISATEUR

Les applications Web et Mobile devront afficher :

- État de la connexion.
- Mode Online ou Offline.
- Nombre d'opérations en attente.
- Nombre d'opérations synchronisées.
- Erreurs de synchronisation.
- Dernière date de synchronisation.
- Possibilité de lancer une synchronisation manuelle.

Les composants visuels devront respecter les systèmes d'interface existants sur Web et Mobile.

## 11. TESTS ET VALIDATION

Les tests devront vérifier :

1. Le fonctionnement Web hors connexion.
2. Le fonctionnement Mobile hors connexion.
3. La conservation des données après fermeture.
4. La reprise après interruption.
5. La synchronisation automatique.
6. La synchronisation manuelle.
7. La gestion des conflits entre appareils.
8. La prévention des doublons.
9. La sécurité des données locales.
10. La cohérence avec Supabase.
11. Le respect des permissions.
12. La compatibilité avec les navigateurs et appareils ciblés.

## 12. CRITÈRES DE RÉCEPTION

L'infrastructure sera considérée comme validée lorsque :

- Le fonctionnement Offline sera opérationnel sur Web et Mobile.
- CORE MESH centralisera les mécanismes Offline.
- Les modules métiers utiliseront les interfaces communes.
- Les données locales seront conservées correctement.
- Les synchronisations seront fiables.
- Les conflits seront détectés et traités.
- Les opérations ne seront pas dupliquées.
- Les règles de sécurité seront respectées.
- La cohérence des données sera garantie avec Supabase/PostgreSQL.

## 13. PRINCIPES ARCHITECTURAUX NON NÉGOCIABLES

1. Le moteur Offline appartient exclusivement à l'architecture CORE MESH.
2. Aucun moteur Offline indépendant ne sera créé dans les modules métiers.
3. Les applications Web et Mobile utiliseront les mêmes contrats de données et règles métier.
4. Les différences de stockage local entre Web et Mobile seront prises en charge par des adaptateurs compatibles avec CORE MESH.
5. Supabase/PostgreSQL restera le backend central de référence.
6. Les données locales seront considérées comme des données en attente de validation serveur.
7. Les services transversaux existants devront être audités avant toute création de composants supplémentaires.
8. L'intégration devra respecter l'architecture, les conventions et les mécanismes de sécurité déjà présents dans le projet.

---

**FIN DU CAHIER DES CHARGES**

Document complémentaire à l'architecture globale d'AGRIKONNECT AFRICA. Il s'intègre au CORE MESH et ne constitue pas un nouveau CDC technique numéroté.