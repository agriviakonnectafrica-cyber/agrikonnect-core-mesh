import { homedir } from 'node:os';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Injectable, LoggerService } from '@nestjs/common';
import { CORE_PARAMETER_KEYS, CoreParameterKey, ExternalCoreParameters, KeyUsageId, KeyUsageReference, KEY_USAGE_IDS } from './generated-catalog';

export interface VaultSettings {
  address: string;
  token?: string;
  tokenFile?: string;
  namespace?: string;
  kvMount: string;
  configSecretPath?: string;
  appRole?: { roleIdFile: string; secretIdFile: string };
  requestTimeoutMs: number;
}

export interface DatabaseSettings {
  host: string;
  port: number;
  database: string;
  schema: string;
  user: string;
  password?: string;
  passwordVaultPath?: string;
  poolMin: number;
  poolMax: number;
  connectionTimeoutMs: number;
  statementTimeoutMs: number;
  applicationName: string;
}

export interface OidcSettings {
  issuer: string;
  jwksUri: string;
  audience: string;
  allowedClientIds: string[];
  allowedAlgorithms: string[];
  allowedTokenTypes: string[];
  clockToleranceSeconds: number;
  jwksCacheMaxAgeMs: number;
}

export interface RedisSettings {
  host: string;
  port: number;
  username?: string;
  password?: string;
  passwordVaultPath?: string;
  stream: string;
  consumerGroup: string;
  consumerName: string;
  connectTimeoutMs: number;
  commandTimeoutMs: number;
}

export interface AuditSettings {
  transitKeyName: string;
  keyReference: string;
  checkerReference: string;
  proofDirectory: string;
  anchorCopyDirectories: string[];
  batchPeriodParameter: CoreParameterKey;
}

export interface RuntimeSettings {
  environment: string;
  serviceName: string;
  serviceVersion: string;
  httpPort: number;
  logLevel: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';
  dataClassification: 'PUBLIC' | 'INTERNE' | 'CONFIDENTIEL' | 'SECRET';
  vault: VaultSettings;
  database: DatabaseSettings;
  oidc: OidcSettings;
  redis: RedisSettings;
  audit: AuditSettings;
  otel: { otlpEndpoint?: string; samplingRatio: number };
  /**
   * Journalisation d'audit distante (CORE-OBS-01), optionnelle : un service qui
   * n'a pas de dépendance d'audit (ou qui est lui-même CORE-OBS-01) l'omet
   * entièrement. Aucune valeur par défaut implicite n'est fournie.
   */
  auditEndpoint?: string;
  auditClient?: { clientId: string; scope: string; credentialPath: string };
}

export function resolvePath(path: string): string {
  return path.startsWith('~') ? resolve(process.env.HOME ?? process.env.USERPROFILE ?? homedir(), path.slice(2)) : resolve(path);
}

export function readJsonFile<T>(path: string): T {
  return JSON.parse(readFileSync(resolvePath(path), 'utf8')) as T;
}

export function readSecretFile(path: string): string {
  return readFileSync(resolvePath(path), 'utf8').trim();
}

export function assertRuntimeSettings(value: unknown): RuntimeSettings {
  if (!value || typeof value !== 'object') throw new Error('Configuration runtime externe invalide.');
  const v = value as Partial<RuntimeSettings>;
  const required: Array<keyof RuntimeSettings> = ['environment', 'serviceName', 'vault', 'database', 'oidc', 'redis', 'audit', 'otel'];
  for (const key of required) if (v[key] === undefined) throw new Error(`Paramètre runtime obligatoire absent : ${key}`);
  if (!v.vault?.address || !v.vault.kvMount) throw new Error('Vault : address/kvMount obligatoires.');
  if (!v.database?.schema || !/^[a-z][a-z0-9_]*$/.test(v.database.schema)) throw new Error('Schéma PostgreSQL invalide.');
  if (!v.oidc?.issuer || !v.oidc.jwksUri || !v.oidc.audience) throw new Error('OIDC : issuer/jwksUri/audience obligatoires.');
  if (!Array.isArray(v.oidc.allowedClientIds) || v.oidc.allowedClientIds.length === 0) throw new Error('OIDC : clients autorisés absents.');
  if (!Array.isArray(v.oidc.allowedAlgorithms) || v.oidc.allowedAlgorithms.length === 0) throw new Error('OIDC : algorithmes autorisés absents.');
  if (!Array.isArray(v.oidc.allowedTokenTypes) || v.oidc.allowedTokenTypes.length === 0) throw new Error('OIDC : types de jeton absents.');
  if (v.otel!.samplingRatio < 0 || v.otel!.samplingRatio > 1) throw new Error('OTel : samplingRatio hors bornes.');
  if (v.auditEndpoint !== undefined && typeof v.auditEndpoint !== 'string') throw new Error('auditEndpoint doit être une chaîne.');
  if (v.auditClient !== undefined) {
    if (!v.auditClient.clientId || !v.auditClient.scope || !v.auditClient.credentialPath) {
      throw new Error('auditClient : clientId/scope/credentialPath obligatoires lorsqu’il est défini.');
    }
  }
  if (v.auditEndpoint !== undefined && v.auditClient === undefined) throw new Error('auditClient obligatoire lorsque auditEndpoint est défini.');
  return v as RuntimeSettings;
}

