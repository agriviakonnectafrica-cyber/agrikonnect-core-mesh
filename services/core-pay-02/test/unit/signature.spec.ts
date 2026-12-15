/**
 * Vérification cryptographique des signatures — tests unitaires.
 *
 * Ces tests sont le rempart contre les défauts les plus coûteux :
 *  - accepter une signature forgée ;
 *  - accepter un corps rejoué hors fenêtre ;
 *  - accepter un corps modifié d'un seul octet ;
 *  - rejeter une signature valide pour une raison d'ordre de sérialisation ;
 *  - comparer les sceaux en temps non constant (oracle temporel).
 *
 * Aucun mock d'infrastructure : la crypto est déterministe par nature.
 */
import {
  canonicalSignatureMessage,
  computeHmacSha256,
  constantTimeEqual,
  parseProvidedSignature,
  parseProviderTimestamp,
  verifySignatureWithKey,
  withinReplayWindow,
  ProviderSignaturePolicy,
  SignatureKeyMaterial
} from '../../src/domain/signature';

const SECRET = Buffer.from('un-secret-de-test-de-32-octets-minimum', 'utf8');
const WINDOW_MS = 5 * 60 * 1000; // PT5M — valeur du catalogue
const SKEW_MS = 30 * 1000;

const policy: ProviderSignaturePolicy = {
  providerCode: 'acme-pay',
  environment: 'sandbox',
  keyStorage: 'VAULT_KV_V2',
  secretReference: 'agrikonnect/test/pay-02/providers/acme-pay#webhook_secret',
  algorithm: 'HMAC_SHA256',
  timestampWindowMs: WINDOW_MS,
  clockSkewMs: SKEW_MS
};

const key: SignatureKeyMaterial = {
  secret: SECRET,
  transitKeyName: null,
  keyVersion: 'abc123def456'
};

/** Construit une requête signée correctement, puis laisse surcharger l'attendu. */
function signedRequest(body: string, timestampSeconds: number, secret: Buffer = SECRET) {
  const rawBody = Buffer.from(body, 'utf8');
  const timestamp = String(timestampSeconds);
  const message = canonicalSignatureMessage(timestamp, rawBody);
  const signature = computeHmacSha256(secret, message);
  return { rawBody, timestamp, signature };
}

const NOW_MS = 1_800_000_000_000; // instant fixe : tests strictement déterministes
const NOW_S = Math.floor(NOW_MS / 1000);

describe('parseProvidedSignature', () => {
  it('accepte le préfixe sha256= et le digest nu', () => {
    const hex = 'a'.repeat(64);
    expect(parseProvidedSignature(`sha256=${hex}`)).toEqual({ ok: true, hex });
    expect(parseProvidedSignature(hex)).toEqual({ ok: true, hex });
    expect(parseProvidedSignature(hex.toUpperCase())).toEqual({ ok: true, hex });
  });

  it('refuse une signature absente', () => {
    expect(parseProvidedSignature(null)).toEqual({ ok: false, code: 'MISSING_SIGNATURE' });
    expect(parseProvidedSignature('   ')).toEqual({ ok: false, code: 'MISSING_SIGNATURE' });
  });

  it('refuse un algorithme annoncé autre que sha256', () => {
    expect(parseProvidedSignature(`md5=${'a'.repeat(32)}`)).toEqual({ ok: false, code: 'ALGORITHM_MISMATCH' });
    expect(parseProvidedSignature(`sha1=${'a'.repeat(40)}`)).toEqual({ ok: false, code: 'ALGORITHM_MISMATCH' });
  });

  it('refuse un digest de mauvaise longueur ou non hexadécimal', () => {
    expect(parseProvidedSignature('abc')).toEqual({ ok: false, code: 'MALFORMED_SIGNATURE' });
    expect(parseProvidedSignature('z'.repeat(64))).toEqual({ ok: false, code: 'MALFORMED_SIGNATURE' });
  });
});

