/**
 * Prisma simulé en mémoire — pour tester les **services** de communication
 * (et pas seulement les fonctions pures) sans PostgreSQL.
 *
 * Il n'implémente que ce dont les services ont besoin : filtres scalaires,
 * opérateurs `in/gte/lte/lt/gt/startsWith/not`, filtres de listes
 * (`has/hasEvery/hasSome`), `OR`/`NOT`, filtres sur une relation to-one
 * déclarée, `orderBy`, `take/skip`, `select` (ignoré : on renvoie la ligne
 * complète) et incréments (`increment`).
 *
 * Les modèles simulés sont EXACTEMENT ceux de `prisma/schema.prisma` (schéma
 * de communication) : un test ne peut pas simuler une table V1 absente du
 * schéma — le double refuse, comme le vrai client n'aurait pas ce délégué.
 *
 * Volontairement simple : ce n'est **pas** un moteur SQL, seulement un double
 * de test permettant de vérifier les invariants (participants de messagerie,
 * préférences, annuaire de communication).
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Lecture du schéma à l'import (jamais recopiée à la main) :
 *  - `modeles` : délégués Prisma (camelCase) de TOUS les modèles du schéma ;
 *  - `sansDefaut` : modèles dont l'identifiant est `id String @id` **sans**
 *    `@default`. Pour ceux-là, le vrai Prisma refuse une création sans `id`
 *    (« Argument `id` is missing ») ; le double fait pareil, sinon il
 *    laisserait passer en test ce qui échouerait en production.
 */
const lireSchema = () => {
  const ici = dirname(fileURLToPath(import.meta.url));
  const schema = readFileSync(join(ici, '..', '..', 'prisma', 'schema.prisma'), 'utf8').replace(/\r\n/g, '\n');
  const modeles = [];
  const sansDefaut = new Set();
  for (const [, nom, corps] of schema.matchAll(/model (\w+) \{([\s\S]*?)\n\}/g)) {
    const delegue = nom[0].toLowerCase() + nom.slice(1);
    modeles.push(delegue);
    const id = corps.match(/^\s*id\s+(\S+)(.*)$/m);
    if (id && id[1] === 'String' && !id[2].includes('@default')) sansDefaut.add(delegue);
  }
  if (!modeles.length) throw new Error('fakePrisma : aucun modèle lu dans prisma/schema.prisma');
  return { modeles, sansDefaut };
};

const { modeles: MODELES_SCHEMA, sansDefaut: STRICT_ID_MODELS } = lireSchema();

/**
 * Valeurs par défaut du schéma que les services relisent après écriture (le
 * double doit les reproduire, sinon ils lisent des champs `undefined`).
 * `DYNAMIC_DEFAULTS` : défauts évalués à CHAQUE création (`@default(now())`),
 * qu'un objet statique figerait au chargement du module.
 */
const DYNAMIC_DEFAULTS = {
  commOutboxEvent: () => ({ occurredAt: new Date(), relayedAt: null }),
};

const DEFAULTS = {
  conversation: { status: 'OPEN' },
  message: { attachments: [], readBy: [] },
  notification: { channel: 'IN_APP', readAt: null },
  commDirectoryUser: { status: 'ACTIVE', phone: null, phoneVerifiedAt: null, emailVerified: false, avatarUrl: null },
  commDirectoryOrganization: { publicProfile: false, active: true },
  commDirectoryMembership: { permissions: [], status: 'ACTIVE' },
};

/**
 * Contraintes d'unicité réellement utilisées par les services pour éviter les
 * doublons (déduplication d'événements). Les `null` multiples restent permis,
 * comme en SQL.
 */
const UNIQUE_FIELDS = {
  notification: ['dedupeKey'],
  /*
   * `@@unique([key, scope])` (schema.prisma, modèle IdempotencyKey) : un
   * tableau désigne une contrainte COMPOSÉE. Sans elle, une clé rejouée
   * recréait une ligne au lieu de lever P2002, et le rejeu idempotent
   * (`Idempotent-Replayed`) ne pouvait pas être prouvé avec ce double.
   */
  idempotencyKey: [['key', 'scope']],
};

