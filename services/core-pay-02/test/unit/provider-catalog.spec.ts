/**
 * Catalogue fournisseur — tests unitaires.
 *
 * Le catalogue est une DONNÉE EXTERNE. Ces tests vérifient qu'il est :
 *  - fail-closed (un fournisseur inconnu n'est jamais accepté) ;
 *  - incapable de contenir une valeur secrète (seulement des chemins) ;
 *  - strict sur l'algorithme et le stockage de clé.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertSecretReference,
  parseAlgorithm,
  ProviderCatalog,
  ProviderCatalogError
} from '../../src/domain/provider-catalog';
import { ExternalConfigService } from '@agrikonnect/core-common';

/** Faux service de configuration exposant la seule clé utilisée ici. */
function fakeConfig(windowMs = 300_000): ExternalConfigService {
  return {
    getDurationMs: (key: string) => {
      if (key !== 'core.webhook.timestamp_window') throw new Error(`clé inattendue : ${key}`);
      return windowMs;
    }
  } as unknown as ExternalConfigService;
}

function catalogWith(document: unknown): ProviderCatalog {
  const dir = mkdtempSync(join(tmpdir(), 'pay02-catalog-'));
  const path = join(dir, 'providers.json');
  writeFileSync(path, JSON.stringify(document), 'utf8');
  const previous = process.env.CORE_PAY_02_PROVIDERS_FILE;
  process.env.CORE_PAY_02_PROVIDERS_FILE = path;
  try {
    const catalog = new ProviderCatalog(fakeConfig());
    catalog.load();
    return catalog;
  } finally {
    if (previous === undefined) delete process.env.CORE_PAY_02_PROVIDERS_FILE;
    else process.env.CORE_PAY_02_PROVIDERS_FILE = previous;
  }
}

describe('assertSecretReference — aucune valeur ne doit passer pour un chemin', () => {
  it('accepte un chemin KV v2 logique', () => {
    expect(assertSecretReference('agrikonnect/test/pay-02/providers/acme#webhook_secret', 'acme'))
      .toBe('agrikonnect/test/pay-02/providers/acme#webhook_secret');
  });

  it('accepte un nom de clé Transit', () => {
    expect(assertSecretReference('pay02-webhook-signing', 'acme')).toBe('pay02-webhook-signing');
  });

  it('refuse une référence vide', () => {
    expect(() => assertSecretReference('', 'acme')).toThrow(ProviderCatalogError);
    expect(() => assertSecretReference(null, 'acme')).toThrow(ProviderCatalogError);
  });

  it('refuse une VALEUR déguisée en référence (espaces, JSON, affectation)', () => {
    expect(() => assertSecretReference('sup3r s3cret value', 'acme')).toThrow(ProviderCatalogError);
    expect(() => assertSecretReference('{"k":"v"}', 'acme')).toThrow(ProviderCatalogError);
    expect(() => assertSecretReference('password=hunter2', 'acme')).toThrow(ProviderCatalogError);
  });

  it('refuse un chemin hors périmètre autorisé', () => {
    expect(() => assertSecretReference('/etc/passwd', 'acme')).toThrow(ProviderCatalogError);
    expect(() => assertSecretReference('secret/data/elsewhere', 'acme')).toThrow(ProviderCatalogError);
  });
});

describe('parseAlgorithm', () => {
  it('accepte HMAC-SHA256 sous ses écritures usuelles', () => {
    expect(parseAlgorithm('HMAC_SHA256', 'acme')).toBe('HMAC_SHA256');
    expect(parseAlgorithm('hmac-sha256', 'acme')).toBe('HMAC_SHA256');
    expect(parseAlgorithm(undefined, 'acme')).toBe('HMAC_SHA256');
  });

  it('refuse un algorithme non supporté plutôt que de dégrader silencieusement', () => {
    expect(() => parseAlgorithm('MD5', 'acme')).toThrow(ProviderCatalogError);
    expect(() => parseAlgorithm('NONE', 'acme')).toThrow(ProviderCatalogError);
  });
});