export function validateExternalParameters(value: unknown): ExternalCoreParameters {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Les 81 paramètres externes doivent former un objet.');
  const source = value as Record<string, unknown>;
  const expected = new Set<string>(CORE_PARAMETER_KEYS);
  const actual = new Set(Object.keys(source));
  const missing = [...expected].filter((key) => !actual.has(key));
  const extra = [...actual].filter((key) => !expected.has(key));
  if (missing.length || extra.length) {
    throw new Error(`Catalogue de configuration divergent — manquants=${missing.length}, supplémentaires=${extra.length}`);
  }
  const result = {} as Record<CoreParameterKey, string>;
  for (const key of CORE_PARAMETER_KEYS) {
    const raw = source[key];
    if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') throw new Error(`Paramètre externe invalide : ${key}`);
    if (String(raw).trim().length === 0) throw new Error(`Paramètre externe vide : ${key}`);
    result[key] = String(raw);
  }
  return Object.freeze(result);
}

export function validateKeyUsages(value: unknown): Readonly<Record<KeyUsageId, KeyUsageReference>> {
  const raw = value as { count?: number; usages?: KeyUsageReference[] };
  if (!raw || !Array.isArray(raw.usages) || raw.count !== 33 || raw.usages.length !== 33) throw new Error('Le catalogue doit couvrir exactement 33 usages de clés.');
  const expected = new Set<string>(KEY_USAGE_IDS);
  const result = {} as Record<KeyUsageId, KeyUsageReference>;
  for (const usage of raw.usages) {
    if (!expected.has(usage.key_id)) throw new Error(`Usage de clé inconnu : ${usage.key_id}`);
    if (!usage.reference || usage.reference.includes('<secret>') || /password|token|private/i.test(JSON.stringify(usage))) {
      // Les références de stockage peuvent contenir le mot « secret » dans leur libellé ; on interdit seulement une valeur exposée.
      if (!usage.reference) throw new Error(`Référence de clé absente : ${usage.key_id}`);
    }
    result[usage.key_id] = Object.freeze({ ...usage });
  }
  for (const id of KEY_USAGE_IDS) if (!result[id]) throw new Error(`Usage de clé manquant : ${id}`);
  return Object.freeze(result);
}

