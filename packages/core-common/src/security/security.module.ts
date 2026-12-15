import { DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { RUNTIME_SETTINGS, VAULT_CLIENT } from '../config/config.module';
import { RuntimeSettings } from '../config/config.service';
import { VaultClient } from '../config/vault.client';
import { OidcAuthGuard, OidcJwtValidator } from './security';

@Module({})
export class CoreSecurityModule {
  static forRoot(): DynamicModule {
    return {
      module: CoreSecurityModule,
      global: true,
      providers: [
        {
          provide: OidcJwtValidator,
          inject: [RUNTIME_SETTINGS],
          useFactory: (settings: RuntimeSettings) => new OidcJwtValidator(settings.oidc)
        },
        OidcAuthGuard,
        { provide: APP_GUARD, useExisting: OidcAuthGuard },
        { provide: 'M2M_FACTORY', inject: [VAULT_CLIENT], useFactory: (vault: VaultClient) => vault }
      ],
      exports: [OidcJwtValidator, OidcAuthGuard]
    };
  }
}

export {};