/**
 * Relations `include` minimales : sans elles, un service qui lit
 * `item.movements` recevrait `undefined` (le vrai Prisma les joint).
 */
const RELATIONS = {
  conversation: { messages: { model: 'message', fk: 'conversationId' } },
  /** Appels (calls.service.js `avecParticipants`). */
  callSession: { participants: { model: 'callParticipant', fk: 'callId' } },
  /**
   * Annuaire de communication (ports/directoryPort.js) : personne → adhésions
   * → organisation. La clé de la personne est `userId`, pas `id`.
   */
  commDirectoryUser: { memberships: { model: 'commDirectoryMembership', fk: 'userId', localKey: 'userId' } },
  commDirectoryMembership: {
    organization: { model: 'commDirectoryOrganization', fk: 'id', localKey: 'organizationId', toOne: true },
    user: { model: 'commDirectoryUser', fk: 'userId', localKey: 'userId', toOne: true },
  },
};

const clone = (value) => (value === undefined ? value : structuredClone(value));

const getPath = (row, path) => path.split('.').reduce((acc, key) => (acc == null ? acc : acc[key]), row);

const matchesScalar = (value, condition) => {
  if (condition === null) return value === null || value === undefined;
  if (typeof condition !== 'object' || condition instanceof Date) return value === condition;

  if ('equals' in condition && value !== condition.equals) return false;
  if ('in' in condition && !condition.in.includes(value)) return false;
  if ('notIn' in condition && condition.notIn.includes(value)) return false;
  if ('not' in condition && matchesScalar(value, condition.not)) return false;

  // Sémantique SQL : NULL ne satisfait aucun comparateur d'intervalle
  const comparable = value !== null && value !== undefined;
  if (('gte' in condition || 'lte' in condition || 'gt' in condition || 'lt' in condition) && !comparable) return false;

  if ('gte' in condition && !(value >= condition.gte)) return false;
  if ('lte' in condition && !(value <= condition.lte)) return false;
  if ('gt' in condition && !(value > condition.gt)) return false;
  if ('lt' in condition && !(value < condition.lt)) return false;

  if ('startsWith' in condition) {
    if (typeof value !== 'string' || !value.startsWith(condition.startsWith)) return false;
  }
  if ('contains' in condition) {
    const haystack = String(value ?? '').toLowerCase();
    if (!haystack.includes(String(condition.contains).toLowerCase())) return false;
  }

  // Filtres de listes (String[])
  if ('has' in condition && !(Array.isArray(value) && value.includes(condition.has))) return false;
  if ('hasEvery' in condition && !condition.hasEvery.every((v) => value?.includes(v))) return false;
  if ('hasSome' in condition && !condition.hasSome.some((v) => value?.includes(v))) return false;

  return true;
};

/**
 * `contexte` (`{ model, store }`) : permet de résoudre les filtres sur une
 * relation to-one DÉCLARÉE dans `RELATIONS` (`user: { status: 'ACTIVE' }`),
 * comme le ferait PostgreSQL via la jointure.
 */
