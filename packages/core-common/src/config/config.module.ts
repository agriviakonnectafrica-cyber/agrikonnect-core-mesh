import { DynamicModule, Module } from '@nestjs/common';
import { assertRuntimeSettings, ExternalConfigService, readJsonFile, RuntimeSettings } from './config.service';
import { VaultClient } from './vault.client';

export const RUNTIME_SETTINGS = Symbol('RUNTIME_SETTINGS');
export const VAULT_CLIENT = Symbol('VAULT_CLIENT');
export const EXTERNAL_CONFIG = Symbol('EXTERNAL_CONFIG');

@Module({})
export class CoreConfigModule {
  static forRoot(settingsPath: string): DynamicModule {
    return {
      module: CoreConfigModule,
      global: true,
      providers: [
        {
          provide: RUNTIME_SETTINGS,
          useFactory: (): RuntimeSettings => assertRuntimeSettings(readJsonFile(settingsPath))
        },
        {
          provide: VAULT_CLIENT,
          inject: [RUNTIME_SETTINGS],
          useFactory: (settings: RuntimeSettings) => new VaultClient(settings.vault)
        },
        {
          provide: ExternalConfigService,
          inject: [RUNTIME_SETTINGS, VAULT_CLIENT],
          useFactory: async (settings: RuntimeSettings, vault: VaultClient) => {
            const service = new ExternalConfigService(settings, vault);
            await service.load();
            return service;
          }
        },
        { provide: VaultClient, useExisting: VAULT_CLIENT },
        { provide: EXTERNAL_CONFIG, useExisting: ExternalConfigService }
      ],
      exports: [RUNTIME_SETTINGS, VAULT_CLIENT, VaultClient, ExternalConfigService, EXTERNAL_CONFIG]
    };
  }
}

export function resolveRuntimeSettingsPath(): string {
  const path = process.env.CORE_RUNTIME_FILE;
  if (!path) throw new Error('CORE_RUNTIME_FILE est obligatoire ; aucune configuration implicite.');
  return path;
}