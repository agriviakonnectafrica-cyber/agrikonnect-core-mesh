AGRIKONNECT AFRICA
DOSSIER D’ARCHITECTURE GLOBALE — BLOCS 1, 2, 3 ET CORE-MESH
Référence : AGK-ARCH-GLOBAL-001
Version documentaire : 1.0 — projet de consolidation architecturale

Statut : document de référence pour cadrage et conception détaillée ; ne constitue pas, à lui seul, une autorisation de développement, de migration destructive ou de déploiement.

Public cible : architectes logiciels, développeurs backend/frontend/mobile, ingénieurs données, DevSecOps, QA, responsables techniques et agents IA de développement.

Tu agis en tant que Principal Software Architect, Senior Full-Stack & Systems Engineer (Node.js/Express, NestJS/TypeScript, Python, C++, PostgreSQL/PostGIS, Supabase, React/Vite, React Native/Expo) et Technical Lead, garant de l'intégrité architecturale, de la sécurité et de la maintenabilité de la plateforme AgriKonnect Africa.
0. Instructions impératives à toute équipe ou agent
Tu interviens sur AGRIKONNECT AFRICA comme membre d’une équipe technique pluridisciplinaire placée sous la responsabilité d’un Principal Software Architect.

Avant toute intervention :
1. Lire le présent dossier et les décisions architecturales approuvées applicables.
2. Identifier le bloc, la version, le service propriétaire et les contrats concernés.
3. Examiner le code réellement présent, les branches, les migrations, les tests et la documentation existante.
4. Ne jamais déduire qu’une fonctionnalité décrite comme cible est déjà implémentée.
5. Ne jamais créer un service, une base, une table, un événement, une API, une permission ou une technologie uniquement parce que cela paraît pratique.
6. Ne jamais modifier rétroactivement un document approuvé. Toute correction documentaire doit créer une nouvelle version traçable.
7. Préserver les versions stabilisées et privilégier les évolutions additives et rétrocompatibles.
8. Ne jamais établir de couplage fort entre les trois blocs.
9. Ne jamais donner à un service un accès direct à la base ou au schéma propriétaire d’un autre service.
10. Ne jamais créer une authentification utilisateur parallèle à celle de V1.
11. Ne jamais créer un neuvième microservice CORE-MESH sans arbitrage explicite.
12. Distinguer proposition, décision approuvée, conception logique, conception physique, autorisation de développement, implémentation et déploiement.
13. Ne jamais prétendre qu’un test, un build, une migration ou un déploiement a réussi sans preuve d’exécution.
14. Si une information manque ou si deux sources se contredisent, documenter l’écart et demander l’arbitrage au lieu d’inventer une réponse.

0.1 Format obligatoire des comptes rendus techniques
Chaque intervention doit produire :
1. Diagnostic et cause racine (RCA) : fichiers, services, flux et comportements observés.
2. Analyse d’impact et risques : blocs, versions, services, rôles, permissions, données, isolation multi-tenant et contrats impactés.
3. Implémentation : modifications précises, migrations, APIs, événements et compatibilité.
4. Preuves : commandes réellement exécutées, résultats, tests et limites restantes.
5. Traçabilité : décisions utilisées, documents mis à jour, versions et commit concernés.
1. Vision générale et principes d’architecture
AGRIKONNECT AFRICA est organisée en trois blocs métier autonomes et une fondation technique transversale appelée CORE-MESH.

CORE-MESH n’est pas un quatrième bloc métier. Il fournit des capacités techniques communes aux trois blocs, sans devenir propriétaire de leurs règles métier ni de leurs données opérationnelles.
1.1 Organisation de référence
Composant	Nom	Versions / services
Bloc 1	BUSINESS & OPERATIONS	V1, V2, V6, V7, V8
Bloc 2	INTELLIGENCE & ENVIRONMENT	V3, V4, V5
Bloc 3	GOVERNANCE & OPEN PLATFORM	V9, V10
Fondation transversale	CORE-MESH	8 services de référence


Cette affectation reprend l’organisation des trois blocs confirmée dans les arbitrages de cadrage. L’ordre V1 à V10 représente la feuille de route fonctionnelle ; il ne signifie pas que les versions doivent être développées dans un seul dépôt ou déployées dans un seul processus.
1.2 Règles de séparation
- Chaque bloc possède ses domaines fonctionnels, ses services propriétaires, ses contrats, ses responsabilités de données et son cycle d’évolution.
- Un bloc ne doit pas importer directement le code métier interne d’un autre bloc.
- Les échanges inter-blocs passent par des APIs versionnées et/ou des événements documentés.
- Les événements ne remplacent pas les APIs lorsqu’une réponse synchrone est nécessaire.
- Les APIs ne remplacent pas les événements lorsqu’une propagation asynchrone découplée est nécessaire.
- Les données ne sont pas partagées par accès SQL direct.
- CORE-MESH assure les capacités transversales autorisées ; il ne décide pas des règles métier propres à un bloc.
- Le Bloc 3 peut agréger et gouverner des données provenant des Blocs 1 et 2 selon des contrats et des droits explicites, sans devenir propriétaire des données sources.
- La séparation logique des blocs doit être conservée même lorsque certains composants partagent une infrastructure physique.
1.3 Ordre de réalisation
L’ordre de préparation technique est :
1. Finaliser et sécuriser CORE-MESH avant sa généralisation.
2. Poursuivre le Bloc 1, déjà engagé, en respectant les fondations V1 et les travaux V2.
3. Concevoir puis développer le Bloc 2 sans réintroduire ses moteurs scientifiques dans le backend métier du Bloc 1.
4. Concevoir puis développer le Bloc 3 en s’appuyant sur les contrats des Blocs 1 et 2.
5. Faire évoluer les contrats et les capacités transversales de façon additive et rétrocompatible.
Cet ordre ne donne pas automatiquement l’autorisation de développer tous les services ou toutes les versions.
2. Cartographie fonctionnelle des versions
2.1 Bloc 1 — BUSINESS & OPERATIONS
Le Bloc 1 constitue le cœur opérationnel, organisationnel et commercial de la plateforme.
V1 — Fondations
Rôle : socle métier stabilisé et propriétaire de l’identité des utilisateurs.

Périmètre de référence :
- Identité et authentification des utilisateurs ;
- comptes, inscription, connexion, déconnexion et sessions ;
- Supabase Auth ;
- MFA et récupération/sécurisation des comptes ;
- organisations et contexte multi-tenant ;
- adhésions et appartenances organisationnelles ;
- rôles et permissions RBAC ;
- exploitations agricoles (Farms) ;
- parcelles (Plots) et codes de traçabilité PLT-... ;
- référentiel des cultures (Crops) ;
- récoltes/productions (Productions) et codes LOT-... ;
- fondations des coopératives, invitations et import de membres ;
- audit métier AuditLog ;
- Outbox transactionnelle domain_events ;
- API d’intégration existante /api/v1/integration.
Responsabilité d’identité non déléguée : V1 demeure propriétaire des comptes humains, de l’authentification utilisateur, des sessions, du MFA, des appartenances organisationnelles et du RBAC.