const matches = (row, where, contexte = null) => {
  if (!where) return true;

  for (const [key, condition] of Object.entries(where)) {
    if (key === 'OR') {
      if (!condition.some((sub) => matches(row, sub, contexte))) return false;
      continue;
    }
    if (key === 'AND') {
      if (!condition.every((sub) => matches(row, sub, contexte))) return false;
      continue;
    }
    if (key === 'NOT') {
      if (Array.isArray(condition) ? condition.some((sub) => matches(row, sub, contexte)) : matches(row, condition, contexte)) return false;
      continue;
    }
    const relation = contexte ? RELATIONS[contexte.model]?.[key] : null;
    if (relation?.toOne && !(key in row) && condition && typeof condition === 'object' && !Array.isArray(condition)) {
      const cible = (contexte.store[relation.model] ?? []).find((c) => c[relation.fk] === row[relation.localKey ?? 'id']);
      if (!cible || !matches(cible, condition, { model: relation.model, store: contexte.store })) return false;
      continue;
    }
    /**
     * Filtre sur une relation NON déclarée dans `RELATIONS` : refusé.
     *
     * Sans cette garde, un tel filtre retombait dans la branche « clé composée »
     * ci-dessous et faisait silencieusement ne correspondre aucune ligne : les
     * tests passaient en ne vérifiant rien. Mieux vaut échouer bruyamment et
     * tester la requête contre une vraie base (recette e2e).
     *
     * La détection s'appuie sur la convention Prisma : une relation `foo`
     * s'accompagne du scalaire `fooId`.
     */
    if (!(key in row) && `${key}Id` in row && condition && typeof condition === 'object' && !Array.isArray(condition)) {
      throw new Error(
        `fakePrisma : le filtre relationnel « ${key}: { … } » n'est pas pris en charge. `
        + 'Il ferait silencieusement échouer la correspondance. Testez cette requête '
        + 'contre PostgreSQL (tests/e2e/).',
      );
    }

    // Clé composée (`orderId_authorOrgId: { orderId, authorOrgId }`) : ce n'est
    // pas un champ de la ligne, mais un groupe d'égalités.
    if (!(key in row) && condition && typeof condition === 'object' && !Array.isArray(condition)) {
      const operators = ['in', 'notIn', 'not', 'gte', 'lte', 'gt', 'lt', 'equals', 'startsWith', 'contains', 'has', 'hasEvery', 'hasSome'];
      const isCompound = !operators.some((operator) => operator in condition);
      if (isCompound && Object.values(condition).every((value) => typeof value !== 'object')) {
        const satisfied = Object.entries(condition).every(([field, value]) => matchesScalar(row[field], value));
        if (!satisfied) return false;
        continue;
      }
    }

    if (!matchesScalar(getPath(row, key), condition)) return false;
  }

  return true;
};

const applyOrder = (rows, orderBy) => {
  if (!orderBy) return rows;
  const clauses = Array.isArray(orderBy) ? orderBy : [orderBy];

  return [...rows].sort((a, b) => {
    for (const clause of clauses) {
      const [field, direction] = Object.entries(clause)[0];
      const av = getPath(a, field);
      const bv = getPath(b, field);
      if (av === bv) continue;
      const factor = direction === 'desc' ? -1 : 1;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      return (av > bv ? 1 : -1) * factor;
    }
    return 0;
  });
};

/** Applique `{ increment, decrement, push, set }` sur les champs de données. */
const applyData = (row, data = {}) => {
  const next = { ...row };
  for (const [key, value] of Object.entries(data)) {
    if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)) {
      if ('increment' in value) { next[key] = (next[key] ?? 0) + value.increment; continue; }
      if ('decrement' in value) { next[key] = (next[key] ?? 0) - value.decrement; continue; }
      if ('push' in value) { next[key] = [...(next[key] ?? []), ...(Array.isArray(value.push) ? value.push : [value.push])]; continue; }
      if ('set' in value) { next[key] = value.set; continue; }
    }
    next[key] = value;
  }
  return next;
};