describe('parseProviderTimestamp', () => {
  it('accepte les secondes epoch, les millisecondes et le RFC 3339', () => {
    expect(parseProviderTimestamp('1800000000')).toMatchObject({ ok: true, ms: 1_800_000_000_000 });
    expect(parseProviderTimestamp('1800000000000')).toMatchObject({ ok: true, ms: 1_800_000_000_000 });
    expect(parseProviderTimestamp('2027-01-15T08:00:00Z')).toMatchObject({ ok: true });
  });

  it('refuse un horodatage absent ou illisible', () => {
    expect(parseProviderTimestamp(null)).toEqual({ ok: false, code: 'MISSING_TIMESTAMP' });
    expect(parseProviderTimestamp('hier')).toEqual({ ok: false, code: 'MALFORMED_TIMESTAMP' });
    expect(parseProviderTimestamp('18000000')).toEqual({ ok: false, code: 'MALFORMED_TIMESTAMP' });
  });
});

describe('withinReplayWindow — fenêtre anti-rejeu', () => {
  it('accepte un horodatage dans la fenêtre', () => {
    expect(withinReplayWindow(NOW_MS - 1000, NOW_MS, WINDOW_MS, SKEW_MS)).toBe(true);
    expect(withinReplayWindow(NOW_MS, NOW_MS, WINDOW_MS, SKEW_MS)).toBe(true);
  });

  it('refuse un horodatage plus ancien que la fenêtre + tolérance', () => {
    expect(withinReplayWindow(NOW_MS - WINDOW_MS - SKEW_MS - 1, NOW_MS, WINDOW_MS, SKEW_MS)).toBe(false);
  });

  it('accepte la borne exacte de la fenêtre', () => {
    expect(withinReplayWindow(NOW_MS - WINDOW_MS - SKEW_MS, NOW_MS, WINDOW_MS, SKEW_MS)).toBe(true);
  });

  it('refuse un horodatage trop dans le futur', () => {
    expect(withinReplayWindow(NOW_MS + SKEW_MS + 1, NOW_MS, WINDOW_MS, SKEW_MS)).toBe(false);
    expect(withinReplayWindow(NOW_MS + SKEW_MS, NOW_MS, WINDOW_MS, SKEW_MS)).toBe(true);
  });

  it('refuse une fenêtre non positive (configuration invalide, fail-closed)', () => {
    expect(withinReplayWindow(NOW_MS, NOW_MS, 0, SKEW_MS)).toBe(false);
    expect(withinReplayWindow(NOW_MS, NOW_MS, -1000, SKEW_MS)).toBe(false);
  });

  it('refuse des valeurs non finies', () => {
    expect(withinReplayWindow(Number.NaN, NOW_MS, WINDOW_MS, SKEW_MS)).toBe(false);
  });
});

describe('constantTimeEqual', () => {
  it('compare correctement deux sceaux identiques et divergents', () => {
    const a = 'a'.repeat(64);
    expect(constantTimeEqual(a, a)).toBe(true);
    expect(constantTimeEqual(a, 'b'.repeat(64))).toBe(false);
  });

  it('refuse des longueurs différentes sans lever', () => {
    expect(constantTimeEqual('a'.repeat(64), 'a'.repeat(62))).toBe(false);
  });
});

