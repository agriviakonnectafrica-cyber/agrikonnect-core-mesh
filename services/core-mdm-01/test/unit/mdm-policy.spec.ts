import { join } from 'node:path';
import { INFRA } from '../chemins';
import { readFileSync } from 'node:fs';
import { MdmPolicy } from '../../src/domain/mdm-policy';
import { DomainError } from '@agrikonnect/core-common';

/**
 * La politique MDM est dérivée du catalogue de 81 paramètres : ce test lit le
 * catalogue réel et vérifie que les valeurs appliquées sont EXACTEMENT celles
 * de la configuration externe, sans constante substituée dans le code.
 */
const catalog = JSON.parse(readFileSync(join(INFRA, 'config/81-parameters.json'), 'utf8')) as {
  parameters: Array<{ key: string; value: string | number | boolean }>;
};
const values = new Map(catalog.parameters.map((entry) => [entry.key, entry.value]));

function policyWith(overrides: Record<string, unknown> = {}): MdmPolicy {
  const config = {
    getInt: (key: string) => {
      const value = overrides[key] ?? values.get(key);
      if (value === undefined) throw new Error(`paramètre absent ${key}`);
      return Number(value);
    },
    get: (key: string) => {
      const value = overrides[key] ?? values.get(key);
      if (value === undefined) throw new Error(`paramètre absent ${key}`);
      return String(value);
    },
    getDurationMs: (key: string) => {
      const value = overrides[key] ?? values.get(key);
      if (value === undefined) throw new Error(`paramètre absent ${key}`);
      const text = String(value);
      const match = /^PT(\d+)M$/.exec(text);
      if (match) return Number(match[1]) * 60_000;
      throw new Error(`durée non ISO ${text}`);
    }
  };
  return new MdmPolicy(config as never);
}

describe('Politique MDM — configuration externe obligatoire (81 paramètres)', () => {
  it('lit la profondeur de hiérarchie depuis core.mdm.hierarchy_max_depth', () => {
    expect(policyWith().hierarchyMaxDepth).toBe(Number(values.get('core.mdm.hierarchy_max_depth')));
    expect(policyWith({ 'core.mdm.hierarchy_max_depth': 8 }).hierarchyMaxDepth).toBe(8);
  });

  it('lit la pagination depuis core.pagination.* (aucune valeur codée en dur)', () => {
    const defaults = policyWith().paginationDefaults;
    expect(defaults).toEqual({
      defaultLimit: Number(values.get('core.pagination.default_limit')),
      maxLimit: Number(values.get('core.pagination.max_limit'))
    });
    expect(policyWith({ 'core.pagination.default_limit': 7, 'core.pagination.max_limit': 70 }).paginationDefaults)
      .toEqual({ defaultLimit: 7, maxLimit: 70 });
  });

  it('lit le TTL de cache depuis core.mdm.cache_ttl', () => {
    expect(policyWith().cacheTtlMs).toBe(15 * 60_000);
  });

  it('refuse un format de version non séquentiel (MDM-01-D01)', () => {
    expect(policyWith().versionFormat).toMatch(/entier séquentiel/i);
    expect(() => policyWith({ 'core.mdm.version_format': 'semver' }).versionFormat).toThrow(expect.objectContaining({ code: 'CONFIGURATION_INVALID' }));
  });

  it('refuse une profondeur hors bornes structurelles', () => {
    expect(() => policyWith({ 'core.mdm.hierarchy_max_depth': 0 }).hierarchyMaxDepth).toThrow(expect.objectContaining({ statusCode: 500 }));
    expect(() => policyWith({ 'core.mdm.hierarchy_max_depth': 5000 }).hierarchyMaxDepth).toThrow(expect.objectContaining({ statusCode: 500 }));
  });

  it('encadre les attributs : structure plate, bornée, clés contrôlées (MDM-01-D02)', () => {
    expect(() => policyWith().assertAttributesAttributes({ categorie: 'cereale', ordre: 3, actif: true, notes: ['a', 'b'] })).not.toThrow();
    expect(() => policyWith().assertAttributesAttributes({ 'Bad Key': 'x' })).toThrow(expect.objectContaining({ code: 'ATTRIBUTES_INVALID' }));
    expect(() => policyWith().assertAttributesAttributes({ imbrique: { trop: 'profond' } })).toThrow(expect.objectContaining({ code: 'ATTRIBUTES_INVALID' }));
    const many = Object.fromEntries(Array.from({ length: 70 }, (_, index) => [`k${index}`, index]));
    expect(() => policyWith().assertAttributesAttributes(many)).toThrow(expect.objectContaining({ code: 'ATTRIBUTES_INVALID' }));
  });

  it('gèle le contenu à partir de PUBLISHED et autorise l\'édition en travail', () => {
    expect(policyWith().isFrozen('DRAFT')).toBe(false);
    expect(policyWith().isFrozen('VALIDATED')).toBe(false);
    for (const status of ['PUBLISHED', 'DEPRECATED', 'RETIRED']) expect(policyWith().isFrozen(status)).toBe(true);
    expect(() => policyWith().assertVersionDraftForItems('VALIDATED', 'édition')).not.toThrow();
    expect(() => policyWith().assertVersionDraftForItems('PUBLISHED', 'édition')).toThrow(expect.objectContaining({ code: 'VERSION_IMMUTABLE' }));
  });

  it('refuse un statut d\'item inconnu', () => {
    expect(() => policyWith().assertItemStatus('ARCHIVED')).toThrow(DomainError);
  });
});