describe('ProviderCatalog', () => {
  it('résout un fournisseur déclaré et expose sa politique', () => {
    const catalog = catalogWith({
      providers: [{
        providerCode: 'acme-pay',
        environment: 'sandbox',
        secretRef: 'agrikonnect/test/pay-02/providers/acme-pay#webhook_secret',
        notificationTypes: ['payment.authorized', 'payment.captured']
      }]
    });
    const resolved = catalog.resolve('acme-pay', 'sandbox');
    expect(resolved).not.toBeNull();
    expect(resolved!.policy.algorithm).toBe('HMAC_SHA256');
    expect(resolved!.policy.timestampWindowMs).toBe(300_000);
    expect(resolved!.notificationTypes).toEqual(['payment.authorized', 'payment.captured']);
  });

  it('retourne null pour un fournisseur inconnu (fail-closed)', () => {
    const catalog = catalogWith({ providers: [] });
    expect(catalog.resolve('inconnu', 'sandbox')).toBeNull();
  });

  it('distingue les environnements d’un même fournisseur', () => {
    const catalog = catalogWith({
      providers: [
        { providerCode: 'acme-pay', environment: 'sandbox', secretRef: 'pay02-acme-sandbox' },
        { providerCode: 'acme-pay', environment: 'production', secretRef: 'pay02-acme-prod' }
      ]
    });
    expect(catalog.resolve('acme-pay', 'sandbox')!.policy.secretReference).toBe('pay02-acme-sandbox');
    expect(catalog.resolve('acme-pay', 'production')!.policy.secretReference).toBe('pay02-acme-prod');
    expect(catalog.resolve('acme-pay', 'staging')).toBeNull();
  });

  it('refuse de démarrer sur un catalogue contenant une valeur secrète', () => {
    expect(() => catalogWith({
      providers: [{ providerCode: 'acme', environment: 'sandbox', secretRef: 'FAKE.jwt.SIGNATURE' }]
    })).toThrow(ProviderCatalogError);
  });

  it('refuse un keyStorage inconnu', () => {
    expect(() => catalogWith({
      providers: [{ providerCode: 'acme', environment: 'sandbox', secretRef: 'pay02-acme', keyStorage: 'PLAINTEXT' }]
    })).toThrow(ProviderCatalogError);
  });

  it('accepte VAULT_TRANSIT comme mode de stockage de clé', () => {
    const catalog = catalogWith({
      providers: [{ providerCode: 'acme', environment: 'sandbox', secretRef: 'pay02-webhook-signing', keyStorage: 'VAULT_TRANSIT' }]
    });
    expect(catalog.resolve('acme', 'sandbox')!.policy.keyStorage).toBe('VAULT_TRANSIT');
  });

  it('refuse une entrée sans providerCode ou sans environment', () => {
    expect(() => catalogWith({ providers: [{ environment: 'sandbox', secretRef: 'x' }] })).toThrow(ProviderCatalogError);
    expect(() => catalogWith({ providers: [{ providerCode: 'x', secretRef: 'x' }] })).toThrow(ProviderCatalogError);
  });

  it('un fournisseur marqué enabled:false reste résolu mais signalé', () => {
    const catalog = catalogWith({
      providers: [{ providerCode: 'acme', environment: 'sandbox', secretRef: 'pay02-acme', enabled: false }]
    });
    expect(catalog.resolve('acme', 'sandbox')!.enabled).toBe(false);
  });

  it('sans fichier de catalogue, aucun fournisseur n’est accepté (fail-closed)', () => {
    const previous = process.env.CORE_PAY_02_PROVIDERS_FILE;
    delete process.env.CORE_PAY_02_PROVIDERS_FILE;
    try {
      const catalog = new ProviderCatalog(fakeConfig());
      catalog.load();
      expect(catalog.resolve('acme', 'sandbox')).toBeNull();
      expect(catalog.size).toBe(0);
    } finally {
      if (previous !== undefined) process.env.CORE_PAY_02_PROVIDERS_FILE = previous;
    }
  });
});