describe('verifySignatureWithKey — verdict complet', () => {
  it('accepte une signature valide et retourne l’horodatage normalisé', () => {
    const request = signedRequest('{"id":"evt-1"}', NOW_S);
    const verdict = verifySignatureWithKey(policy, key, {
      rawBody: request.rawBody,
      providedSignature: `sha256=${request.signature}`,
      providedTimestamp: request.timestamp,
      nowMs: NOW_MS
    });
    expect(verdict.valid).toBe(true);
    expect(verdict.code).toBe('VALID');
    expect(verdict.providerTimestamp).toBe(new Date(NOW_MS).toISOString());
  });

  it('REJETTE une signature forgée avec un autre secret', () => {
    const request = signedRequest('{"id":"evt-1"}', NOW_S, Buffer.from('mauvais-secret'));
    const verdict = verifySignatureWithKey(policy, key, {
      rawBody: request.rawBody,
      providedSignature: request.signature,
      providedTimestamp: request.timestamp,
      nowMs: NOW_MS
    });
    expect(verdict.valid).toBe(false);
    expect(verdict.code).toBe('SIGNATURE_MISMATCH');
  });

  it('REJETTE un corps modifié d’un seul octet', () => {
    const request = signedRequest('{"id":"evt-1","amount":"100.00"}', NOW_S);
    const tampered = Buffer.from('{"id":"evt-1","amount":"900.00"}', 'utf8');
    const verdict = verifySignatureWithKey(policy, key, {
      rawBody: tampered,
      providedSignature: request.signature,
      providedTimestamp: request.timestamp,
      nowMs: NOW_MS
    });
    expect(verdict.valid).toBe(false);
    expect(verdict.code).toBe('SIGNATURE_MISMATCH');
  });

  it('REJETTE un rejeu hors fenêtre même si la signature est parfaitement valide', () => {
    const oldTimestamp = NOW_S - 3600; // une heure plus tôt
    const request = signedRequest('{"id":"evt-1"}', oldTimestamp);
    const verdict = verifySignatureWithKey(policy, key, {
      rawBody: request.rawBody,
      providedSignature: request.signature,
      providedTimestamp: request.timestamp,
      nowMs: NOW_MS
    });
    expect(verdict.valid).toBe(false);
    expect(verdict.code).toBe('TIMESTAMP_OUT_OF_WINDOW');
  });

  it('refuse une signature absente avant tout calcul', () => {
    const request = signedRequest('{}', NOW_S);
    const verdict = verifySignatureWithKey(policy, key, {
      rawBody: request.rawBody,
      providedSignature: null,
      providedTimestamp: request.timestamp,
      nowMs: NOW_MS
    });
    expect(verdict.code).toBe('MISSING_SIGNATURE');
  });

  it('refuse un horodatage absent', () => {
    const request = signedRequest('{}', NOW_S);
    const verdict = verifySignatureWithKey(policy, key, {
      rawBody: request.rawBody,
      providedSignature: request.signature,
      providedTimestamp: null,
      nowMs: NOW_MS
    });
    expect(verdict.code).toBe('MISSING_TIMESTAMP');
  });

  it('refuse Transit (non vérifiable localement) au lieu d’accepter par défaut', () => {
    const request = signedRequest('{}', NOW_S);
    const transitKey: SignatureKeyMaterial = { secret: null, transitKeyName: 'pay02-webhook-signing', keyVersion: 'transit' };
    const verdict = verifySignatureWithKey(policy, transitKey, {
      rawBody: request.rawBody,
      providedSignature: request.signature,
      providedTimestamp: request.timestamp,
      nowMs: NOW_MS
    });
    expect(verdict.valid).toBe(false);
    expect(verdict.code).toBe('KEY_UNAVAILABLE');
  });

  it('refuse une clé absente (fail-closed, jamais de faux positif)', () => {
    const request = signedRequest('{}', NOW_S);
    const verdict = verifySignatureWithKey(policy, { secret: null, transitKeyName: null, keyVersion: 'none' }, {
      rawBody: request.rawBody,
      providedSignature: request.signature,
      providedTimestamp: request.timestamp,
      nowMs: NOW_MS
    });
    expect(verdict.code).toBe('KEY_UNAVAILABLE');
  });

  it('signe le timestamp BRUT reçu : une forme équivalente mais différente invalide le sceau', () => {
    // Le fournisseur a signé « 1800000000 » ; envoyer « 1800000000.0 » change
    // le message canonique et doit être refusé — pas d'interprétation permissive.
    const request = signedRequest('{}', NOW_S);
    const verdict = verifySignatureWithKey(policy, key, {
      rawBody: request.rawBody,
      providedSignature: request.signature,
      providedTimestamp: `${NOW_S}.0`,
      nowMs: NOW_MS
    });
    expect(verdict.valid).toBe(false);
    expect(['MALFORMED_TIMESTAMP', 'SIGNATURE_MISMATCH']).toContain(verdict.code);
  });

  it('le message canonique inclut le séparateur et les octets exacts', () => {
    const message = canonicalSignatureMessage('abc', Buffer.from('{"x":1}'));
    expect(message.toString('utf8')).toBe('abc.{"x":1}');
  });
});
