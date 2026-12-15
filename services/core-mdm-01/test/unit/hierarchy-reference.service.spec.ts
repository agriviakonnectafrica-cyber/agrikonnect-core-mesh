import { PoolClient } from 'pg';
import { ReferenceItemService } from '../../src/item/reference-item.service';
import { ReferenceItemRow } from '../../src/domain/reference.types';
import { DomainError } from '@agrikonnect/core-common';

/**
 * Tests de la logique de hiérarchie MDM-01-D07 sans base : le repository est
 * simulé UNIQUEMENT pour les données (le comportement testé est celui du
 * service), tandis que les tests d'intégration rejouent les mêmes scénarios
 * contre PostgreSQL réel avec ses triggers.
 */
interface FakeItems {
  [id: string]: { id: string; parent: string | null; version: string; domain: string };
}

function serviceWith(items: FakeItems, maxDepth: number) {
  const rows = items;
  const repository = {
    getItem: async (id: string) => {
      const item = rows[id];
      if (!item) return null;
      return { id: item.id, parent_item_id: item.parent, reference_version_id: item.version, domain_id: item.domain } as ReferenceItemRow;
    }
  };
  const policy = {
    hierarchyMaxDepth: maxDepth,
    paginationDefaults: { defaultLimit: 50, maxLimit: 200 },
    assertAttributesAttributes: () => undefined,
    assertVersionDraftForItems: () => undefined
  };
  const db = {} as unknown as never;
  const idempotency = { execute: async (input: { work: (client: PoolClient) => Promise<unknown> }) => ({ value: await input.work({} as PoolClient), replayed: false, status: 201 }) };
  const events = { itemChanged: async () => undefined };
  const audit = { itemChanged: async () => undefined };
  const service = new ReferenceItemService(
    db, repository as never, policy as never, idempotency as never, events as never, audit as never
  );
  const call = (service as unknown as {
    assertHierarchy: (client: PoolClient, domainId: string, versionId: string, parentItemId: string | null, selfId: string | null, ancestors: string[]) => Promise<void>;
  }).assertHierarchy.bind(service);
  return call;
}

const VERSION_A = '018f0000-0000-7000-8000-000000000001';
const VERSION_B = '018f0000-0000-7000-8000-000000000002';
const DOMAIN = '018f0000-0000-7000-8000-00000000000d';

describe('Hiérarchie de référence — MDM-01-D07', () => {
  it('accepte un parent valide de la même version', async () => {
    const assertHierarchy = serviceWith({
      parent: { id: 'parent', parent: null, version: VERSION_A, domain: DOMAIN }
    }, 32);
    await expect(assertHierarchy({} as PoolClient, DOMAIN, VERSION_A, 'parent', 'child', [])).resolves.toBeUndefined();
  });

  it('accepte un item racine (sans parent)', async () => {
    const assertHierarchy = serviceWith({}, 32);
    await expect(assertHierarchy({} as PoolClient, DOMAIN, VERSION_A, null, null, [])).resolves.toBeUndefined();
  });

  it('rejette un item parent d\'une autre version', async () => {
    const assertHierarchy = serviceWith({
      parent: { id: 'parent', parent: null, version: VERSION_B, domain: DOMAIN }
    }, 32);
    await expect(assertHierarchy({} as PoolClient, DOMAIN, VERSION_A, 'parent', 'child', []))
      .rejects.toMatchObject({ code: 'HIERARCHY_PARENT_INVALID' });
  });

  it('rejette un item parent d\'un autre domaine', async () => {
    const assertHierarchy = serviceWith({
      parent: { id: 'parent', parent: null, version: VERSION_A, domain: '018f0000-0000-7000-8000-0000000000ff' }
    }, 32);
    await expect(assertHierarchy({} as PoolClient, DOMAIN, VERSION_A, 'parent', 'child', []))
      .rejects.toMatchObject({ code: 'HIERARCHY_PARENT_INVALID' });
  });

  it('rejette un item directement son propre parent', async () => {
    const assertHierarchy = serviceWith({
      self: { id: 'self', parent: null, version: VERSION_A, domain: DOMAIN }
    }, 32);
    await expect(assertHierarchy({} as PoolClient, DOMAIN, VERSION_A, 'self', 'self', []))
      .rejects.toMatchObject({ code: 'HIERARCHY_CYCLE' });
  });

  it('rejette un cycle indirect A → B → A', async () => {
    const assertHierarchy = serviceWith({
      a: { id: 'a', parent: 'b', version: VERSION_A, domain: DOMAIN },
      b: { id: 'b', parent: 'c', version: VERSION_A, domain: DOMAIN },
      c: { id: 'c', parent: 'a', version: VERSION_A, domain: DOMAIN }
    }, 32);
    await expect(assertHierarchy({} as PoolClient, DOMAIN, VERSION_A, 'a', 'c', []))
      .rejects.toMatchObject({ code: 'HIERARCHY_CYCLE' });
  });

  it('rejette un cycle annoncé dans la chaîne des ancêtres fournie par l\'appelant', async () => {
    const assertHierarchy = serviceWith({
      parent: { id: 'parent', parent: null, version: VERSION_A, domain: DOMAIN }
    }, 32);
    await expect(assertHierarchy({} as PoolClient, DOMAIN, VERSION_A, 'parent', 'child', ['parent']))
      .rejects.toMatchObject({ code: 'HIERARCHY_CYCLE' });
  });

  it('applique la profondeur maximale CONFIGURÉE (32 par défaut du catalogue)', async () => {
    const chain: FakeItems = {};
    for (let index = 0; index < 40; index += 1) {
      chain[`n${index}`] = { id: `n${index}`, parent: index === 0 ? null : `n${index - 1}`, version: VERSION_A, domain: DOMAIN };
    }
    const assertDeep = serviceWith(chain, 32);
    // Profondeur du parent 31 (chaîne de 32 nœuds) : accepté à la limite exacte.
    await expect(assertDeep({} as PoolClient, DOMAIN, VERSION_A, 'n30', 'new-node', [])).resolves.toBeUndefined();
    // Profondeur 32 (chaîne de 33 nœuds) : refusé.
    await expect(assertDeep({} as PoolClient, DOMAIN, VERSION_A, 'n32', 'new-node', []))
      .rejects.toMatchObject({ code: 'HIERARCHY_DEPTH_EXCEEDED' });
  });

  it('la limite de profondeur suit la configuration externe et non une constante du code', async () => {
    const chain: FakeItems = {};
    for (let index = 0; index < 10; index += 1) {
      chain[`n${index}`] = { id: `n${index}`, parent: index === 0 ? null : `n${index - 1}`, version: VERSION_A, domain: DOMAIN };
    }
    const shallow = serviceWith(chain, 4);
    await expect(shallow({} as PoolClient, DOMAIN, VERSION_A, 'n3', 'x', []))
      .rejects.toMatchObject({ code: 'HIERARCHY_DEPTH_EXCEEDED' });
    const deep = serviceWith(chain, 64);
    await expect(deep({} as PoolClient, DOMAIN, VERSION_A, 'n3', 'x', [])).resolves.toBeUndefined();
  });

  it('D08 : les refus de hiérarchie sont des erreurs 422 explicites', async () => {
    const assertHierarchy = serviceWith({
      parent: { id: 'parent', parent: null, version: VERSION_B, domain: DOMAIN }
    }, 32);
    try {
      await assertHierarchy({} as PoolClient, DOMAIN, VERSION_A, 'parent', 'child', []);
      throw new Error('accepté à tort');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).statusCode).toBe(422);
    }
  });
});