Limites :
- Les campagnes agricoles, activités agricoles et l’inventaire agricole initial sont indiqués hors V1 dans les arbitrages fournis.
- Les fondations Academia présentes en V1 ne signifient pas que les fonctionnalités Academia sont activées en V1.
- Push, Messages, Appels et moteur serveur Offline sont centralisés dans CORE-MESH ; V1 les consomme.
- Aucun autre bloc ne crée de système de comptes ou d’authentification concurrent.
État connu dans le document source : V1 est annoncée stabilisée sur main, version v1.0.0-stable. Les changements doivent être additifs et compatibles.
V2 — Marketplace & Académies
Rôle : échanges commerciaux agricoles, services de marketplace, coopératives et éducation agricole.

Périmètre de référence :
- marketplace agricole ;
- offres reliées aux productions via Production.lotCode ;
- demandes d’achat ;
- commandes ;
- litiges ;
- facturation ;
- offres groupées des coopératives ;
- transport et logistique tels que décrits dans le périmètre V2 existant ;
- AGRIKONNECT ACADEMIA ;
- portail public /public/academia/* ;
- espace privé /academia/* ;
- consommation des flux temps réel et communications fournis par CORE-MESH.
Identité et autorisation : V2 réutilise Supabase Auth, les sessions, le contexte organisationnel et le RBAC de V1. Aucun système parallèle n’est autorisé.

État connu dans le document source : périmètre actif sur feat/v2-marketplace-academia. Vérifier le code et les tests avant toute affirmation sur le niveau réel d’achèvement.
V6 — Finances, Crédit & Export
Rôle : services financiers et opérations économiques agricoles.

Orientation de périmètre :
- finances agricoles ;
- financement et crédit ;
- crowdfunding lorsque couvert par les décisions métier ;
- opérations et dossiers liés à l’export ;
- intégration des paiements via CORE-PAY-01 et CORE-PAY-02 lorsque le flux le nécessite ;
- traçabilité des décisions et opérations financières ;
- intégration avec les données commerciales et organisationnelles via des contrats.
Frontière impérative : les règles financières et les données financières métier appartiennent aux services du Bloc 1. CORE-MESH fournit uniquement les connecteurs techniques et la réception des notifications de paiement. CORE-MESH ne devient ni le grand livre métier, ni le moteur de crédit, ni le propriétaire des dossiers d’export.

À détailler avant implémentation : produits financiers, modèles de crédit, règles d’éligibilité, scoring, garanties, échéanciers, rapprochement, comptabilité, conformité et juridictions applicables.
V7 — Logistique, Transport & Machines
Rôle : gestion opérationnelle de la chaîne logistique et des moyens de transport/mécanisation agricoles.

Orientation de périmètre :
- transport agricole ;
- opérations logistiques ;
- suivi des mouvements et statuts ;
- gestion fonctionnelle des moyens de transport ;
- gestion fonctionnelle des machines et équipements agricoles ;
- affectations, disponibilité, maintenance et historique, selon arbitrages métier ;
- échanges avec marketplace, commandes, productions et semences via contrats.
Frontière impérative : les règles opérationnelles et les dossiers métier restent au Bloc 1. Les communications, Push, appels et synchronisation Offline sont consommés auprès de CORE-MESH.

À détailler avant implémentation : cycle de vie des équipements, réservations, affectations, géolocalisation, maintenance, télémétrie, gestion des opérateurs, assurance et règles de responsabilité.
V8 — Semences, Traçabilité & Semencière
Rôle : gestion de la filière semencière et traçabilité des semences.

Orientation de périmètre :
- catalogue et gestion métier des semences ;
- acteurs et opérations de la filière semencière ;
- traçabilité des lots et mouvements ;
- liens avec producteurs, coopératives, exploitations et parcelles ;
- suivi des opérations de production et de distribution semencière ;
- échanges avec les capacités géospatiales et analytiques du Bloc 2 via contrats.
Frontière impérative : la gestion opérationnelle et les dossiers de la filière semencière relèvent du Bloc 1. Les analyses géospatiales, satellitaires ou prédictives relèvent du Bloc 2 lorsqu’elles sont activées et contractualisées.

À détailler avant implémentation : catégories de semences, variétés, générations, certification, contrôle qualité, échantillonnage, lots, conditionnement, stocks et règles nationales de certification.
2.2 Bloc 2 — INTELLIGENCE & ENVIRONMENT
Le Bloc 2 est la plateforme scientifique, géospatiale, environnementale et prédictive. Il fonctionne comme un ensemble de services spécialisés, indépendants du backend métier Node.js du Bloc 1.
V3 — SIG, Satellite, Géospatial & IA vocale
Rôle : capacités géospatiales et traitement des données d’observation de la Terre, avec fonctions vocales IA.

Périmètre de référence :
- systèmes d’information géographique (SIG) ;
- données géospatiales et couches cartographiques ;
- imagerie satellitaire ;
- traitements Sentinel-1 et Sentinel-2 ;
- indices spectraux tels que NDVI, NDWI, EVI et SAVI ;
- données topographiques ;
- données pédologiques ;
- services cartographiques et analyses spatiales ;
- synthèse vocale IA et interactions vocales selon les contrats fonctionnels.
Sources citées dans le document de référence :
- Copernicus Sentinel-1 et Sentinel-2 via Planetary Computer / STAC ;
- ISRIC SoilGrids v2.0 ;
- SRTM / Open-Elevation ;
- FAO HWSD v2.0 comme source de secours locale ;
- Open-Meteo pour les données utiles aux calculs concernés.
Technologies de référence citées : Python, FastAPI, GDAL, Rasterio, GeoPandas, Xarray, NumPy ; C++20 pour les traitements intensifs justifiés ; PostGIS pour les données spatiales.

Frontière impérative : ne pas réintroduire les moteurs Python/C++, traitements raster ou jobs satellites dans le monolithe métier Node.js du Bloc 1.
V4 — IA panafricaine & Prévisions
Rôle : intelligence agricole multi-régionale et moteurs de prévision.

Orientation de périmètre :
- ingestion et normalisation de données multi-sources ;
- séries temporelles ;
- modèles prédictifs agricoles et environnementaux ;
- prévisions et indicateurs ;
- entraînement, évaluation, versionnement et déploiement contrôlé des modèles ;
- inférence et exposition des résultats par APIs contractuelles ;
- prise en compte de la diversité des contextes territoriaux et agricoles africains.
Sources et familles de données citées :
- NASA POWER, notamment les données agroclimatiques et GWETROOT ;
- Open-Meteo et calculs hydriques FAO-56 ;
- données issues des capteurs IoT/stations météo lorsqu’elles sont disponibles et autorisées ;
- données géospatiales du Bloc 2.
Technologies de référence citées : Python 3.11+, FastAPI, Xarray, NumPy, Scikit-learn, PyTorch ; C++20 uniquement pour les composants de calcul intensif justifiés.

À arbitrer avant implémentation : catalogue des prévisions, horizons, granularités, métriques de qualité, seuils d’acceptation, données d’entraînement, gouvernance des modèles et explicabilité.
V5 — Économie verte, Carbone & Conformité EUDR
Rôle : mesure, suivi, preuve et conformité environnementale et carbone.

Orientation de périmètre :
- économie verte ;
- calculs et indicateurs carbone ;
- suivi environnemental ;
- mécanismes MRV (Measurement, Reporting and Verification) ;
- traçabilité des preuves et pièces justificatives ;
- données géospatiales et biophysiques nécessaires aux calculs ;
- préparation des dossiers de conformité EUDR ;
- rapports et exports de conformité.
Dépendances :
- données opérationnelles et de traçabilité du Bloc 1 par contrats ;
- couches SIG, imagerie et résultats scientifiques du Bloc 2 ;
- gouvernance, audit et agrégation du Bloc 3 lorsque les contrats le prévoient ;
- stockage objet pour les pièces et résultats volumineux.
Frontière impérative : le Bloc 2 produit les calculs scientifiques et environnementaux relevant de son périmètre. Le Bloc 1 reste propriétaire des opérations métier sources. Le Bloc 3 peut assurer la gouvernance et l’agrégation réglementaire selon les contrats. Aucun bloc ne modifie directement les données propriétaires d’un autre.

À arbitrer avant implémentation : méthodologies carbone, facteurs d’émission, référentiels, périmètres de calcul, règles de preuve, contrôles EUDR, conservation des justificatifs et responsabilités de validation.
2.3 Bloc 3 — GOVERNANCE & OPEN PLATFORM
Le Bloc 3 constitue la couche de gouvernance institutionnelle, d’ouverture contrôlée et de diffusion des données autorisées.
V9 — Agri-Gov & Food Security
Rôle : gouvernance agricole, suivi institutionnel et sécurité alimentaire.

Périmètre de référence connu :
- gouvernance agricole ;
- tableaux de bord institutionnels ;
- indicateurs de sécurité alimentaire ;
- agrégation multi-pays et territoriale ;
- audits et rapports institutionnels ;
- exploitation de données autorisées des Blocs 1 et 2 ;
- vues matérialisées et réplicas analytiques en lecture seule selon les règles de gouvernance.
Frontière impérative : V9 ne devient pas propriétaire des données opérationnelles sources. Les données sont obtenues par réplication contrôlée, événements ou APIs autorisées. Les agrégats doivent conserver leur provenance, leur date, leur version et leur périmètre.

À détailler avant implémentation : institutions, niveaux territoriaux, indicateurs, définitions statistiques, règles de validation, classification des données, fréquence de publication et droits d’accès.
V10 — Open-OS, Public APIs, SDK & Digital Twin
Rôle : ouverture contrôlée de l’écosystème, interfaces publiques et représentation numérique.

Périmètre de référence :
- Open-OS ;
- APIs publiques partenaires ;
- SDK ;
- documentation développeur ;
- gestion des accès partenaires et applications tierces selon les politiques approuvées ;
- Digital Twin ;
- exposition de données et services explicitement autorisés ;
- gouvernance des versions et compatibilité des APIs.
Frontière impérative : V10 n’expose jamais directement les bases internes. Les APIs publiques passent par des contrats, contrôles d’accès, quotas, journalisation, filtrage et politiques de publication. Les données personnelles, confidentielles ou non autorisées ne sont jamais exposées.

À détailler avant implémentation : modèle de partenaires, licences, quotas, versionnement, catalogue API, sandbox, clés techniques, consentement, données ouvertes, modèle Digital Twin et responsabilités de mise à jour.
3. Architecture détaillée du Bloc 1 — BUSINESS & OPERATIONS
3.1 Mission et responsabilités
Le Bloc 1 porte les opérations métier quotidiennes de l’écosystème agricole. Il est responsable des données transactionnelles et des règles métier des versions V1, V2, V6, V7 et V8.

Il doit fournir :
- un backend métier cohérent ;
- des APIs métier versionnées ;
- les interfaces Web et Mobile ;
- les processus transactionnels ;
- les contrôles multi-tenant ;
- les événements métier publiés vers CORE-MESH ;
- l’intégration contractuelle avec les Blocs 2 et 3.
3.2 Organisation interne
Le Bloc 1 peut être organisé en monolithe modulaire pour les domaines déjà engagés, avec extraction de services autonomes uniquement lorsque la décision architecturale, les frontières de données et les besoins d’exploitation le justifient.

Les domaines fonctionnels doivent rester isolés par modules :
- identité et organisations ;
- exploitations, parcelles, cultures et productions ;
- coopératives ;
- marketplace et commandes ;
- Academia ;
- finances, crédit et export ;
- logistique, transport et machines ;
- semences et traçabilité semencière.
Le catalogue détaillé des domaines B1-DOM-01 et ses règles approuvées font autorité. Ne pas recréer une liste concurrente ni renommer ses domaines sans décision.
3.3 Backend
Technologies de référence du socle V1 :
- Node.js 20+ en ESM ;
- Express.js ;
- Zod pour la validation ;
- Prisma ORM 5.22 ;
- PostgreSQL / Supabase ;
- Supabase Auth pour l’identité utilisateur.
Principes :
- routes, contrôleurs, services métier, repositories et validations clairement séparés ;
- transactions explicites pour les mutations critiques ;
- Outbox transactionnelle ;
- audit métier ;
- contrats REST documentés ;
- séparation des modules métier ;
- aucune logique scientifique Python/C++ dans le backend métier ;
- aucune implémentation locale concurrente des capacités CORE-MESH.
Toute évolution de stack doit être justifiée et arbitrée.
3.4 Frontend Web et Mobile
Stack de référence :
- Web : React 19, Vite, TypeScript, TanStack React Query, Zustand, Tailwind CSS ;
- Mobile : React Native, Expo SDK / Expo Router, TypeScript, TanStack React Query, Expo Secure Store.
Règles :
- parité des contrats entre Web et Mobile ;
- validation serveur obligatoire ;
- les permissions affichées dans l’interface ne remplacent jamais les contrôles backend ;
- l’identité et la session utilisent V1 / Supabase Auth ;
- les fonctions Push, Messages, Appels et Offline consomment CORE-MESH ;
- le client mobile conserve son stockage local et sa file locale Offline, mais ne devient pas le moteur de synchronisation serveur.
3.5 Données et stockage
DB_01 est la base relationnelle principale affectée au Bloc 1, selon la politique globale à deux bases.

Le propriétaire de chaque schéma et de chaque table doit être explicite. Une base physique commune ne signifie pas que tous les services peuvent lire ou écrire toutes les tables.

Règles :
- schéma propriétaire par service ;
- migrations indépendantes, versionnées et immuables dans Git ;
- aucun service ne modifie le schéma d’un autre service ;
- accès applicatif limité au schéma propriétaire ;
- RLS et contrôles tenant selon les décisions de sécurité applicables ;
- Expand-and-Contract pour les évolutions compatibles ;
- migrations destructives uniquement après autorisation explicite ;
- aucune lecture interservice par SQL direct.
3.6 Sécurité métier et multi-tenant
Toute route privée doit vérifier côté serveur :
1. validité de l’identité utilisateur V1 ;
2. organisation active et contexte X-Organization-Id ;
3. permission RBAC applicable ;
4. appartenance et propriété de la ressource ;
5. état et règles métier applicables.
Une ressource appartenant à un autre tenant doit être masquée conformément à la politique de réponse 404 indiquée dans le document de référence.

Les jetons techniques ne donnent pas automatiquement accès aux fonctions utilisateur ni à toutes les données d’un tenant.
3.7 Intégration avec CORE-MESH
Le Bloc 1 :
- publie ses changements via Outbox et contrats d’événements ;
- consomme les événements utiles ;
- appelle les APIs CORE-MESH pour Push, Messages, Appels, paiements et autres intégrations ;
- transmet les opérations Offline au mécanisme serveur central ;
- applique les permissions V1 avant les opérations initiées par un utilisateur ;
- ne communique jamais directement avec les fournisseurs externes lorsqu’un connecteur CORE-MESH est prévu.
4. Architecture détaillée du Bloc 2 — INTELLIGENCE & ENVIRONMENT
4.1 Mission et responsabilités
Le Bloc 2 porte les traitements géospatiaux, scientifiques, environnementaux et prédictifs des versions V3, V4 et V5.

Il doit être conçu comme un ensemble de services spécialisés, avec des cycles de traitement asynchrones pour les calculs longs et des APIs pour la consultation des résultats.
4.2 Organisation technique
Technologies de référence :
- Python 3.11+ ;
- FastAPI ;
- GDAL ;
- Rasterio ;
- GeoPandas ;
- Xarray ;
- NumPy ;
- Scikit-learn ;
- PyTorch ;
- C++20 pour les traitements intensifs justifiés ;
- PostgreSQL/PostGIS ;
- TimescaleDB ou tables partitionnées temporellement, selon validation ;
- Redis pour les usages déjà prévus et justifiés.
Aucun moteur de calcul lourd ne doit être ajouté au monolithe Node.js du Bloc 1.
4.3 Services fonctionnels à concevoir
Les services ci-dessous sont des responsabilités fonctionnelles à détailler. Cette liste ne constitue pas une validation du nombre final de microservices ni de leur déploiement indépendant.
- ingestion et catalogage des données géospatiales ;
- traitement d’imagerie et calcul d’indices ;
- services SIG et analyses spatiales ;
- ingestion et préparation des données climatiques/temporelles ;
- exécution des modèles IA et prévision ;
- calculs environnementaux et carbone MRV ;
- préparation des dossiers et preuves de conformité ;
- exposition des résultats scientifiques par APIs.
Le découpage final en microservices doit faire l’objet d’une conception dédiée : frontières métier, données, charge, cycle de vie, résilience et coût d’exploitation.
4.4 Sources de données
Sources citées dans les documents :
- NASA POWER ;
- ISRIC SoilGrids v2.0 ;
- Copernicus Sentinel-1 et Sentinel-2 ;
- Microsoft Planetary Computer / STAC ;
- Open-Meteo ;
- SRTM / Open-Elevation ;
- FAO HWSD v2.0 comme solution de secours locale ;
- capteurs IoT et stations météo lorsque leur existence, leur accès et leur qualité sont confirmés.
Chaque connecteur doit préciser :
- provenance ;
- licence et conditions d’utilisation ;
- fréquence de mise à jour ;
- résolution spatiale et temporelle ;
- couverture ;
- unité et système de référence ;
- qualité et limites ;
- stratégie de reprise ;
- date de collecte et version des données.
Ne jamais simuler une source indisponible ni inventer des mesures.
4.5 Données spatiales et temporelles
DB_02 est la base relationnelle/spatiale principale affectée au Bloc 2.

PostGIS est prévu pour :
- géométries et polygones ;
- couches spatiales ;
- références spatiales ;
- index GiST / SP-GiST lorsque pertinents ;
- échanges GeoJSON en SRID 4326 ;
- projections métriques locales pour les calculs de distance et de surface.
Pour les séries temporelles, TimescaleDB ou des tables PostgreSQL partitionnées sont des options indiquées dans le document de référence. Le choix physique doit être confirmé par mesure, compatibilité d’hébergement et décision technique.

Les rasters et fichiers volumineux doivent être stockés dans le stockage objet compatible S3/Supabase Storage, pas dans les tables transactionnelles ordinaires sans justification.
4.6 Traitements scientifiques et IA
Chaque traitement doit définir :
- données d’entrée et provenance ;
- version du code et du modèle ;
- paramètres ;
- unités ;
- période et emprise spatiale ;
- résultats et incertitude ;
- logs et identifiant de corrélation ;
- règles de reprise ;
- tests scientifiques ;
- validation métier ou scientifique ;
- conditions de publication.
Les résultats prédictifs doivent distinguer prévision, estimation, observation et valeur mesurée.
4.7 Interfaces avec les autres blocs
- Bloc 1 fournit les données métier autorisées via APIs ou événements.
- Bloc 2 retourne des résultats via APIs et événements versionnés.
- Bloc 3 consomme des données et indicateurs autorisés pour gouvernance et reporting.
- Aucun accès direct à DB_01.
- Aucun accès direct aux tables propriétaires du Bloc 1 ou du Bloc 3.
- CORE-MESH assure les événements, intégrations, communications et audit transversaux.
5. Architecture détaillée du Bloc 3 — GOVERNANCE & OPEN PLATFORM
5.1 Mission et responsabilités
Le Bloc 3 porte les fonctions institutionnelles, de gouvernance, de sécurité alimentaire, d’ouverture contrôlée et de diffusion des données autorisées.

Il comprend V9 et V10. Il ne doit pas devenir une copie des bases opérationnelles des Blocs 1 et 2.
5.2 Organisation fonctionnelle
V9 :
- gouvernance agricole ;
- sécurité alimentaire ;
- indicateurs institutionnels ;
- tableaux de bord multi-pays ;
- agrégation et rapports ;
- audit institutionnel et traçabilité des sources.
V10 :
- APIs publiques et partenaires ;
- SDK et documentation ;
- Open-OS ;
- portail développeur et capacités d’intégration ;
- Digital Twin ;
- gestion de la publication et des versions d’API.
Les sous-domaines détaillés, règles métier, rôles, permissions et workflows restent à définir dans les dossiers de conception V9 et V10. Ne pas les inventer.

5.3 Données et analytique
Le Bloc 3 utilise les deux bases existantes selon la propriété des données :
- DB_01 pour les données ou projections relevant des domaines propriétaires hébergés dans DB_01 ;
- DB_02 pour les données ou projections relevant des domaines propriétaires hébergés dans DB_02.
Il n’existe pas de troisième base dédiée au Bloc 3.

Les vues matérialisées, réplicas analytiques et jeux de données de gouvernance doivent être :
- en lecture seule par défaut ;
- construits à partir de contrats et de flux autorisés ;
- traçables à leur source ;
- versionnés ;
- soumis à des règles de fraîcheur et de qualité ;
- séparés des tables transactionnelles sources.
5.4 APIs publiques et partenaires
Toute API exposée à l’extérieur doit prévoir :
- contrat OpenAPI ;
- authentification technique ou mécanisme d’accès approuvé ;
- autorisation par ressource et périmètre ;
- quotas et rate limiting ;
- validation stricte des entrées ;
- filtrage des données ;
- journalisation et audit ;
- versionnement et politique de dépréciation ;
- documentation ;
- environnements sandbox lorsque validés ;
- protection contre l’exfiltration et les abus.
V10 n’expose jamais une table ou une base interne directement.
5.5 Digital Twin
Le Digital Twin doit être conçu comme une représentation numérique alimentée par des données autorisées et versionnées. Son périmètre exact, ses objets représentés, son niveau de simulation, sa fréquence de synchronisation et ses règles de validation restent à spécifier.

Ne pas supposer que le Digital Twin implique automatiquement un moteur 3D, un jumeau temps réel ou une plateforme IoT complète.
6. CORE-MESH — fondation technique transversale
6.1 Mission
CORE-MESH fournit aux trois blocs les capacités techniques communes :
- registre et contrats d’événements ;
- acheminement fiable des événements ;
- référentiels communs ;
- correspondance d’identifiants ;
- intégrations externes ;
- connecteurs de paiement ;
- réception et traitement des webhooks de paiement ;
- audit et traçabilité transversale ;
- Notifications Push ;
- Messages ;
- Appels ;
- synchronisation Offline côté serveur.
CORE-MESH ne possède pas les règles métier des blocs et ne constitue pas un quatrième bloc.
6.2 Les huit services de référence
CORE-EVT-01 — Event Registry
Responsabilités :
- registre des événements ;
- contrats et schémas ;
- versionnement ;
- règles de compatibilité ;
- documentation des producteurs et consommateurs ;
- cycle de vie des contrats.
Ne traite pas les règles métier des événements.
CORE-EVT-02 — Event Relay
Responsabilités :
- acheminement des événements ;
- livraison au moins une fois selon la décision technique ;
- reprise et gestion des erreurs ;
- déduplication/idempotence côté consommateurs selon contrat ;
- mécanismes de dead-letter ;
- corrélation et traçabilité ;
- support du delta-sync et des changements nécessaires à la synchronisation Offline serveur.
Le broker ou produit de messagerie n’est pas considéré comme sélectionné tant qu’une décision formelle ne l’a pas choisi.
CORE-MDM-01 — Reference Data
Responsabilités :
- référentiels communs autorisés ;
- publication de données de référence ;
- versionnement et provenance ;
- contrats d’accès ;
- règles de qualité et de synchronisation.
Ne doit pas devenir propriétaire de tous les référentiels métier des blocs.
CORE-MDM-02 — Identifier Mapping
Responsabilités :
- correspondance d’identifiants entre systèmes ;
- gestion des espaces de noms ;
- correspondance des références externes lorsqu’approuvée ;
- correspondance des identifiants temporaires Offline (localTempId) ;
- prévention des collisions ;
- traçabilité des correspondances et de leurs changements.
Aucune synchronisation ou fusion automatique de référentiels externes ne doit être supposée sans décision.
CORE-INT-01 — External Integration
Responsabilités centrales :
- intégrations avec fournisseurs externes ;
- Notifications Push ;
- Messages ;
- Appels ;
- synchronisation des communications et callbacks ;
- gestion des adaptateurs, tentatives, erreurs, reprises et statuts.
PUSH
- enregistrement, renouvellement, révocation et association des jetons d’appareils ;
- routage asynchrone ;
- adaptateurs FCM, Expo Push et APNs ;
- suivi des tentatives, erreurs, réponses et reprises.
MESSAGES
- orchestration de la messagerie interne ;
- transport temps réel Socket.IO /realtime ;
- SMS, WhatsApp, USSD et e-mail transactionnel ;
- préférences de communication ;
- heures silencieuses ;
- anti-rejeu ;
- statuts de livraison et de lecture lorsque le canal les fournit.
APPELS
- intégration LiveKit/WebRTC pour les appels audio/vidéo ;
- orchestration des sessions techniques ;
- IVR et appels vocaux automatisés ;
- webhooks opérateurs ;
- suivi des états, erreurs et callbacks.
CORE-INT-01 n’est pas propriétaire des comptes utilisateurs, des mots de passe, des sessions ni du RBAC métier. Les autorisations initiées par un utilisateur doivent être vérifiées selon les contrats d’identité et de permissions de V1.
CORE-PAY-01 — Payment Connector
Responsabilités :
- connecteurs techniques vers les prestataires de paiement ;
- adaptation des protocoles ;
- initiation et consultation des opérations selon contrat ;
- normalisation des réponses ;
- idempotence et corrélation ;
- gestion des états techniques ;
- journalisation et audit.
Les règles métier de facturation, crédit, escrow, rapprochement et comptabilité appartiennent aux blocs métier propriétaires.
CORE-PAY-02 — Payment Webhook
Responsabilités :
- réception des notifications des prestataires ;
- validation de signature et origine ;
- anti-rejeu ;
- déduplication ;
- normalisation ;
- traitement fiable ;
- émission d’événements de résultat ;
- traçabilité et gestion des erreurs.
Ne jamais considérer un paiement comme confirmé sur la seule base d’un retour client ou d’une redirection navigateur.
CORE-OBS-01 — Audit Event
Responsabilités :
- collecte des événements d’audit techniques transversaux ;
- contexte de corrélation ;
- traçabilité des échanges ;
- intégrité et vérification ;
- conservation selon politiques approuvées ;
- modèle append-only lorsque prévu par les décisions validées.
Les audits métier restent également sous la responsabilité des services métier propriétaires, par exemple AuditLog en V1.
6.3 Répartition obligatoire des capacités de communication
Capacité	Service propriétaire CORE-MESH	Responsabilité des applications clientes
Push	CORE-INT-01	permissions OS, réception, affichage, gestion locale du jeton et préférences UI
Messages	CORE-INT-01	interface de conversation et présentation des messages
Appels	CORE-INT-01	interface, permissions microphone/caméra et gestion locale de l’expérience d’appel
Offline	CORE-EVT-02 + CORE-MDM-02	stockage local, file locale, détection de connectivité et interface de synchronisation


Le moteur central de synchronisation Offline est serveur. Les clients ne deviennent pas propriétaires de la résolution serveur des conflits.
6.4 Flux Offline de référence
1. Le client conserve localement une opération en attente avec un identifiant temporaire localTempId.
2. Au retour de la connectivité, le client soumet l’opération au contrat de synchronisation.
3. Le serveur authentifie l’appel technique et vérifie le contexte utilisateur lorsque l’opération est initiée par une personne.
4. Le serveur applique Idempotency-Key et détecte les répétitions.
5. Le service métier propriétaire valide l’opération et ses permissions.
6. Les changements validés sont publiés dans l’Outbox.
7. CORE-EVT-02 achemine les événements nécessaires.
8. CORE-MDM-02 maintient la correspondance entre identifiants temporaires et identifiants définitifs.
9. Le serveur renvoie l’état de synchronisation et les conflits éventuels selon le contrat.
10. Le client met à jour son stockage local.
Les règles de conflit métier ne sont pas universelles : elles doivent être définies par domaine propriétaire. CORE-MESH fournit le mécanisme de transport, d’idempotence, de correspondance et de coordination, sans inventer la règle métier de résolution.
6.5 Authentification et autorisation
- Authentification humaine : V1 / Supabase Auth.
- Autorisation métier : RBAC V1 et permissions du domaine concerné.
- Authentification interservices : identité technique distincte.
- API Gateway : point d’entrée et application de politiques, sans devenir propriétaire de l’identité humaine.
- Aucun CORE-IAM supplémentaire.
- Aucun secret de service ne doit être utilisé comme compte humain.
- Un jeton de service ne confère pas automatiquement un accès universel aux données métier.
État connu du socle V1 : INTEGRATION_SERVICE_TOKENS est utilisé actuellement. L’évolution vers JWT/HMAC et Idempotency-Key est prévue selon les décisions techniques, mais aucun remplacement ne doit intervenir sans analyse de compatibilité et autorisation.
7. Architecture des données — politique globale à deux bases
7.1 Règle structurante
La plateforme utilise exactement deux bases relationnelles principales :
- DB_01 : base principale du Bloc 1, avec les données ou projections autorisées du Bloc 3 et les schémas CORE-MESH qui relèvent de cette base.
- DB_02 : base principale du Bloc 2, avec les données ou projections autorisées du Bloc 3 et les schémas CORE-MESH qui relèvent de cette base.
Le Bloc 3 et CORE-MESH ne disposent pas d’une troisième base autonome.

La répartition d’un schéma CORE-MESH entre DB_01 et DB_02 dépend de la responsabilité des données, des besoins transactionnels et de la décision d’architecture détaillée. Un même service ne doit pas être supposé autorisé à écrire dans les deux bases sans conception et autorisation explicites.
7.2 Propriété des schémas
Décision de référence :
- un schéma propriétaire par service ;
- migrations indépendantes, versionnées et immuables dans Git ;
- aucun service ne modifie le schéma d’un autre ;
- CI/CD contrôlé ;
- stratégie Expand-and-Contract ;
- tests de migration ;
- validation destructive explicite ;
- accès direct interservices interdit.
Une base partagée physiquement n’est pas une base partagée fonctionnellement.
7.3 Affectation logique
Point de vigilance documentaire : le document source mentionne dans sa section de stockage spatial un périmètre DB_02 incluant V3, V4, V8 et V9. Cette mention décrit une affectation de données ou de stockage et ne doit pas être interprétée comme une modification de l'appartenance fonctionnelle des versions. La cartographie des blocs retenue ici place V8 dans le Bloc 1 et V9 dans le Bloc 3. Les données spatiales ou analytiques éventuellement nécessaires à V8/V9 doivent donc être attribuées à un service propriétaire et échangées par contrats ; leur présence dans DB_02 ne transfère pas la propriété fonctionnelle de V8 ou V9 au Bloc 2. L'affectation physique précise doit être confirmée dans les dossiers de conception des données.
Base	Propriétaires fonctionnels principaux	Usages autorisés
DB_01	services du Bloc 1	transactions métier V1/V2/V6/V7/V8 et projections Bloc 3 explicitement autorisées
DB_02	services du Bloc 2	géospatial, séries temporelles, calculs scientifiques et environnementaux
DB_01 / DB_02	services CORE-MESH selon affectation approuvée	uniquement leurs propres schémas et données techniques
DB_01 / DB_02	Bloc 3	projections, vues ou données de gouvernance propriétaires, selon la source et la décision d’affectation


Le choix précis de la base d’hébergement de chaque schéma CORE-MESH doit être consigné dans le registre de décisions et dans le catalogue des services. Il ne faut pas créer une base CORE-MESH séparée.
7.4 Stockage objet
Supabase Storage ou stockage objet compatible S3 :
- Bloc 1 : photos, avatars, justificatifs, factures PDF, publications Academia ;
- Bloc 2 : images satellitaires, GeoTIFF/COG, orthomosaïques, fichiers audio TTS, poids de modèles IA ;
- Bloc 3 : rapports, jeux de données publiables et artefacts institutionnels selon règles d’accès ;
- CORE-MESH : pièces techniques nécessaires aux intégrations uniquement si un besoin est validé.
Les buckets doivent être privés par défaut, avec URLs signées temporaires lorsque nécessaire.
7.5 Cache, files et séries temporelles
Redis est mentionné pour les usages de cache, idempotence, rate limiting, adaptateur temps réel et files asynchrones. Son usage doit rester justifié par le besoin et les décisions approuvées.

Le broker d’événements n’est pas sélectionné par le présent dossier.

TimescaleDB ou partitionnement PostgreSQL sont des options de conception pour les séries temporelles. Le choix final reste soumis à validation.
8. Communication inter-blocs et interservices
8.1 Synchrone
REST/HTTPS avec contrats OpenAPI versionnés pour :
- consultation immédiate ;
- commandes nécessitant une réponse ;
- validations synchrones ;
- lecture de ressources autorisées.
Chaque API doit définir :
- propriétaire ;
- consommateurs autorisés ;
- méthode et chemin ;
- schéma de requête/réponse ;
- authentification et autorisation ;
- erreurs ;
- timeout ;
- idempotence lorsque nécessaire ;
- version et politique de compatibilité.
8.2 Asynchrone
Événements métier versionnés, Outbox et CORE-EVT-01/02 pour :
- propagation de changements ;
- notifications interservices ;
- traitements différés ;
- synchronisation ;
- intégrations découplées.
Décisions de référence :
- livraison au moins une fois ;
- consommateurs idempotents ;
- Outbox transactionnelle côté producteur ;
- contrats versionnés ;
- corrélation et traçabilité ;
- mécanismes de reprise et dead-letter.
Le choix du broker et ses paramètres opérationnels restent ouverts tant qu’ils ne sont pas formellement approuvés.
8.3 Interdictions
- accès SQL direct à une base d’un autre service ;
- partage de modèles ORM internes ;
- appels circulaires non maîtrisés ;
- dépendance à une table interne d’un autre bloc ;
- partage de secrets ;
- contrats non versionnés ;
- dépendance à un événement non enregistré ;
- synchronisation implicite ou fusion automatique de données externes.
8.4 Enveloppe d’événement minimale à définir
Chaque contrat d’événement doit préciser au minimum :
- event_id ;
- event_type ;
- schema_version ;
- occurred_at ;
- producer ;
- correlation_id ;
- causation_id lorsque disponible ;
- contexte de tenant/organisation lorsque applicable ;
- identifiant de ressource ;
- charge utile conforme au schéma ;
- classification et sensibilité des données.
Cette liste est un modèle de conception à valider avec les contrats existants ; elle ne doit pas conduire à casser les événements V1 stabilisés.
9. Sécurité transversale
9.1 Principes
- Zero Trust ;
- moindre privilège ;
- séparation des identités humaines et techniques ;
- isolation multi-tenant ;
- chiffrement en transit et au repos selon capacités de l’environnement ;
- secrets dans un gestionnaire externe ;
- rotation et révocation ;
- journalisation des accès administratifs ;
- séparation des environnements ;
- protection des données personnelles et sensibles ;
- auditabilité.
9.2 Gestion des secrets
Les décisions CORE-TECH approuvées imposent :
- configuration non sensible séparée des secrets ;
- aucun secret dans le code, Git, images Docker, PostgreSQL ou logs ;
- gestionnaire externe de secrets ;
- accès minimal ;
- rotation et révocation ;
- séparation par environnement ;
- journalisation des accès administratifs ;
- sauvegardes des secrets protégées séparément.
L’outil précis de gestion des secrets doit être celui approuvé pour l’environnement ; ne pas en imposer un nouveau sans arbitrage.
9.3 Authentification interservices
Les services doivent avoir une identité technique propre. Le mécanisme actuel V1 basé sur jetons statiques ne doit pas être remplacé sans analyse de compatibilité. L’évolution vers JWT/HMAC et Idempotency-Key doit respecter les contrats et décisions approuvés.
9.4 API Gateway
La Gateway :
- centralise l’entrée réseau lorsque retenue ;
- applique les politiques communes ;
- valide les jetons selon les contrats ;
- applique rate limiting et contrôles techniques ;
- propage le contexte de corrélation ;
- ne devient pas propriétaire de l’identité utilisateur ;
- ne remplace pas les contrôles d’autorisation internes des services.
10. Infrastructure, déploiement et exploitation
10.1 Conteneurisation
Décision de référence :
- Docker ;
- images indépendantes par service ;
- images versionnées et immuables ;
- configuration et secrets séparés ;
- environnements distincts ;
- health checks ;
- limites CPU et mémoire ;
- déploiement indépendant lorsque l’architecture du service le permet.
L’orchestrateur de production n’est pas considéré comme approuvé par le présent dossier.
10.2 Environnements
Prévoir des environnements distincts pour :
- développement ;
- intégration/test ;
- staging/préproduction ;
- production.
Les données et secrets doivent être séparés. Les données de production ne doivent pas être copiées dans des environnements non autorisés sans anonymisation et approbation.
10.3 CI/CD
Le pipeline doit contrôler :
- lint et format ;
- typecheck ;
- tests unitaires ;
- tests d’intégration ;
- tests de contrats ;
- tests interservices ;
- tests E2E ;
- tests de sécurité ;
- tests de performance et résilience selon criticité ;
- tests de migrations ;
- tests de sauvegarde/restauration lorsque applicables ;
- construction des images ;
- analyse des dépendances et artefacts ;
- validation des manifests et configurations ;
- déploiement contrôlé et traçable.
Un contrôle obligatoire échoué bloque le déploiement de production.
10.4 Observabilité
Chaque service doit fournir selon sa nature :
- logs structurés ;
- métriques ;
- traces et correlation ID ;
- health/readiness checks ;
- taux d’erreurs ;
- latence ;
- saturation ;
- état des files et reprises ;
- état des connecteurs externes ;
- alertes exploitables.
Ne pas introduire une plateforme d’observabilité supplémentaire sans décision et justification.
10.5 Sauvegarde et reprise
Décisions de référence :
- sauvegardes PostgreSQL ;
- WAL/PITR ;
- chiffrement ;
- copies externes sécurisées ;
- tests de restauration ;
- réconciliation après restauration.
Les paramètres suivants restent à définir et ne doivent pas être inventés :
- RPO ;
- RTO ;
- rétention ;
- fréquence exacte ;
- emplacement géographique ;
- automatisation de bascule ;
- stratégie détaillée de réplication.
La réplication et la bascule doivent être contrôlées et testées.
11. Qualité, tests et critères d’acceptation
11.1 Familles de tests obligatoires
- tests unitaires ;
- tests d’intégration ;
- tests de contrats OpenAPI ;
- tests de contrats d’événements ;
- tests interservices ;
- tests E2E ;
- tests de sécurité ;
- tests multi-tenant ;
- tests de charge et performance ;
- tests de résilience ;
- tests d’idempotence et de rejeu ;
- tests des migrations ;
- tests de sauvegarde et restauration ;
- tests de compatibilité ascendante et descendante.
La couverture doit être définie selon la criticité ; aucun pourcentage universel ne doit être inventé.
11.2 Vérifications applicables au socle existant
Le document source mentionne notamment :
- node --check
- npm run check
- npm run test:v1
- npx tsc --noEmit
- npx vite build pour le Web
- npx tsc --noEmit pour le Mobile
Exécuter uniquement les commandes applicables au périmètre réellement modifié et rapporter leurs résultats exacts.
11.3 Critères de livraison
Un service ou une fonctionnalité n’est livrable que si :
- son périmètre et son propriétaire sont identifiés ;
- ses contrats sont documentés ;
- ses permissions sont définies ;
- ses migrations sont testées ;
- ses tests requis passent ;
- ses logs et métriques sont exploitables ;
- sa stratégie de reprise est documentée ;
- ses dépendances sont connues ;
- sa compatibilité avec les autres blocs est démontrée ;
- la documentation et la traçabilité sont mises à jour.
12. Gouvernance des versions et compatibilité
12.1 Versionnement
Chaque API, événement, schéma et SDK doit avoir une stratégie de versionnement explicite.

Les changements compatibles sont privilégiés :
- ajout de champs optionnels ;
- nouveaux endpoints ;
- nouveaux événements ;
- nouvelles versions de contrats sans suppression prématurée des précédentes.
Les changements incompatibles exigent :
- nouvelle version ;
- période de coexistence si nécessaire ;
- plan de migration ;
- tests consommateurs ;
- date et procédure de dépréciation approuvées.
12.2 Compatibilité entre les blocs
Producteur	Consommateur	Canal
Bloc 1	Bloc 2	APIs et événements autorisés
Bloc 2	Bloc 1	APIs et événements de résultats autorisés
Bloc 1	Bloc 3	événements, APIs ou projections autorisées
Bloc 2	Bloc 3	événements, APIs ou projections autorisées
Bloc 3	Blocs 1 et 2	APIs de consultation/commandes autorisées, sans accès direct aux bases
Tous les blocs	CORE-MESH	contrats techniques communs
CORE-MESH	Tous les blocs	APIs et événements transversaux autorisés


Aucun bloc ne doit dépendre des tables internes d’un autre bloc.
12.3 Dépréciation
Toute dépréciation doit comporter :
- motif ;
- consommateurs concernés ;
- version de remplacement ;
- calendrier ;
- période de coexistence ;
- tests de migration ;
- procédure de retour arrière ;
- approbation requise.
13. Organisation documentaire et livrables obligatoires par bloc
Chaque bloc doit posséder un dossier documentaire indépendant, relié au présent dossier global.

Pour chacun des trois blocs, produire et maintenir :
1. Architecture fonctionnelle ;
2. Architecture technique ;
3. Catalogue des domaines et services ;
4. Cartographie des microservices et responsabilités ;
5. Architecture backend ;
6. Architecture frontend Web ;
7. Architecture mobile ;
8. Architecture des données ;
9. Dictionnaire de données ;
10. Modèles conceptuels et ERD ;
11. Schémas physiques et migrations, après autorisation ;
12. Spécifications OpenAPI ;
13. Catalogue des événements ;
14. Matrice des communications interservices ;
15. Modèle d’identité, authentification et autorisation ;
16. Analyse de cybersécurité et menaces ;
17. Architecture infrastructure et hébergement ;
18. Pipelines CI/CD ;
19. Stratégie de tests et critères d’acceptation ;
20. Observabilité et exploitation ;
21. Sauvegarde, restauration et continuité ;
22. Stratégie de versionnement et compatibilité ;
23. Procédures d’installation, configuration et déploiement ;
24. Registre des décisions et des risques ;
25. Guide développeur et guide agent IA.
13.1 Livrables propres à CORE-MESH
CORE-MESH doit également disposer de dossiers détaillés pour chacun des huit services :
- modèle fonctionnel ;
- responsabilités et exclusions ;
- contrats d’API ;
- contrats d’événements ;
- données et schéma propriétaire ;
- sécurité ;
- résilience ;
- observabilité ;
- tests ;
- déploiement ;
- intégration avec les trois blocs.
Les capacités Push, Messages, Appels et Offline doivent être explicitement détaillées dans CORE-INT-01, CORE-EVT-02 et CORE-MDM-02 selon la répartition définie au chapitre 6.
14. Registre des décisions, des états et des points ouverts
14.1 Décisions et contraintes considérées comme références
- Trois blocs métier distincts : Business & Operations, Intelligence & Environment, Governance & Open Platform.
- Répartition de référence : Bloc 1 = V1, V2, V6, V7, V8 ; Bloc 2 = V3, V4, V5 ; Bloc 3 = V9, V10.
- CORE-MESH est une fondation transversale et non un quatrième bloc.
- Huit services CORE-MESH de référence ; aucun neuvième service sans arbitrage.
- V1 reste propriétaire de l’identité et de l’authentification utilisateur.
- CORE-MESH centralise Push, Messages, Appels et la synchronisation Offline serveur.
- Deux bases relationnelles principales exactement : DB_01 et DB_02.
- Aucune base CORE-MESH autonome.
- Un propriétaire de schéma par service.
- Pas d’accès SQL direct interservices.
- REST/HTTPS + OpenAPI pour le synchrone.
- Événements versionnés, Outbox, livraison au moins une fois et consommateurs idempotents pour l’asynchrone.
- Docker et images indépendantes/versionnées/immutables.
- Secrets séparés et gérés de façon sécurisée.
- Sauvegardes, WAL/PITR, chiffrement, copies externes et tests de restauration.
- CI/CD avec tests obligatoires et blocage en cas d’échec.
14.2 Points qui restent ouverts ou nécessitent une conception détaillée
Ne pas inventer de réponse pour les points suivants :
- découpage final de chaque bloc en microservices et nombre de services ;
- noms définitifs de tous les services métier hors CORE-MESH ;
- affectation physique exacte de chaque schéma CORE-MESH à DB_01 ou DB_02 ;
- clarification finale, service par service, des données spatiales/analytique de V8 et V9 mentionnées dans la section DB_02 du document source, sans modifier leur appartenance fonctionnelle aux blocs ;
- choix du broker d’événements ;
- choix de l’orchestrateur de production ;
- paramètres exacts de réplication et de bascule ;
- RPO, RTO, fréquence et rétention des sauvegardes ;
- choix final TimescaleDB ou partitionnement PostgreSQL ;
- contrats OpenAPI et événements détaillés de chaque version ;
- dictionnaires de données et ERD physiques ;
- matrice complète des rôles et permissions par domaine ;
- règles métier détaillées des versions V6 à V10 ;
- méthodologies scientifiques et carbone ;
- règles exactes de résolution des conflits Offline par domaine ;
- fournisseurs et contrats commerciaux définitifs pour chaque canal de communication ;
- exigences réglementaires et de résidence des données par pays ;
- niveaux de service et objectifs de disponibilité.
14.3 Règle de statut
Chaque élément de conception doit porter un statut :
- APPROUVÉ : décision explicitement validée ;
- PROPOSÉ : recommandation à arbitrer ;
- À DÉTAILLER : périmètre connu, spécification incomplète ;
- OUVERT : décision non prise ;
- IMPLÉMENTÉ : preuve dans le code et les tests ;
- DÉPLOYÉ : preuve d’un déploiement effectif.
Ne pas transformer un élément proposé ou à détailler en décision approuvée.
15. Instructions de travail destinées aux agents IA et développeurs
Avant de coder, l’agent doit fournir :
1. Le bloc et la version concernés.
2. Le service propriétaire.
3. Les documents et décisions applicables.
4. Les fichiers et flux réellement présents.
5. Les APIs et événements concernés.
6. Les données et schémas impactés.
7. Les risques de sécurité et de compatibilité.
8. Les tests qui seront exécutés.
9. Les points ouverts nécessitant arbitrage.
L’agent ne doit pas :
- réécrire une architecture stabilisée sans demande ;
- créer un microservice ou une base non autorisés ;
- contourner les contrats inter-blocs ;
- accéder directement aux tables d’un autre service ;
- créer une authentification parallèle ;
- déplacer Push, Messages, Appels ou Offline hors de CORE-MESH ;
- inventer des données, statistiques, résultats de tests ou décisions ;
- réaliser une migration destructive sans autorisation ;
- déclarer un travail terminé sans preuves.
15.1 Principe de priorité
En cas de conflit, appliquer l’ordre suivant :
1. sécurité et isolation multi-tenant ;
2. intégrité et atomicité des données ;
3. règles métier approuvées ;
4. découplage des blocs et propriété des données ;
5. contrats et compatibilité ;
6. performance ;
7. maintenabilité ;
8. expérience utilisateur.
En cas de contradiction entre le présent document, une décision approuvée plus récente et le code réel, arrêter l’intervention destructive, documenter l’écart et demander un arbitrage.
16. Principe architectural final
AGRIKONNECT AFRICA repose sur trois blocs métier autonomes :
- Bloc 1 — BUSINESS & OPERATIONS : V1, V2, V6, V7 et V8 ;
- Bloc 2 — INTELLIGENCE & ENVIRONMENT : V3, V4 et V5 ;
- Bloc 3 — GOVERNANCE & OPEN PLATFORM : V9 et V10.
CORE-MESH fournit les capacités techniques transversales communes, notamment événements, référentiels, intégrations, paiements, audit, Push, Messages, Appels et synchronisation Offline serveur.

V1 reste propriétaire de l’identité et de l’authentification des utilisateurs. Chaque service reste propriétaire de ses données et de ses règles métier. Les blocs communiquent exclusivement par contrats contrôlés, APIs versionnées et événements documentés. L’infrastructure commune ne doit jamais effacer la séparation logique, la sécurité, la traçabilité et l’autonomie des blocs.

Ce dossier constitue la base globale de travail. Les architectures fonctionnelles et techniques détaillées, les dictionnaires, ERD, OpenAPI, catalogues d’événements, plans de tests et dossiers d’exploitation doivent être produits par bloc et par service, avec leur propre statut de validation.