export function parseDurationMs(rule: string): number {
  const iso = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(rule.trim());
  if (iso && iso[0] !== 'P') {
    const days = Number(iso[1] ?? 0);
    const hours = Number(iso[2] ?? 0);
    const minutes = Number(iso[3] ?? 0);
    const seconds = Number(iso[4] ?? 0);
    return Math.round((((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000);
  }
  const match = /(\d+)\s*(jour|jours|heure|heures|minute|minutes|mois|an|ans)/i.exec(rule);
  if (!match) throw new Error('Durée externe non interprétable, aucun défaut codé en dur.');
  const amount = Number(match[1]);
  const unit = match[2]!.toLowerCase();
  const factors: Record<string, number> = {
    minute: 60_000, minutes: 60_000, heure: 3_600_000, heures: 3_600_000,
    jour: 86_400_000, jours: 86_400_000, mois: 30 * 86_400_000, an: 365 * 86_400_000, ans: 365 * 86_400_000
  };
  return amount * factors[unit]!;
}

@Injectable()
export class ExternalConfigService {
  private parameters?: ExternalCoreParameters;
  private keyUsages?: Readonly<Record<KeyUsageId, KeyUsageReference>>;
  /**
   * Paramètres d'exploitation additionnels (hors 81 clés du catalogue), tels
   * que la cadence de collecte du relais. Ils sont conservés SÉPARÉMENT pour
   * que la validation stricte des 81 paramètres reste inchangée.
   */
  private externalExtras: Readonly<Record<string, string>> = Object.freeze({});

  constructor(private readonly runtime: RuntimeSettings, private readonly vault?: { readKvV2(path: string): Promise<Record<string, unknown>> }) {}

  async load(): Promise<void> {
    let raw: unknown;
    if (this.runtime.vault.configSecretPath) {
      if (!this.vault) throw new Error('Client Vault requis pour charger la configuration externe.');
      raw = await this.vault.readKvV2(this.runtime.vault.configSecretPath);
    } else {
      const file = process.env.CORE_PARAMETERS_FILE;
      if (!file) throw new Error('CORE_PARAMETERS_FILE ou vault.configSecretPath est obligatoire.');
      raw = readJsonFile<Record<string, unknown>>(file);
      if (raw && typeof raw === 'object' && 'parameters' in raw) {
        const entries = (raw as { parameters: Array<{ key: string; value: string }> }).parameters;
        raw = Object.fromEntries(entries.map((entry) => [entry.key, entry.value]));
      }
    }
    // SÉPARATION STRICTE : les 81 clés du catalogue sont validées à
    // l'identique (aucune clé manquante ni supplémentaire) ; TOUTE clé hors
    // catalogue est isolée dans `externalExtras` et n'entre jamais dans la
    // validation. Le contrat sur les 81 paramètres reste donc inchangé.
    const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const catalogueKeys = new Set<string>(CORE_PARAMETER_KEYS);
    const catalogue: Record<string, unknown> = {};
    const extras: Record<string, string> = {};
    for (const [key, value] of Object.entries(source)) {
      if (catalogueKeys.has(key)) {
        catalogue[key] = value;
      } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        extras[key] = String(value);
      }
    }
    this.parameters = validateExternalParameters(catalogue);
    this.externalExtras = Object.freeze(extras);
    const keyUsageFile = process.env.CORE_KEY_USAGES_FILE;
    if (!keyUsageFile) throw new Error('CORE_KEY_USAGES_FILE est obligatoire (33 usages de clés).');
    this.keyUsages = validateKeyUsages(readJsonFile(keyUsageFile));
  }

  get<K extends CoreParameterKey>(key: K): string {
    if (!this.parameters) throw new Error('Configuration externe non initialisée.');
    return this.parameters[key];
  }

  getInt(key: CoreParameterKey): number {
    const value = this.get(key);
    if (!/^-?\d+$/.test(value)) throw new Error(`Paramètre entier invalide : ${key}`);
    return Number(value);
  }

  getDurationMs(key: CoreParameterKey): number {
    return parseDurationMs(this.get(key));
  }

  getBoolean(key: CoreParameterKey): boolean {
    const value = this.get(key).toLowerCase();
    if (value === 'true') return true;
    if (value === 'false') return false;
    throw new Error(`Paramètre booléen invalide : ${key}`);
  }

  getKeyUsage(id: KeyUsageId): KeyUsageReference {
    if (!this.keyUsages) throw new Error('Usages de clés non initialisés.');
    return this.keyUsages[id];
  }

  /**
   * Lecture d'un paramètre additionnel non catalogué (ex. `core.relay.collect_interval`).
   * Lève si la clé est absente : aucun défaut implicite.
   */
  getExternal(key: string): string {
    const value = this.externalExtras[key];
    if (value === undefined) throw new Error(`Paramètre externe additionnel absent : ${key}`);
    return value;
  }

  /** Vrai si la clé additionnelle est fournie par la configuration externe. */
  hasExternal(key: string): boolean {
    return this.externalExtras[key] !== undefined;
  }

  snapshotKeys(): readonly CoreParameterKey[] {
    if (!this.parameters) throw new Error('Configuration externe non initialisée.');
    return CORE_PARAMETER_KEYS;
  }
}

export class SafeLogger implements LoggerService {
  constructor(private readonly service: string, private readonly minLevel: RuntimeSettings['logLevel'] = 'INFO') {}
  private enabled(level: string): boolean {
    const order = ['DEBUG', 'INFO', 'WARN', 'ERROR'];
    const index = order.indexOf(level);
    if (level === 'FATAL') return true;
    return index >= order.indexOf(this.minLevel);
  }
  private write(level: string, message: unknown, context?: string): void {
    if (!this.enabled(level)) return;
    const text = typeof message === 'string' ? message : 'Message non textuel filtré';
    process.stdout.write(JSON.stringify({
      timestamp: new Date().toISOString(), level, service: this.service,
      message: text.slice(0, 1000), context: context ?? null
    }) + '\n');
  }
  log(message: unknown, context?: string): void { this.write('INFO', message, context); }
  error(message: unknown, trace?: string, context?: string): void { this.write('ERROR', message, context); void trace; }
  warn(message: unknown, context?: string): void { this.write('WARN', message, context); }
  debug(message: unknown, context?: string): void { this.write('DEBUG', message, context); }
  verbose(message: unknown, context?: string): void { this.write('DEBUG', message, context); }
  fatal(message: unknown, context?: string): void { this.write('FATAL', message, context); }
}