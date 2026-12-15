# COMP-NUMEROTATION-001 — Numérotation unique des composants CORE-MESH

| Champ | Valeur |
|---|---|
| Date | 2026-12-15 |
| Directive | Stabilisation unifiée, point 3 : « INT-01 = COMP-06 partout » |
| Outil | `infra/scripts/renumeroter_comp_001.py` (contrôle à blanc par défaut, `--appliquer` pour écrire) |
| Production | BLOQUÉE jusqu'à validation écrite du fondateur |

## 1. Correspondance

| Composant | Numéro historique (contrats phases 2-4) | Numéro officiel |
|---|---|---|
| CORE-OBS (audit, observabilité) | COMP-06 | **COMP-01** |
| CORE-MDM (référentiels, correspondances) | COMP-04 | **COMP-02** |
| CORE-EVT (registre et relais d'événements) | COMP-01 / COMP-02 | **COMP-03** |
| CORE-PAY (connecteur et webhooks de paiement) | COMP-03 | **COMP-04** |
| CORE-COM (communication, hors ligne) | rattaché à CORE-INT-01 | **COMP-05** (`CORE-COM-01`) |
| CORE-INT (intégrations externes) | COMP-05 | **COMP-06** |

Le SDK (`packages/coremesh-sdk/src/topologie.ts`) portait déjà la numérotation officielle.
Une substitution aveugle aurait été fausse (COMP-05 historique = INT, officiel = COM) :
chaque remplacement est contextuel (fichier, texte exact, nombre d'occurrences vérifié).

## 2. Ce qui a changé

- **Contrats d'API** : `x-component` des 8 OpenAPI, document CORE-API-CONTRACTS-001 et son générateur `contracts/tools/api_model.py`, copie servie par CORE-OBS-01.
- **Conception physique (phase 2)** : 8 documents et le générateur `phase2/tools/model.py` ; `destination_service` (PAY-02) renvoie à COMP-03.
- **Addendum CORE-COM-ADD-01** : la communication devient le service `CORE-COM-01` (COMP-05). Producteur des 7 événements `comm.*`, `x-service-code` et titre de l'OpenAPI, ERD (décision D-COM-01 : rôles dédiés, isolé de `core_offline_sync`, DÉCIDÉ par le fondateur le 2026-12-15). Régénéré par `tools/generate_add_com_01.py`, vérifié par `tools/verify_add_com_01.py` (64/68 PASS, voir § 4).
- **Code CORE-COM** : producteur d'événements `core-com-01.communication` (ancien `core-int-01.communication`), schémas `backend/contracts/events/*` alignés, cibles du catalogue de domaines.
- **CORE-OBS-01** : périmètre des émetteurs étendu à `CORE-COM-01`.

## 3. Ce qui n'a PAS changé, volontairement

- **Migrations SQL scellées** (V001-V004 des services, migrations Prisma déjà journalisées, `CORE-COM-ADD-01/.../migrations/core-com/V00*`) : leurs commentaires gardent l'ancien libellé. Les réécrire changerait leur empreinte journalisée ; la règle « migrations additives uniquement » s'applique.
- **Manifestes de lots scellés** (`MANIFEST-LOT5..8.sha256`, `evidence/lots/MANIFEST-LOT0-1..4`) : ils prouvent ce qui a été livré à l'époque. Ils ne sont pas réécrits ; la table du § 5 donne l'empreinte avant / après de chaque fichier touché.
- **Manifeste vivant des contrats** `contracts/MANIFEST.sha256` : même liste de 162 fichiers, empreintes recalculées (10 changent, toutes listées au § 5).

## 4. Écarts de scellement des Lots 0 à 4 (constat, pas une régression)

Le vérificateur de l'addendum compare les manifestes des Lots 0 à 4. Ils divergent de l'état actuel parce que des lots ultérieurs (5 à 8, corrections R1) ont modifié des fichiers de test, d'infrastructure et du socle, et parce que cette session a corrigé `packages/core-common/src/config/vault.client.ts` (RCA jeton Vault) et renuméroté l'OpenAPI d'OBS. Ces écarts sont légitimes ; ils sont listés dans `contracts/CORE-COM-ADD-01/evidence/verification.json`.

## 5. Empreintes SHA-256 avant / après

### Renumérotation (outil)

| Fichier | Avant | Après |
|---|---|---|
| `contracts/CORE-API-CONTRACTS-001/openapi/core-evt-01.openapi.yaml` | `1e821c8c3674391976f3ba2704ddb12b906e98c5beeef335a5875c5edfc0cf83` | `18afe97ab695b87f8b7f68f4ef19b4dfeb3bad39d7e8926ea2c715b51989e9d4` |
| `contracts/CORE-API-CONTRACTS-001/openapi/core-evt-02.openapi.yaml` | `3131ac5fabab24e9a83c9d5a16046ddb663ed981dc72bd5fc35e826fcf6ae20b` | `d5bf3aa3ca991ce35fe0445abd74cdf597134a450651af14c905929f2223337e` |
| `contracts/CORE-API-CONTRACTS-001/openapi/core-pay-01.openapi.yaml` | `e5655f552951f30f50fa1ea809dcbe87380fb00ca8247472b6c98768c8d24833` | `8ba9fccb42c5a3f882c200ef7c7029976d7eb97c6cc976c987835198f5fb4ce5` |
| `contracts/CORE-API-CONTRACTS-001/openapi/core-mdm-01.openapi.yaml` | `0503b31d6b4895142648a763795b89ec9f111c28f9715ef18753d799082327f9` | `74bc3a844bf05e1715ca8217adcd126a4b689904d7a1dba9564af8d3dafdb93c` |
| `contracts/CORE-API-CONTRACTS-001/openapi/core-mdm-02.openapi.yaml` | `f4e435b6bd71f5ba3cd7df03abb387eb53af2649b7d69147d4b0dda8ce340cc3` | `db2ad200bd4746ab577bbf7c4c2d56711a3b46f1f50468ce0efdc9ffc18b2d81` |
| `contracts/CORE-API-CONTRACTS-001/openapi/core-int-01.openapi.yaml` | `a6829a8ae2bb986e78bb3dc33b16a6b3c41dca9cf74cf1cd40162d53dcba48ea` | `9261a35a6c8687358ad0b625608f7ff9063d335a06838c6637b1ae4ef1928251` |
| `contracts/CORE-API-CONTRACTS-001/openapi/core-obs-01.openapi.yaml` | `2f822c2446044fa338656e0af12b7de70b047dd8a28b214cd844f2e31d6e5dd3` | `e616c950853e5ab16a6f83a7fb0d8c42672cbb420ac9dfe0630473c151090c56` |
| `contracts/CORE-API-CONTRACTS-001/openapi/core-pay-02.openapi.yaml` | `4af5763c3f094255dae4da3bc1547e884c0d23336194012ecdf84914bb5fe8ae` | `2c2f8507838b86a671f1c8132698705c96b63d1d9041d23fd9cf0439e13713db` |
| `services/core-obs-01/core-obs-01.openapi.yaml` | `2f822c2446044fa338656e0af12b7de70b047dd8a28b214cd844f2e31d6e5dd3` | `e616c950853e5ab16a6f83a7fb0d8c42672cbb420ac9dfe0630473c151090c56` |
| `contracts/CORE-API-CONTRACTS-001/CORE-API-CONTRACTS-001.md` | `c2795db94458bbeac667571a064e98f02077b6164fc6040cfde64b15f93f9492` | `59cd0274a8591cb92c8e943c99bf8d2ab9ed444237db80985cf130a52b6c4b5d` |
| `contracts/tools/api_model.py` | `9a4e4f06d0b6390c22bb3439021a9fa52ceb8205ec282bd9043c19eb27779849` | `4999c2326481d6731239504612354848ced18b7f595252b07845c95d09219874` |
| `phase2/CORE-PHYSICAL-DESIGN-001/01-core-event-registry/CORE-PHYSICAL-DESIGN-001.md` | `0ba3b2936900fe55a805efa5c32780494ca357f46878e9ad45fbbd400d1b1af2` | `9c5eea4fcc1b4b9555664e1186f5caa75971afe563f14ace9b35d5b64f9dc727` |
| `phase2/CORE-PHYSICAL-DESIGN-001/02-core-event-relay/CORE-PHYSICAL-DESIGN-001.md` | `0fd5d3d20cc77040ab65774580ca55d58a8f161bc797dcb04dc04092d204c95c` | `347cee0cc197a2004f4d0a008d71c6390d81ee2b936e72048952fa1dcf7734b8` |
| `phase2/CORE-PHYSICAL-DESIGN-001/03-core-payment-connector/CORE-PHYSICAL-DESIGN-001.md` | `be4959c437c9a0564ac6b23675c596dab80c77a4a1ec6c001d5b517f6c3f95f3` | `fc3a10a9c1b2f220de5d343c2bb87d1ac8a701725ac5867ef0939c00746343e0` |
| `phase2/CORE-PHYSICAL-DESIGN-001/05-core-reference-data/CORE-PHYSICAL-DESIGN-001.md` | `9c5d653921ea54091faf43c5429228267e829eb1cdfffea059df5e498c8e3f0d` | `c0e6208184f71c7c311e70634c450d6cd96a43a38dc56e2e51fe886b49e07419` |
| `phase2/CORE-PHYSICAL-DESIGN-001/06-core-identifier-mapping/CORE-PHYSICAL-DESIGN-001.md` | `a5a9e7eec8094c372bfdd3228eb4c854be242e45c9a978f54f2d847f56eda1a6` | `9081b6ee7cd66265dbc4fc3321594b39725aff283c88555ef3377dcc461182d0` |
| `phase2/CORE-PHYSICAL-DESIGN-001/07-core-external-integration/CORE-PHYSICAL-DESIGN-001.md` | `bd31f6959c9f6f7bf3eacd208831f7ad6e1bc3afdc5ec88109fa309c7db00683` | `f4debb0b59b7903d9e39575a4a3fce9540a71478cb33eec695704996152e4b21` |
| `phase2/CORE-PHYSICAL-DESIGN-001/08-core-audit-event/CORE-PHYSICAL-DESIGN-001.md` | `e55bbb224f9e6ba0a11de3142f53becab1a8d51e42764fece71c7b813c644140` | `90b67c3d2d03b4782e2cf2422898d9614254b510a2ff2c78e23900b5611da647` |
| `phase2/CORE-PHYSICAL-DESIGN-001/04-core-payment-webhook/CORE-PHYSICAL-DESIGN-001.md` | `cf0e21d50ec80fa29f57a671d49739a3ba5ab35d268eb5cb6db9855f3f00274f` | `cc17a704e8fb2ee0eb4bb2b92c828abc8ebb79de5510c17e75dd81e0fcb59d4e` |
| `phase2/tools/model.py` | `1f80033da679a4a9267996a37a1ca28cbb1756d8301d30a917445eb77509d294` | `9a231ba6b2da7f57a18be7dd8cb94087b715092f24fe343b7a95417a11f74b3c` |
| `CORE-LOT8-PROGRESS-001.md` | `670827b68e1c4ee6c6553bc3123f756d2ca5a700e59a2cc7c3a027fe548cd557` | `8d7d7af8ec8e37c4565a6495d21b08eea80237b65cf49ccff2f2f03e39857575` |

### Addendum CORE-COM-ADD-01 (régénéré)

| Fichier | Avant | Après |
|---|---|---|
| `contracts/CORE-COM-ADD-01/CORE-API-CONTRACTS-ADD-COM-01/CORE-API-CONTRACTS-ADD-COM-01.md` | `b2d9cf0cfc8707edf53b4df8cd2e12e6e1e8253aa3a7899a7696c9cad7230c3c` | `7a96c4d0fa2c8cedb71b99b174cad58dd097cc60c17f13195d7a59d3de03a8c6` |
| `contracts/CORE-COM-ADD-01/CORE-API-CONTRACTS-ADD-COM-01/openapi/core-com-01.openapi.yaml` | `5e04113d589659207e6319de38e87acb932a3b4742228d1e2870438543e33561` | `d3a1d20aae2909fc509b2bc501c34094fdd1462ca5b9b1c92eb0371b3345e508` |
| `contracts/CORE-COM-ADD-01/CORE-ERD-001-ADD-COM-01/CORE-ERD-001-ADD-COM-01.md` | `25f01eb1fdd41efe63938618004bfb0418aef1d74400bb7340e6390db5705445` | `bd0f889c22a561ddd3c01dc3e71c75ebbbb12a33cef1008c3fc29b2d6c96ada1` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/CORE-EVENT-CONTRACTS-ADD-COM-01.md` | `8d2c13b5f1c8f13e49e8568b2f14b2fe30ab39d30feb11eba513e3b7cec71cf6` | `6d6f684f6eb30e94a0001e399add3df5bf266c3c927316bad4b082f48830bb30` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/event-catalog.json` | `09f5cdae58aef5eadff17a7e3ff98f2175bd6fe8131e2ab8f44619f5360ff79b` | `46c345f50f7c9e175603412a7aead1a18fbc0c60f6db06ac92964bff63f4f898` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/examples/comm.call.ended.v1.json` | `5815332fd41fd392cb10e5fa001d54d9b8af2f078e78d3f76c3c21164b1586bf` | `4a3c4d78b971e2d9f720abebb412e44df67f2891b26fcc3c9829bc803dccbebf` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/examples/comm.call.started.v1.json` | `3a356e0eb94ec328fc6957c8a78f6fef7be3b35f8802faa6b21e4f04e57da9b4` | `d99b0a78523828fca220eaa85cdf3cf3856bcf7d231a903006dd8d7f23f3f64c` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/examples/comm.conversation.opened.v1.json` | `3c83ceca2d8a2c468dc05a1ef2c8238640ef29c0735d351732a3accfc60a96d5` | `1cb6a48025759c2dd679b9156c5f2b2692e2168b3370118433d6f894a94c68ca` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/examples/comm.message.sent.v1.json` | `27218ae8a332266c66b8b68bfb4de66596b183145811e2af3f8e22c9a2b577b4` | `ff2854fd3a65bb5cbf537c761ac018a223aeac930cd8807bf7dd41e1dd43b156` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/examples/comm.notification.requested.v1.json` | `7bdfe4c0702cefed9e6c92483b752eac62ca28d99819352e02857d372fbd7f81` | `12405a23bb12c2e254d61b0b6dfc97cd82d644384479ca0113508c98c05ac0c2` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/examples/comm.push.dispatched.v1.json` | `cab6185d722faf7b63a944889101c73fccd0c9115acf72a4fb66e9dfccf1ee9c` | `a6fc1a2da59c77b687a46accb4809e5a3fa2bd81ef7abcd61ab51bb4142d21c5` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/examples/comm.status.published.v1.json` | `d1ec26169cdb9c11a9855a225f997804ea8a987311b8ea489570f20e72f5f91d` | `8d652f7a70f165a029ceae6d8622b8e4518f54cd46fe798bae737081a2a2da1b` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/schemas/event-catalog-add-com-01.schema.json` | `a75e52250b72cf4c9310ff17c2fbf8ef0d9b8b3326dd43bcfdc25090358c2070` | `a617855e144afceeeafef1e1650691dee6542b0f8094e60857819ccd1f16ec17` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/schemas/events/comm.call.ended.v1.schema.json` | `3f2a8939fb797053289dbe4fca1ad6dbd36b2cb7c0f639bc3d49f873462b8eeb` | `f254d7af2320babb7a0a9ba9f8349f4fcb5dcb5b8a6d61cbd00a861bcfeda36e` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/schemas/events/comm.call.started.v1.schema.json` | `219fb8c9681805dfb8084fb767239d20476b80c894d09d02624de4bc2785dd8a` | `94f67bd1564520439c3c73e42a015e8fc8eafeaa97fef29a4a5c5203b9f9dcb0` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/schemas/events/comm.conversation.opened.v1.schema.json` | `f1e1672f974cc55715a76cfbd27d59befc7d0200aeea123b9ccdd0ab740222b3` | `c8b89b1402f1cbbcb0889c8875b7543e7632f4e58bb14bc5bcf1b8aec47a3549` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/schemas/events/comm.message.sent.v1.schema.json` | `03a7f548e9e4e0d07e55e2997f2473bd06aaf0841fe8b53166c9df9b92df865f` | `87e260626fcbe0b4e60be1ba50a0cfb921552bd59f47826ffb25d5f6d37f0072` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/schemas/events/comm.notification.requested.v1.schema.json` | `043957b97274fe0ad6112de50cc5a6e272c675cc41818a0374cbca21c809cdf7` | `2dffee0305500d83ba891bf55fcaa625377a78fd8bb9d3e5d8e5728b789dad6b` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/schemas/events/comm.push.dispatched.v1.schema.json` | `764b53736b23a7bc16bc1e98386b45496a0072a7c8acdfe28592bad29b525b7c` | `2d2ad40cdfbbee3cdd0bbf6cd0f5ef1838f2ee52957c698c3c59bb93067a2a8b` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/schemas/events/comm.status.published.v1.schema.json` | `786ece8766ef55488544e9ccdd099f76efc34569a22e8fb4a673dd95f596081b` | `1d60b67e84eaa783b7208ab965aef591846c4678ba539674119927a7fc48affe` |
| `contracts/CORE-COM-ADD-01/CORE-EVENT-CONTRACTS-ADD-COM-01/tests/negative-cases.json` | `cda9665e4670d78971664aa52c779a3d16ac68d46ba72d22a8fa86b9cf5d74e4` | `019f627032373a8867965b6238777ed23c6bf0b19888ddc9381077b66bbbdcb6` |
| `contracts/CORE-COM-ADD-01/README.md` | `94a17d67ae0a87be63690319e155863c3ddbf5b2df48b06f2b5483a296375020` | `ff8e897611a3eac2777ca7905450effcc586b31cab8efda6d04375d9f2ce8374` |
| `contracts/CORE-COM-ADD-01/evidence/negative-results.json` | `c952748f9c92bd3dfda28f5b4ed52179f93af3beb7b1334d5da8276f07f2abc6` | `ef8a6ca1d283526466a7d2d76642c572e4102bc49f3b3834e6d79a085128fc70` |
| `contracts/CORE-COM-ADD-01/evidence/verification.json` | `b4d3bcc25d06e0e36dba9a7edae9665d7442543faaf65d85b0030ade08f5953c` | `66146f89e36f75d18d3ef69bc747f51865e1d188fee94427e48231bf7ff6111c` |
| `contracts/CORE-COM-ADD-01/tools/generate_add_com_01.py` | `8270c46bc581f006eb3cc0d70fa7f1a90c2375e5bec91c7b2357c8c49d7b44a1` | `768c009098a7e99c67170882428bbe2f77f3dc93754761dea999359de109d299` |
| `contracts/CORE-COM-ADD-01/tools/verify_add_com_01.py` | `ead69fc2ea792d19f866e55198501251b9675534a5b520b2896c04993a65bb96` | `b23a9652486460ee35ba3e538786a0c12196d5fa885f49a597a55ce8345d4f72` |
