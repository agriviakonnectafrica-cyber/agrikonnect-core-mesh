import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { VaultSettings } from './config.service';
import { Agent, fetch as undiciFetch } from 'undici';

// Pool de connexions persistant vers Vault. Le client Vault est appelé en
// rafale (chiffrement/signature/vérification par trace) : sans keep-alive,
// chaque appel paye une poignée TCP complète et le débit s'effondre. Le pool
// est borné pour ne jamais saturer Vault, et reste local au processus.
const VAULT_DISPATCHER = new Agent({ keepAliveTimeout: 30_000, keepAliveMaxTimeout: 60_000, connections: 16, pipelining: 0 });

export class VaultUnavailableError extends Error {
  constructor(message = 'Vault indisponible.') { super(message); this.name = 'VaultUnavailableError'; }
}

export interface VaultHmacResult {
  keyVersion: number;
  raw: Buffer;
  base64Url: string;
  vaultEncoded: string;
}

function base64Url(data: Buffer): string {
  return data.toString('base64url');
}

function parseVaultHmac(value: string): VaultHmacResult {
  const parts = value.split(':');
  if (parts.length !== 3 || parts[0] !== 'vault' || !/^v\d+$/.test(parts[1]!)) throw new Error('Réponse HMAC Vault invalide.');
  const raw = Buffer.from(parts[2]!, 'base64');
  if (raw.length !== 32) throw new Error('Longueur HMAC-SHA256 invalide.');
  return { keyVersion: Number(parts[1]!.slice(1)), raw, base64Url: base64Url(raw), vaultEncoded: value };
}

export class VaultClient {
  private token?: string;
  private tokenExpiresAt = 0;

  constructor(private readonly settings: VaultSettings) {}

  /**
   * Choix du jeton Vault, du plus explicite au plus implicite.
   *
   * RCA 2026-12-15 (COMP-05) : la variable d'environnement `VAULT_TOKEN` était
   * lue AVANT le fichier de jeton propre au service. Sur le banc, où cette
   * variable porte le jeton racine, chaque service démarré par l'orchestrateur
   * tournait donc en racine : ses politiques à moindre privilège n'étaient
   * jamais exercées (et un service pouvait lire les secrets d'un autre).
   * Désormais la configuration du service fait foi ; `VAULT_TOKEN` n'est plus
   * qu'un dernier recours quand aucun moyen n'est configuré.
   */
  private async resolveToken(): Promise<string> {
    if (this.settings.token) return this.settings.token;
    if (this.settings.tokenFile) return readFileSync(resolve(this.settings.tokenFile), 'utf8').trim();
    if (this.settings.appRole) {
      if (this.token && Date.now() < this.tokenExpiresAt - 5_000) return this.token;
      const roleId = readFileSync(resolve(this.settings.appRole.roleIdFile), 'utf8').trim();
      const secretId = readFileSync(resolve(this.settings.appRole.secretIdFile), 'utf8').trim();
      const response = await this.request<{ auth?: { client_token?: string; lease_duration?: number } }>('POST', '/v1/auth/approle/login', { role_id: roleId, secret_id: secretId }, false);
      if (!response.auth?.client_token) throw new VaultUnavailableError('Authentification AppRole Vault refusée.');
      this.token = response.auth.client_token;
      this.tokenExpiresAt = Date.now() + (response.auth.lease_duration ?? 300) * 1000;
      return this.token;
    }
    if (process.env.VAULT_TOKEN) return process.env.VAULT_TOKEN;
    throw new VaultUnavailableError('Aucun moyen d’authentification Vault configuré.');
  }

  private async request<T>(method: string, path: string, body?: unknown, authenticated = true): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.settings.requestTimeoutMs);
    try {
      const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' };
      if (authenticated) headers['x-vault-token'] = await this.resolveToken();
      if (this.settings.namespace) headers['x-vault-namespace'] = this.settings.namespace;
      const response = await undiciFetch(`${this.settings.address.replace(/\/$/, '')}${path}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
        dispatcher: VAULT_DISPATCHER
      });
      const text = await response.text();
      if (!response.ok) {
        if (response.status === 404) throw new Error('Ressource Vault introuvable.');
        if (response.status === 403) throw new Error('Accès Vault refusé.');
        throw new VaultUnavailableError(`Vault a répondu HTTP ${response.status}.`);
      }
      return (text ? JSON.parse(text) : {}) as T;
    } catch (error) {
      if (error instanceof Error && (error.name === 'AbortError' || error instanceof TypeError)) throw new VaultUnavailableError();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async health(): Promise<boolean> {
    try {
      await this.request('GET', '/v1/sys/health', undefined, false);
      return true;
    } catch {
      return false;
    }
  }

  async readKvV2(path: string): Promise<Record<string, unknown>> {
    const clean = path.replace(/^\/+/, '');
    const response = await this.request<{ data?: { data?: Record<string, unknown> } }>('GET', `/v1/${this.settings.kvMount}/data/${clean}`);
    if (!response.data?.data || typeof response.data.data !== 'object') throw new Error('Secret KV v2 invalide ou absent.');
    return response.data.data;
  }

  async readKvV2Version(path: string, version: number): Promise<Record<string, unknown>> {
    if (!Number.isInteger(version) || version < 1) throw new Error('Version KV v2 invalide.');
    const clean = path.replace(/^\/+/, '');
    const response = await this.request<{ data?: { data?: Record<string, unknown> } }>('GET', `/v1/${this.settings.kvMount}/data/${clean}?version=${version}`);
    if (!response.data?.data) throw new Error('Version KV v2 invalide ou absente.');
    return response.data.data;
  }

  async transitHmac(keyName: string, data: Buffer, keyVersion?: number): Promise<VaultHmacResult> {
    const payload: Record<string, unknown> = { input: data.toString('base64'), algorithm: 'sha2-256' };
    if (keyVersion !== undefined) payload.key_version = keyVersion;
    const response = await this.request<{ data?: { hmac?: string } }>('POST', `/v1/transit/hmac/${encodeURIComponent(keyName)}`, payload);
    if (!response.data?.hmac) throw new Error('Réponse HMAC Vault absente.');
    return parseVaultHmac(response.data.hmac);
  }

  async transitVerify(keyName: string, data: Buffer, vaultEncodedHmac: string): Promise<boolean> {
    const response = await this.request<{ data?: { valid?: boolean } }>('POST', `/v1/transit/verify/${encodeURIComponent(keyName)}`, {
      input: data.toString('base64'), algorithm: 'sha2-256', hmac: vaultEncodedHmac
    });
    return response.data?.valid === true;
  }

  async latestTransitKeyVersion(keyName: string): Promise<number> {
    const response = await this.request<{ data?: { latest_version?: number } }>('GET', `/v1/transit/keys/${encodeURIComponent(keyName)}`);
    const version = response.data?.latest_version;
    if (!Number.isInteger(version) || (version ?? 0) < 1) throw new Error('Version de clé Transit invalide.');
    return version!;
  }

  async rotateTransitKey(keyName: string): Promise<number> {
    await this.request('POST', `/v1/transit/keys/${encodeURIComponent(keyName)}/rotate`, {});
    return this.latestTransitKeyVersion(keyName);
  }
}