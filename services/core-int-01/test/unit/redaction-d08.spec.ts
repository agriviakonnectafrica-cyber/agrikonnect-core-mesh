/**
 * Expurgation, secrets et D08.
 *
 * Deux exigences distinctes :
 *  - REDACTION : aucune valeur sensible ne sort vers l'audit, les logs, l'API.
 *  - D08 : l'erreur exposée suit le format socle, sans fuite d'interne.
 */
import {
  redact,
  REDACTED,
  containsForbiddenKey,
  redactCredentialReference,
  FORBIDDEN_PERSISTENCE_KEYS
} from '../../src/domain/redaction';
import { INT_ERROR_CODES, notFound, conflict, invalid, unprocessable } from '../../src/domain/int-errors';

describe('expurgation des valeurs sensibles', () => {
  it('masque les clés sensibles connues', () => {
    const out = redact({
      nom: 'ACME',
      password: 'hunter2',
      clientSecret: 's3cr3t',
      token: 'abc.def.ghi',
      apiKey: 'k-1234'
    }) as Record<string, unknown>;
    expect(out.nom).toBe('ACME');
    for (const k of ['password', 'clientSecret', 'token', 'apiKey']) {
      expect(out[k]).toBe(REDACTED);
    }
  });

  it('expurge récursivement dans les objets et tableaux imbriqués', () => {
    const out = redact({
      niveaux: [{ lien: { motDePasse: 'x' } }],
      liste: [{ authorization: 'Bearer zzz' }]
    }) as Record<string, any>;
    expect(out.niveaux[0].lien.motDePasse).toBe(REDACTED);
    expect(out.liste[0].authorization).toBe(REDACTED);
  });

  it('ne laisse passer aucune valeur secrète même sous clé neutre (defense in depth)', () => {
    const sortie = JSON.stringify(
      redact({ a: { b: { credential: 'v', secret: 'w', privateKey: 'k' } } })
    );
    expect(sortie).not.toContain('"v"');
    expect(sortie).not.toContain('"w"');
    expect(sortie).not.toContain('"k"');
  });

  it('conserve les scalaires non sensibles et gère les valeurs nulles', () => {
    expect(redact(null)).toBeNull();
    expect(redact(42)).toBe(42);
    expect(redact('texte')).toBe('texte');
    expect(redact({ vide: null })).toEqual({ vide: null });
  });

  it('résiste aux cycles (aucun dépassement de pile)', () => {
    const obj: Record<string, unknown> = { nom: 'x' };
    obj.soi = obj;
    expect(() => redact(obj)).not.toThrow();
  });
});

describe('clés interdites en persistance (aucun secret en base)', () => {
  it('détecte une clé interdite, y compris imbriquée', () => {
    expect(containsForbiddenKey({ password: 'x' })).toBe(true);
    expect(containsForbiddenKey({ a: { b: [{ token: 'x' }] } })).toBe(true);
  });

  it('accepte une structure propre', () => {
    expect(containsForbiddenKey({ integrationId: 'x', rules: [{ target: 'a' }] })).toBe(false);
  });

  it('la liste des clés interdites est non vide et normalisée', () => {
    expect(FORBIDDEN_PERSISTENCE_KEYS.length).toBeGreaterThan(0);
    for (const k of FORBIDDEN_PERSISTENCE_KEYS) {
      expect(k).toBe(k.toLowerCase());
    }
  });
});

describe('référence de credential exposée', () => {
  it('ne conserve que le préfixe du montage (4 caractères + ellipse)', () => {
    const ref = 'vault:secret/data/core/integration/erp-connector/credentials';
    const out = redactCredentialReference(ref);
    expect(out).toBe('vaul…');
    // Le chemin complet (donc l'emplacement du secret) n'est jamais exposé.
    expect(out).not.toContain('erp-connector');
    expect(out).not.toContain('credentials');
  });

  it('une référence très courte est entièrement masquée', () => {
    expect(redactCredentialReference('abc')).toBe('***');
    expect(redactCredentialReference('abcd')).toBe('***');
  });

  it('retourne null pour absence de référence', () => {
    expect(redactCredentialReference(null)).toBeNull();
    expect(redactCredentialReference(undefined)).toBeNull();
    expect(redactCredentialReference('')).toBeNull();
  });
});

describe('D08 — catalogue d’erreurs', () => {
  it('expose des codes stables, uniques et normalisés', () => {
    const codes = Object.values(INT_ERROR_CODES);
    expect(codes.length).toBeGreaterThan(0);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) expect(c).toMatch(/^[A-Z0-9_]+$/);
  });

  it('chaque fabrique produit une erreur D08 avec statut et code du catalogue', () => {
    const valeurs = Object.values(INT_ERROR_CODES) as string[];
    const produits = [
      notFound.integration('id-1'),
      notFound.connector('id-2'),
      notFound.transformation('id-3'),
      notFound.execution('id-4'),
      notFound.error('id-5'),
      conflict.illegalTransition('QUEUED', 'SUCCEEDED'),
      conflict.duplicateIntegration('CODE'),
      conflict.notExecutable('DRAFT'),
      conflict.transformationMismatch(),
      conflict.concurrentLimit(4),
      invalid.validation('message'),
      invalid.direction('SIDEWAYS'),
      invalid.inlineSecret('connector_configuration'),
      unprocessable.archived()
    ];
    for (const err of produits) {
      expect(valeurs).toContain(err.code);
      expect(err.statusCode).toBeGreaterThanOrEqual(400);
      expect(err.statusCode).toBeLessThan(600);
    }
  });

  it('les statuts correspondent à la famille du code', () => {
    expect(notFound.integration('x').statusCode).toBe(404);
    expect(conflict.illegalTransition('A', 'B').statusCode).toBe(409);
    expect(invalid.validation('x').statusCode).toBe(400);
    expect(unprocessable.archived().statusCode).toBe(422);
  });

  it('la limite de concurrence est marquée retryable (le client peut réessayer)', () => {
    expect(conflict.concurrentLimit(2).retryable).toBe(true);
  });

  it('aucune fabrique ne divulgue de secret : seuls des identifiants sont interpolés', () => {
    const err = invalid.inlineSecret('connector_configuration');
    expect(err.message).toContain('connector_configuration');
    expect(JSON.stringify(err)).not.toMatch(/hunter2|Bearer\s+[A-Za-z0-9]/);
  });
});
