/**
 * Câblage NestJS des liens serveur de COMP-05 (CORE-COM-01).
 *
 * `CoreComLinksModule.forRoot(...)` expose deux fournisseurs injectables :
 *  - `CommAuditEmitter` : audit signé vers COMP-01 (CORE-OBS-01) ;
 *  - `ORIGINE_PAR_DEFAUT` : l'origine (Bloc, version) de l'instance, validée
 *    au démarrage contre la topologie officielle (incohérence = arrêt).
 *
 * `creerLiensCom(...)` fait la même chose sans NestJS, pour le serveur Express
 * actuel de CORE-COM : une seule implémentation, deux façons de la brancher.
 */
import { DynamicModule, Module } from '@nestjs/common';
import { VaultClient, type VaultSettings } from '@agrikonnect/core-common';

import { CommAuditEmitter, type ReglagesAuditCom } from './audit';
import { origineParDefaut, type OrigineAppel } from './origine';

/** Jeton d'injection de l'origine par défaut. */
export const ORIGINE_PAR_DEFAUT = Symbol('CORE_COM_ORIGINE_PAR_DEFAUT');
/** Jeton d'injection du client Vault partagé par les liens. */
export const VAULT_COM = Symbol('CORE_COM_VAULT');

export interface OptionsLiensCom {
  readonly vault: VaultSettings;
  readonly audit: ReglagesAuditCom;
  readonly origine: { readonly sourceBloc: string; readonly sourceVersion: string };
}

export interface LiensCom {
  readonly vault: VaultClient;
  readonly audit: CommAuditEmitter;
  readonly origineParDefaut: OrigineAppel;
}

/** Fabrique sans framework : valide l'origine puis construit les liens. */
export function creerLiensCom(options: OptionsLiensCom): LiensCom {
  const origine = origineParDefaut(options.origine.sourceBloc, options.origine.sourceVersion);
  const vault = new VaultClient(options.vault);
  return Object.freeze({ vault, audit: new CommAuditEmitter(options.audit, vault), origineParDefaut: origine });
}

@Module({})
export class CoreComLinksModule {
  static forRoot(options: OptionsLiensCom): DynamicModule {
    const liens = creerLiensCom(options);
    return {
      module: CoreComLinksModule,
      global: true,
      providers: [
        { provide: VAULT_COM, useValue: liens.vault },
        { provide: CommAuditEmitter, useValue: liens.audit },
        { provide: ORIGINE_PAR_DEFAUT, useValue: liens.origineParDefaut }
      ],
      exports: [VAULT_COM, CommAuditEmitter, ORIGINE_PAR_DEFAUT]
    };
  }
}
