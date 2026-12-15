import { Injectable } from '@nestjs/common';
import { ExternalConfigService, metrics } from '@agrikonnect/core-common';
import { MdmPolicy } from '../domain/mdm-policy';

interface Entry<T> {
  value: T;
  expiresAt: number;
}

/**
 * Cache des versions publiées — MDM-01-D11.
 *
 * La clé inclut OBLIGATOIREMENT l'identifiant du référentiel ET le numéro de
 * version publiée : deux versions successives ne peuvent jamais partager une
 * entrée, donc une publication ne peut pas servir une version périmée.
 *
 * Durée de vie issue de `core.mdm.cache_ttl` (configuration externe) ; toute
 * transition de publication, dépréciation ou retrait invalide en outre la clé
 * concernée, ce qui rend l'expiration un simple filet de sécurité.
 */
@Injectable()
export class PublishedReferenceCache {
  private readonly store = new Map<string, Entry<unknown>>();

  constructor(private readonly policy: MdmPolicy) {}

  private get ttlMs(): number {
    return this.policy.cacheTtlMs;
  }

  private key(domainId: string, versionId: string, versionNumber: number): string {
    return `${domainId}:${versionId}:${versionNumber}`;
  }

  get<T>(domainId: string, versionId: string, versionNumber: number): T | undefined {
    const key = this.key(domainId, versionId, versionNumber);
    const entry = this.store.get(key);
    if (!entry) {
      metrics.counter('core_mdm_cache_events_total', 'Événements de cache de référentiels publiés', { result: 'miss' });
      return undefined;
    }
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      metrics.counter('core_mdm_cache_events_total', 'Événements de cache de référentiels publiés', { result: 'expired' });
      return undefined;
    }
    metrics.counter('core_mdm_cache_events_total', 'Événements de cache de référentiels publiés', { result: 'hit' });
    return entry.value as T;
  }

  set<T>(domainId: string, versionId: string, versionNumber: number, value: T): void {
    this.store.set(this.key(domainId, versionId, versionNumber), { value, expiresAt: Date.now() + this.ttlMs });
    metrics.counter('core_mdm_cache_events_total', 'Événements de cache de référentiels publiés', { result: 'store' });
  }

  invalidate(domainId: string, versionId: string, versionNumber: number): void {
    this.store.delete(this.key(domainId, versionId, versionNumber));
    metrics.counter('core_mdm_cache_events_total', 'Événements de cache de référentiels publiés', { result: 'invalidate' });
  }

  /** Invalidation large d'un domaine : toute transition de cycle de vie l'impose. */
  invalidateDomain(domainId: string): void {
    const prefix = `${domainId}:`;
    for (const key of Array.from(this.store.keys())) {
      if (key.startsWith(prefix)) this.store.delete(key);
    }
    metrics.counter('core_mdm_cache_events_total', 'Événements de cache de référentiels publiés', { result: 'invalidate_domain' });
  }

  get size(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }
}