export const createFakePrisma = (initial = {}) => {
  let counter = 0;
  const newId = (prefix) => `${prefix}_${Date.now().toString(36)}_${(counter += 1)}`;
  const inconnus = Object.keys(initial).filter((modele) => !MODELES_SCHEMA.includes(modele));
  if (inconnus.length) {
    throw new Error(
      `fakePrisma : modèle(s) absent(s) du schéma de communication : ${inconnus.join(', ')}. `
      + 'Aucune table V1 n’est accessible à ce service (annuaire : commDirectory*).',
    );
  }
  // Tous les modèles du schéma sont simulés (vides par défaut) : un service
  // n'atteint jamais la vraie base pendant un test.
  const store = {
    ...Object.fromEntries(MODELES_SCHEMA.map((modele) => [modele, []])),
    ...clone(initial),
  };

  /** Fabrique un délégué CRUD minimal pour une collection. */
  const delegate = (model) => {
    const rows = () => store[model];
    const ctx = { model, store };

    /** Jointures minimales (`include`) configurées dans `RELATIONS`. */
    const withIncludes = (row, include) => {
      if (!row || !include) return row;

      const relations = RELATIONS[model] ?? {};
      const out = { ...row };

      for (const key of Object.keys(include)) {
        const relation = relations[key];
        if (!relation) continue;
        const related = store[relation.model] ?? [];
        const localValue = relation.localKey ? row[relation.localKey] : row.id;
        // `where` d'une relation (mêmes filtres que `findMany`) et `include` IMBRIQUÉ
        // (`memberships: { include: { organization } }`) : comme le vrai Prisma.
        const option = include[key];
        const filtre = option && typeof option === 'object' && option.where ? option.where : null;
        const matched = related
          .filter((candidate) => candidate[relation.fk] === localValue)
          .filter((candidate) => !filtre || matches(candidate, filtre, { model: relation.model, store }))
          .map((candidate) => (option && typeof option === 'object' && (option.include || option.select)
            ? delegate(relation.model).joindre(candidate, option.include ?? option.select)
            : candidate));
        // Une relation to-one (`membership.organization`) rend l'objet, pas un
        // tableau : c'est la forme que le vrai Prisma renvoie.
        out[key] = relation.toOne ? (matched[0] ?? null) : matched;
      }

      return out;
    };

    return {
      /** Jointure réutilisée par les `include` imbriqués d'un autre modèle. */
      joindre: withIncludes,
      async create({ data, include }) {
        /*
         * Le vrai Prisma **refuse** une création sans identifiant quand le
         * modèle déclare `id String @id` sans `@default` (ex. une organisation
         * de l'annuaire) : il lève « Argument `id` is missing ». Un double qui
         * inventerait l'identifiant serait plus permissif que la base réelle.
         *
         * La liste est dérivée du schéma, pas recopiée à la main, pour qu'un
         * nouveau modèle sans `@default` soit couvert sans qu'on y pense.
         */
        if (STRICT_ID_MODELS.has(model) && (data?.id === undefined || data?.id === null)) {
          const erreur = new Error(
            `Argument \`id\` is missing (modèle ${model} : id String @id sans @default)`,
          );
          erreur.code = 'P2012';
          throw erreur;
        }
        for (const contrainte of UNIQUE_FIELDS[model] ?? []) {
          // Champ simple ou contrainte composée (tableau de champs), comme en SQL :
          // une valeur `null` dans la contrainte ne viole jamais l'unicité.
          const champs = Array.isArray(contrainte) ? contrainte : [contrainte];
          if (champs.some((champ) => data[champ] === null || data[champ] === undefined)) continue;
          if (rows().some((candidate) => champs.every((champ) => candidate[champ] === data[champ]))) {
            const error = new Error(`Contrainte d'unicité violée sur ${model}.${champs.join('+')}`);
            error.code = 'P2002';
            error.meta = { target: champs };
            throw error;
          }
        }

        // Écritures imbriquées (`parameters: { create: [...] }`) : on crée
        // l'enfant avec la clé étrangère du parent, comme le ferait Prisma.
        const nested = [];
        const scalarData = { ...data };
        for (const [key, value] of Object.entries(data)) {
          const relation = (RELATIONS[model] ?? {})[key];
          if (!relation) continue;
          const children = Array.isArray(value?.create) ? value.create : Array.isArray(value) ? value : null;
          if (!children) continue;
          nested.push([relation, children]);
          delete scalarData[key];
        }

        const row = {
          ...(DEFAULTS[model] ?? {}),
          ...(DYNAMIC_DEFAULTS[model] ? DYNAMIC_DEFAULTS[model]() : {}),
          id: scalarData.id ?? newId(model),
          createdAt: scalarData.createdAt ?? new Date(),
          updatedAt: scalarData.updatedAt ?? new Date(),
          ...applyData({}, scalarData),
        };
        rows().push(row);

        for (const [relation, children] of nested) {
          store[relation.model] = store[relation.model] ?? [];
          for (const child of children) {
            store[relation.model].push({ id: newId(relation.model), ...child, [relation.fk]: row.id });
          }
        }

        return withIncludes(row, include);
      },
      async createMany({ data }) {
        const items = Array.isArray(data) ? data : [data];
        for (const item of items) rows().push({ id: newId(model), ...item });
        return { count: items.length };
      },
      async findUnique({ where, include, select }) {
        const row = rows().find((candidate) => matches(candidate, where, ctx));
        return row ? withIncludes(row, include ?? select) : null;
      },
      async findFirst({ where, orderBy, include } = {}) {
        const filtered = applyOrder(rows().filter((row) => matches(row, where, ctx)), orderBy);
        return filtered[0] ? withIncludes(filtered[0], include) : null;
      },
      async findMany({ where, orderBy, take, skip, include, select } = {}) {
        let filtered = applyOrder(rows().filter((row) => matches(row, where, ctx)), orderBy);
        if (skip) filtered = filtered.slice(skip);
        if (take) filtered = filtered.slice(0, take);
        return filtered.map((row) => withIncludes(row, include ?? select));
      },
      async count({ where } = {}) {
        return rows().filter((row) => matches(row, where, ctx)).length;
      },
      async update({ where, data }) {
        const index = rows().findIndex((row) => matches(row, where, ctx));
        if (index === -1) {
          const error = new Error(`Enregistrement introuvable (${model})`);
          error.code = 'P2025';
          throw error;
        }
        rows()[index] = { ...applyData(rows()[index], data), updatedAt: new Date() };
        return { ...rows()[index] };
      },
      async updateMany({ where, data }) {
        let count = 0;
        store[model] = rows().map((row) => {
          if (!matches(row, where, ctx)) return row;
          count += 1;
          return { ...applyData(row, data), updatedAt: new Date() };
        });
        return { count };
      },
      async upsert({ where, create, update }) {
        const existing = rows().find((row) => matches(row, where, ctx));
        if (existing) return this.update({ where, data: update });
        return this.create({ data: create });
      },
      async delete({ where }) {
        const index = rows().findIndex((row) => matches(row, where, ctx));
        if (index === -1) throw new Error('P2025');
        const [removed] = rows().splice(index, 1);
        return removed;
      },
      async deleteMany({ where } = {}) {
        const before = rows().length;
        store[model] = rows().filter((row) => !matches(row, where, ctx));
        return { count: before - store[model].length };
      },
      async groupBy({ by, where, _avg, _max, _min, _sum }) {
        const groups = new Map();
        for (const row of rows().filter((r) => matches(r, where, ctx))) {
          const key = by.map((b) => row[b]).join('|');
          if (!groups.has(key)) {
            groups.set(key, {
              ...Object.fromEntries(by.map((b) => [b, row[b]])),
              _count: { _all: 0 },
              ...(_max ? { _max: {} } : {}),
              ...(_min ? { _min: {} } : {}),
              ...(_sum ? { _sum: {} } : {}),
              ...(_avg ? { _avg: {} } : {}),
            });
          }
          const group = groups.get(key);
          group._count._all += 1;
          for (const field of Object.keys(_max ?? {})) {
            const value = row[field];
            if (value === null || value === undefined) continue;
            group._max[field] = !group._max[field] || new Date(value) > new Date(group._max[field])
              ? value
              : group._max[field];
          }
          for (const field of Object.keys(_min ?? {})) {
            const value = row[field];
            if (value === null || value === undefined) continue;
            group._min[field] = !group._min[field] || new Date(value) < new Date(group._min[field])
              ? value
              : group._min[field];
          }
          for (const field of Object.keys(_sum ?? {})) {
            const value = Number(row[field]);
            if (!Number.isFinite(value)) continue;
            group._sum[field] = (group._sum[field] ?? 0) + value;
          }
          for (const field of Object.keys(_avg ?? {})) {
            const value = Number(row[field]);
            if (!Number.isFinite(value)) continue;
            group._avg[field] = group._avg[field] === undefined
              ? value
              : group._avg[field] + value / group._count._all;
          }
        }
        return [...groups.values()];
      },
      async aggregate({ where, _avg, _max, _min, _sum } = {}) {
        const filtered = rows().filter((row) => matches(row, where, ctx));
        const result = { _count: { _all: filtered.length } };
        if (_avg) {
          result._avg = {};
          for (const field of Object.keys(_avg)) {
            const values = filtered.map((r) => Number(r[field])).filter((v) => Number.isFinite(v));
            result._avg[field] = values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
          }
        }
        for (const [op, fields] of [['_max', _max], ['_min', _min], ['_sum', _sum]]) {
          if (!fields) continue;
          result[op] = {};
          for (const field of Object.keys(fields)) {
            const values = filtered
              .map((r) => r[field])
              .filter((v) => v !== null && v !== undefined);
            if (op === '_sum') {
              const numbers = values.map(Number).filter((v) => Number.isFinite(v));
              result[op][field] = numbers.length ? numbers.reduce((a, b) => a + b, 0) : null;
            } else if (op === '_max') {
              result[op][field] = values.length
                ? values.reduce((a, b) => (new Date(b) > new Date(a) ? b : a))
                : null;
            } else {
              result[op][field] = values.length
                ? values.reduce((a, b) => (new Date(b) < new Date(a) ? b : a))
                : null;
            }
          }
        }
        return result;
      },
    };
  };

  const models = Object.keys(store);
  const fake = { _store: store };

  for (const model of models) fake[model] = delegate(model);

  // Transactions : dans ce double de test, exécution directe (pas d'isolation).
  // Les deux formes de l'API Prisma sont supportées : tableau de promesses
  // (`$transaction([...])`) et fonction de rappel (`$transaction(async tx => …)`).
  fake.$transaction = async (arg) => (Array.isArray(arg) ? Promise.all(arg) : arg(fake));
  fake.$queryRaw = async (query) => {
    const sql = Array.isArray(query) ? query.join('?') : String(query);
    // JOBS-1 : verrou de transaction des tâches (l'ancien verrou de session reste reconnu).
    if (sql.includes('pg_try_advisory_xact_lock') || sql.includes('pg_try_advisory_lock')) return [{ locked: true }];
    if (sql.includes('pg_advisory_unlock')) return [{ unlocked: true }];
    return [];
  };
  /*
   * Verrous consultatifs transactionnels (`pg_advisory_xact_lock`, TX-2) :
   * sans objet dans ce double monoprocessus, exécuté sans concurrence réelle.
   * La sérialisation elle-même est prouvée sur PostgreSQL (e2e TX-2, TX-3).
   */
  fake.$executeRaw = async () => 0;
  fake.$disconnect = async () => {};
  fake.$connect = async () => {};

  return fake;
};

/**
 * Remplace les délégués du client Prisma réel par ceux du double, puis
 * restaure l'état initial. Permet de tester les services **sans** modifier
 * leur code (ils importent le singleton `prisma`).
 */
let activeRestore = null;

export const withFakePrisma = async (prisma, initial) => {
  // Filet de sécurité : si un test précédent n'a pas restauré le client (échec
  // avant le `finally`), on le fait ici. Sans cela, un double resté monté
  // contamine silencieusement les tests suivants.
  if (activeRestore) {
    try {
      activeRestore();
    } catch {
      /* la restauration précédente a déjà échoué : on remonte le nouveau double */
    }
    activeRestore = null;
  }

  const fake = createFakePrisma(initial);
  const originals = {};

  for (const key of Object.keys(fake)) {
    if (key === '_store') continue;
    // On remplace aussi $transaction / $disconnect : sinon les services
    // tenteraient une vraie connexion PostgreSQL.
    originals[key] = prisma[key];
    prisma[key] = fake[key];
  }

  const restore = () => {
    for (const [key, value] of Object.entries(originals)) prisma[key] = value;
    if (activeRestore === restore) activeRestore = null;
  };
  activeRestore = restore;

  return { fake, restore };
};
