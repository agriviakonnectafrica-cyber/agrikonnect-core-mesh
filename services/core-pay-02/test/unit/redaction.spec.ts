/**
 * Expurgation et empreintes — tests unitaires.
 *
 * Enjeu : aucun secret, aucun jeton, aucun numéro de carte ne doit pouvoir
 * sortir par un log, un audit ou une réponse d'erreur — même si le champ qui le
 * porte est anodin (`note`, `description`) ou si la valeur est seulement
 * « ressemblante » à un jeton.
 */
import {
  extractNotificationType,
  extractOperationReferences,
  isSensitiveKey,
  payloadReferenceOf,
  payloadSha256,
  redact,
  redactSecretReference
} from '../../src/domain/redaction';

describe('payloadSha256', () => {
  it('produit une empreinte sha256 hex stable et conforme au format attendu', () => {
    const hash = payloadSha256(Buffer.from('{"a":1}', 'utf8'));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(payloadSha256(Buffer.from('{"a":1}', 'utf8'))).toBe(hash);
  });

  it('détecte une modification d’un seul octet', () => {
    const a = payloadSha256(Buffer.from('{"amount":"100"}', 'utf8'));
    const b = payloadSha256(Buffer.from('{"amount":"101"}', 'utf8'));
    expect(a).not.toBe(b);
  });
});

describe('payloadReferenceOf', () => {
  it('produit une référence non résolvable qui ne contient jamais le corps', () => {
    const hash = payloadSha256(Buffer.from('secret-body', 'utf8'));
    const ref = payloadReferenceOf('acme-pay', 'sandbox', hash);
    expect(ref).toBe(`vault://payments/webhooks/acme-pay/sandbox/${hash}`);
    expect(ref).not.toContain('secret-body');
  });

  it('neutralise les caractères non sûrs du code fournisseur', () => {
    const ref = payloadReferenceOf('../../etc/passwd', 'env/../x', 'a'.repeat(64));
    expect(ref).not.toContain('..');
    expect(ref.startsWith('vault://payments/webhooks/')).toBe(true);
  });
});

describe('isSensitiveKey', () => {
  it('reconnaît les champs sensibles sous toutes leurs écritures', () => {
    for (const key of ['password', 'client_secret', 'clientSecret', 'access_token', 'api-key', 'private_key', 'signature', 'cvv', 'iban']) {
      expect(isSensitiveKey(key)).toBe(true);
    }
  });

  it('laisse passer les champs métier légitimes', () => {
    for (const key of ['amount', 'currency', 'notificationType', 'receivedAt', 'payloadHash']) {
      expect(isSensitiveKey(key)).toBe(false);
    }
  });
});

describe('redact', () => {
  it('masque les champs sensibles en conservant la forme', () => {
    const result = redact({
      amount: '100.00',
      card_number: '4111111111111111',
      nested: { password: 'hunter2', currency: 'TND' }
    }) as Record<string, unknown>;
    expect(result.amount).toBe('100.00');
    expect(result.card_number).toBe('[REDACTED]');
    expect((result.nested as Record<string, unknown>).password).toBe('[REDACTED]');
    expect((result.nested as Record<string, unknown>).currency).toBe('TND');
  });

  it('masque une valeur ressemblant à un jeton même sous une clé anodine', () => {
    const result = redact({ note: 'Bearer FAKE-JWT-A-MASQUER' }) as Record<string, unknown>;
    expect(result.note).toBe('[REDACTED]');
  });

  it('masque une clé de type sk_live_', () => {
    const result = redact({ reference: 'sk_live_abcdef123456' }) as Record<string, unknown>;
    expect(result.reference).toBe('[REDACTED]');
  });

  it('parcourt les tableaux et borne la profondeur', () => {
    const result = redact([{ password: 'p' }, { ok: 1 }]) as Array<Record<string, unknown>>;
    expect(result[0]!.password).toBe('[REDACTED]');
    expect(result[1]!.ok).toBe(1);
  });

  it('tronque une valeur textuelle démesurée', () => {
    const result = redact({ blob: 'x'.repeat(5000) }) as Record<string, unknown>;
    expect(String(result.blob).endsWith('…[tronqué]')).toBe(true);
    expect(String(result.blob).length).toBeLessThanOrEqual(2020);
  });

  it('ne transforme jamais null/undefined en chaîne', () => {
    expect(redact(null)).toBeNull();
    expect(redact(undefined)).toBeUndefined();
  });
});

describe('redactSecretReference', () => {
  it('réduit un chemin à un préfixe exploitable sans divulguer la cible', () => {
    const rendered = redactSecretReference('agrikonnect/test/pay-02/providers/acme#webhook_secret');
    expect(rendered).not.toContain('/providers/acme');
    expect(rendered).toContain('webhook_secret');
  });
});

describe('extractOperationReferences — le DDL exige au moins une référence', () => {
  it('lit les formes externes usuelles', () => {
    expect(extractOperationReferences({ transactionId: 'TX-1' }).external).toBe('TX-1');
    expect(extractOperationReferences({ operationReference: 'OP-9' }).external).toBe('OP-9');
  });

  it('lit les formes internes', () => {
    expect(extractOperationReferences({ paymentOperationId: '01a2' }).internal).toBe('01a2');
  });

  it('retourne null des deux côtés si aucune référence exploitable', () => {
    const refs = extractOperationReferences({ foo: 'bar' });
    expect(refs.external).toBeNull();
    expect(refs.internal).toBeNull();
  });

  it('ignore une valeur non textuelle ou démesurée', () => {
    expect(extractOperationReferences({ reference: 42 }).external).toBeNull();
    expect(extractOperationReferences({ reference: 'x'.repeat(600) }).external).toBeNull();
  });
});

describe('extractNotificationType', () => {
  it('privilégie le champ explicite', () => {
    expect(extractNotificationType({ notificationType: 'payment.captured' }, 'repli')).toBe('payment.captured');
  });

  it('utilise le repli fourni quand le corps est muet', () => {
    expect(extractNotificationType({}, 'repli')).toBe('repli');
  });

  it('retourne null plutôt que d’inventer un type', () => {
    expect(extractNotificationType({}, null)).toBeNull();
  });
});
