import { Inject, Injectable } from '@nestjs/common';
import { ExternalConfigService, d08Error } from '@agrikonnect/core-common';

/**
 * Table des politiques de namespace (MDM-02-D04).
 *
 * Les politiques sont des DONNÉES externes, jamais des constantes du code :
 *  - source : clé `core.mdm2.conflict_target` … NON — les politiques de partage
 *    de cible proviennent d'un document de configuration `namespacePolicies`
 *    porté par l'environnement (`CORE_NAMESPACE_POLICIES_FILE`) ;
 *  - à défaut d'aucun document, la politique par défaut est « partage refusé ».
 *
 * Le format accepté est strictement `{"<NAMESPACE_CODE>": "SHARED_TARGET=true"}`.
 */
export interface NamespacePolicyDocument {
  policies: Record<string, string>;
}

@Injectable()
export class NamespacePolicyTable {
  private readonly table = new Map<string, string>();

  constructor(@Inject(ExternalConfigService) private readonly config: ExternalConfigService) {
    void this.config;
    const path = process.env.CORE_NAMESPACE_POLICIES_FILE;
    if (!path) return;
    try {
      // Chargement paresseux et tolérant : un document absent = aucune politique.
      const raw = require('node:fs').readFileSync(path, 'utf8') as string;
      const parsed = JSON.parse(raw) as NamespacePolicyDocument;
      for (const [code, policy] of Object.entries(parsed.policies ?? {})) {
        if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(code)) {
          throw d08Error(500, 'CONFIGURATION_INVALID', `Code de namespace invalide dans les politiques : ${code.slice(0, 40)}.`);
        }
        if (!/^(SHARED_TARGET=(true|false))(;SHARED_TARGET=(true|false))*$/.test(policy)) {
          throw d08Error(500, 'CONFIGURATION_INVALID', `Politique de namespace invalide : ${policy.slice(0, 80)}.`);
        }
        this.table.set(code, policy);
      }
    } catch (error) {
      if (error && typeof error === 'object' && 'statusCode' in error) throw error;
      throw d08Error(500, 'CONFIGURATION_INVALID', 'Document de politiques de namespace illisible.');
    }
  }

  policyFor(namespaceCode: string): string | null {
    return this.table.get(namespaceCode) ?? null;
  }

  get size(): number {
    return this.table.size;
  }
}
