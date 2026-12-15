/**
 * Masquage intégral — aucun secret ni donnée financière sérialisable.
 */
import {
  DDL_FORBIDDEN_KEYS,
  MAX_LOGGED_STRING,
  REDACTED,
  hasDdlForbiddenKey,
  isFinancialKey,
  isSecretKey,
  redact,
  redactSecretReference,
  redactString
} from '../../src/domain/redaction';

describe('Masquage — détection des clés secrètes', () => {
  it('reconnaît les clés secrètes usuelles', () => {
    const secretKeys = [
      'password', 'passwd', 'secret', 'token', 'apiKey', 'api_key',
      'privateKey', 'private_key', 'clientSecret', 'client_secret',
      'credential', 'authorization', 'bearer', 'signature', 'hmac',
      'pin', 'cvv', 'pan', 'card_number', 'iban', 'msisdn', 'phone'
    ];
    for (const key of secretKeys) expect(isSecretKey(key)).toBe(true);
  });

  it('est insensible à la casse et à la ponctuation', () => {
    expect(isSecretKey('API_KEY')).toBe(true);
    expect(isSecretKey('Api-Key')).toBe(true);
    expect(isSecretKey('client.secret')).toBe(true);
    expect(isSecretKey('X-Authorization')).toBe(true);
  });

  it('ne marque pas les clés métier anodines', () => {
    for (const key of ['operationReference', 'providerCode', 'status', 'currency']) {
      expect(isSecretKey(key)).toBe(false);
    }
  });

  it('détecte les clés financières', () => {
    for (const key of ['amount', 'currency', 'iban', 'pan', 'cardNumber', 'msisdn', 'balance']) {
      expect(isFinancialKey(key)).toBe(true);
    }
  });
});

describe('Masquage — redact', () => {
  it('remplace intégralement les valeurs secrètes', () => {
    const output = redact({ apiKey: 'FAKE-KEY-abcdef123456', password: 'FAKE-PW-VALUE-123', operationReference: 'OP-1' }) as Record<string, unknown>;
    expect(output.apiKey).toBe(REDACTED);
    expect(output.password).toBe(REDACTED);
    expect(output.operationReference).toBe('OP-1');
  });

  it('ne divulgue jamais de fragment d’un secret', () => {
    const secret = 'FAKE-KEY-SUPERSECRETVALUE0123456789'; // valeur factice de test
    const output = JSON.stringify(redact({ apiKey: secret, nested: { token: secret } }));
    expect(output).not.toContain('SUPERSECRET');
    expect(output).not.toContain('FAKE-KEY');
  });

  it('masque récursivement dans les objets imbriqués et les tableaux', () => {
    const output = redact({
      level1: { level2: { clientSecret: 'abc', safe: 'ok' } },
      list: [{ token: 't1' }, { password: 'p1' }, { operationReference: 'OP-2' }]
    }) as Record<string, any>;
    expect(output.level1.level2.clientSecret).toBe(REDACTED);
    expect(output.level1.level2.safe).toBe('ok');
    expect(output.list[0].token).toBe(REDACTED);
    expect(output.list[1].password).toBe(REDACTED);
    expect(output.list[2].operationReference).toBe('OP-2');
  });

  it('tronque les chaînes longues', () => {
    const long = 'x'.repeat(MAX_LOGGED_STRING + 50);
    const output = redact({ safe: long }) as Record<string, string>;
    expect(output.safe.length).toBeLessThanOrEqual(MAX_LOGGED_STRING + 1);
    expect(output.safe.endsWith('…')).toBe(true);
  });

  it('borne la profondeur', () => {
    let deep: Record<string, unknown> = { leaf: 'x' };
    for (let i = 0; i < 20; i += 1) deep = { child: deep };
    const output = JSON.stringify(redact(deep));
    expect(output).toContain('TRUNCATED_DEPTH');
  });

  it('borne le nombre de clés', () => {
    const wide: Record<string, unknown> = {};
    for (let i = 0; i < 300; i += 1) wide[`k${i}`] = i;
    const output = redact(wide) as Record<string, unknown>;
    expect(output._truncated).toBe(true);
    expect(Object.keys(output).length).toBeLessThanOrEqual(101);
  });

  it('convertit les bigint sans perte d’exactitude', () => {
    const output = redact({ minorUnits: 9007199254740993n }) as Record<string, string>;
    expect(output.minorUnits).toBe('9007199254740993');
  });
});

describe('Masquage — redactString', () => {
  it('neutralise un jeton Bearer dans un journal', () => {
    const logged = redactString('Authorization: Bearer FAKE.jwt.SIGNATURE');
    expect(logged).not.toContain('FAKE.jwt.SIGNATURE');
    expect(logged).toContain(REDACTED);
  });

  it('laisse passer une chaîne anodine', () => {
    expect(redactString('OP-123 fournisseur indisponible')).toBe('OP-123 fournisseur indisponible');
  });
});

describe('Masquage — secret_ref', () => {
  it('conserve le champ mais masque le chemin intermédiaire', () => {
    const masked = redactSecretReference('secret/data/agrikonnect/test/pay/testpsp#api_key');
    expect(masked).toContain('#api_key');
    expect(masked).toContain('…');
    expect(masked).not.toContain('agrikonnect/test/pay');
  });

  it('laisse un chemin court intact', () => {
    expect(redactSecretReference('a/b#f')).toBe('a/b#f');
  });
});

describe('Masquage — contrainte DDL ck_no_inline_secret', () => {
  it('détecte les clés interdites par le DDL', () => {
    expect(DDL_FORBIDDEN_KEYS).toEqual(['password', 'secret', 'token', 'private_key', 'client_secret']);
    expect(hasDdlForbiddenKey({ password: 'x' })).toBe(true);
    expect(hasDdlForbiddenKey({ SECRET: 'x' })).toBe(true);
    expect(hasDdlForbiddenKey({ token: 'x' })).toBe(true);
    expect(hasDdlForbiddenKey({ private_key: 'x' })).toBe(true);
    expect(hasDdlForbiddenKey({ client_secret: 'x' })).toBe(true);
  });

  it('accepte une configuration sans secret en clair', () => {
    expect(hasDdlForbiddenKey({ endpoint: 'https://psp', timeoutMs: 15000 })).toBe(false);
  });
});
