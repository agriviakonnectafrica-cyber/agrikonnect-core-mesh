/**
 * Catalogue des fournisseurs et de leurs configurations techniques.
 *
 * Règles de sécurité appliquées ici :
 *  - `credentials_reference` est un CHEMIN Vault (`secret_ref`). Ce service
 *    REFUSE toute valeur qui ressemble à un secret en clair (contrôle
 *    `parseSecretReference`), en plus des contraintes DDL.
 *  - `configuration_parameters` ne doit contenir aucune clé interdite par le
 *    DDL (`password`, `secret`, `token`, `private_key`, `client_secret`) :
 *    contrôle applicatif doublant `ck_payment_connector_configuration_no_inline_secret`.
 *  - Aucune résolution de secret n'a lieu ici : la lecture Vault intervient au
 *    moment de l'appel fournisseur, jamais à la consultation.
 */
import { Inject, Injectable } from '@nestjs/common';
import { DatabaseService, d08Error, formatUtcMicros, nowUtcMicros, uuidV7 } from '@agrikonnect/core-common';
import { hasDdlForbiddenKey } from '../domain/redaction';
import { parseSecretReference } from '../config/secret-resolver';
import {
  PaymentConnectorConfigurationCreateDto,
  PaymentConnectorConfigurationUpdateDto,
  PaymentProviderCreateDto,
  PaymentProviderUpdateDto
} from '../http/payment.dtos';

export interface ResolvedConfiguration {
  readonly endpoint: string;
  readonly credentialsReference: string;
  readonly snapshot: Record<string, unknown>;
}

@Injectable()
export class ProviderCatalogService {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  // ─────────────────────────── fournisseurs ───────────────────────────

  async createProvider(input: PaymentProviderCreateDto): Promise<Record<string, unknown>> {
    const now = formatUtcMicros(nowUtcMicros());
    try {
      const result = await this.database.query<Record<string, unknown>>(
        `INSERT INTO ${this.database.schema}.payment_provider
          (id,provider_code,provider_name,provider_type,country_code,status,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$7) RETURNING *`,
        [uuidV7(), input.providerCode, input.providerName, input.providerType, input.countryCode ?? null, input.status, now]
      );
      return result.rows[0]!;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw d08Error(409, 'PROVIDER_CODE_CONFLICT', 'Un fournisseur porte déjà ce code.');
      }
      throw error;
    }
  }

  async findProvider(id: string): Promise<Record<string, unknown> | null> {
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT * FROM ${this.database.schema}.payment_provider WHERE id=$1`,
      [id]
    );
    return result.rows[0] ?? null;
  }

  async listProviders(input: { limit: number; cursor: { id: string } | null }): Promise<Record<string, unknown>[]> {
    const values: unknown[] = [];
    let cursorClause = '';
    if (input.cursor) {
      values.push(input.cursor.id);
      cursorClause = `WHERE id > $${values.length}::uuid`;
    }
    values.push(input.limit + 1);
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT * FROM ${this.database.schema}.payment_provider ${cursorClause} ORDER BY id ASC LIMIT $${values.length}`,
      values
    );
    return result.rows;
  }

  async updateProvider(id: string, input: PaymentProviderUpdateDto): Promise<Record<string, unknown>> {
    const sets: string[] = [];
    const values: unknown[] = [id];
    const push = (column: string, value: unknown): void => {
      values.push(value);
      sets.push(`${column}=$${values.length}`);
    };
    if (input.providerName !== undefined) push('provider_name', input.providerName);
    if (input.providerType !== undefined) push('provider_type', input.providerType);
    if (input.countryCode !== undefined) push('country_code', input.countryCode);
    if (input.status !== undefined) push('status', input.status);
    if (sets.length === 0) throw d08Error(400, 'VALIDATION_FAILED', 'Aucun champ modifiable fourni.');
    values.push(formatUtcMicros(nowUtcMicros()));
    sets.push(`updated_at=$${values.length}`);
    const result = await this.database.query<Record<string, unknown>>(
      `UPDATE ${this.database.schema}.payment_provider SET ${sets.join(',')} WHERE id=$1 RETURNING *`,
      values
    );
    if (result.rowCount === 0) throw d08Error(404, 'PROVIDER_NOT_FOUND', 'Fournisseur de paiement introuvable.');
    return result.rows[0]!;
  }

  // ─────────────────────── configurations ───────────────────────

  async createConfiguration(input: PaymentConnectorConfigurationCreateDto): Promise<Record<string, unknown>> {
    // Barrière applicative : la référence doit être un chemin, pas un secret.
    parseSecretReference(input.credentialsReference);
    const parameters = input.configurationParameters ?? {};
    if (hasDdlForbiddenKey(parameters)) {
      throw d08Error(422, 'CONFIGURATION_CONTAINS_SECRET', 'Les paramètres de configuration ne peuvent contenir aucun secret (contrainte DDL).');
    }
    const provider = await this.findProvider(input.providerId);
    if (!provider) throw d08Error(422, 'PROVIDER_NOT_FOUND', 'Le fournisseur référencé n’existe pas.');

    const now = formatUtcMicros(nowUtcMicros());
    const version = input.configurationVersion ?? 1;
    try {
      const result = await this.database.query<Record<string, unknown>>(
        `INSERT INTO ${this.database.schema}.payment_connector_configuration
          (id,provider_id,configuration_code,configuration_version,environment,endpoint_reference,
           credentials_reference,configuration_parameters,status,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) RETURNING *`,
        [
          uuidV7(), input.providerId, input.configurationCode, version, input.environment,
          input.endpointReference, input.credentialsReference, JSON.stringify(parameters), input.status, now
        ]
      );
      return result.rows[0]!;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw d08Error(409, 'CONFIGURATION_VERSION_CONFLICT', 'Cette version de configuration existe déjà pour ce fournisseur et cet environnement.');
      }
      throw error;
    }
  }

  async findConfiguration(id: string): Promise<Record<string, unknown> | null> {
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT * FROM ${this.database.schema}.payment_connector_configuration WHERE id=$1`,
      [id]
    );
    return result.rows[0] ?? null;
  }

  async listConfigurations(input: {
    limit: number;
    cursor: { id: string } | null;
    providerId: string | null;
    environment: string | null;
  }): Promise<Record<string, unknown>[]> {
    const values: unknown[] = [];
    const conditions: string[] = [];
    if (input.providerId) {
      values.push(input.providerId);
      conditions.push(`provider_id=$${values.length}`);
    }
    if (input.environment) {
      values.push(input.environment);
      conditions.push(`environment=$${values.length}`);
    }
    if (input.cursor) {
      values.push(input.cursor.id);
      conditions.push(`id > $${values.length}::uuid`);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    values.push(input.limit + 1);
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT * FROM ${this.database.schema}.payment_connector_configuration ${where} ORDER BY id ASC LIMIT $${values.length}`,
      values
    );
    return result.rows;
  }

  async updateConfiguration(id: string, input: PaymentConnectorConfigurationUpdateDto): Promise<Record<string, unknown>> {
    if (input.credentialsReference !== undefined) parseSecretReference(input.credentialsReference);
    if (input.configurationParameters !== undefined && hasDdlForbiddenKey(input.configurationParameters)) {
      throw d08Error(422, 'CONFIGURATION_CONTAINS_SECRET', 'Les paramètres de configuration ne peuvent contenir aucun secret (contrainte DDL).');
    }
    const sets: string[] = [];
    const values: unknown[] = [id];
    const push = (column: string, value: unknown, cast = ''): void => {
      values.push(value);
      sets.push(`${column}=$${values.length}${cast}`);
    };
    if (input.endpointReference !== undefined) push('endpoint_reference', input.endpointReference);
    if (input.credentialsReference !== undefined) push('credentials_reference', input.credentialsReference);
    if (input.configurationParameters !== undefined) push('configuration_parameters', JSON.stringify(input.configurationParameters), '::jsonb');
    if (input.status !== undefined) push('status', input.status);
    if (sets.length === 0) throw d08Error(400, 'VALIDATION_FAILED', 'Aucun champ modifiable fourni.');
    values.push(formatUtcMicros(nowUtcMicros()));
    sets.push(`updated_at=$${values.length}`);
    const result = await this.database.query<Record<string, unknown>>(
      `UPDATE ${this.database.schema}.payment_connector_configuration SET ${sets.join(',')} WHERE id=$1 RETURNING *`,
      values
    );
    if (result.rowCount === 0) throw d08Error(404, 'CONFIGURATION_NOT_FOUND', 'Configuration fournisseur introuvable.');
    return result.rows[0]!;
  }

  /**
   * Charge la configuration d'exécution d'une opération.
   *
   * L'instantané (`configuration_snapshot`) ne contient QUE des données non
   * sensibles — PAY-01-D08 : « instantané ou version de configuration ».
   */
  async requireConfiguration(configurationId: string, providerId: string): Promise<ResolvedConfiguration> {
    const row = await this.findConfiguration(configurationId);
    if (!row) throw d08Error(422, 'CONFIGURATION_NOT_FOUND', 'Configuration fournisseur introuvable.');
    if (String(row.provider_id) !== providerId) {
      throw d08Error(422, 'CONFIGURATION_PROVIDER_MISMATCH', 'La configuration n’appartient pas au fournisseur indiqué.');
    }
    if (String(row.status) !== 'ACTIVE') {
      throw d08Error(422, 'CONFIGURATION_INACTIVE', 'La configuration fournisseur n’est pas active.');
    }
    const parameters = (row.configuration_parameters as Record<string, unknown>) ?? {};
    if (hasDdlForbiddenKey(parameters)) {
      throw d08Error(422, 'CONFIGURATION_CONTAINS_SECRET', 'La configuration contient un secret interdit (contrainte DDL).');
    }
    return {
      endpoint: String(row.endpoint_reference),
      credentialsReference: String(row.credentials_reference),
      snapshot: {
        configurationId: String(row.id),
        configurationCode: String(row.configuration_code),
        configurationVersion: Number(row.configuration_version),
        environment: String(row.environment),
        providerId
      }
    };
  }
}
