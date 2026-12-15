/**
 * Transformations (moteur déterministe) et VERSIONNEMENT STRICT.
 *
 * Exigence Lot 8 : « snapshot exact par exécution ». Une exécution doit
 * pouvoir être rejouée à l'identique même si la définition de transformation
 * a évolué depuis — l'empreinte fige version + règles.
 */
import {
  TRANSFORMATION_OPERATIONS,
  MAX_RULES_PER_TRANSFORMATION,
  validateTransformationRules,
  applyTransformation,
  transformationFingerprint,
  TransformationError,
  type TransformationRules
} from '../../src/domain/transformation';

function rules(version: string, r: unknown[]): TransformationRules {
  return validateTransformationRules({ version, rules: r });
}

const V = '1.0.0';

describe('catalogue des opérations', () => {
  it('est un vocabulaire fermé non vide', () => {
    expect(TRANSFORMATION_OPERATIONS.length).toBeGreaterThan(0);
    expect(new Set(TRANSFORMATION_OPERATIONS).size).toBe(TRANSFORMATION_OPERATIONS.length);
  });
});

describe('validation des règles', () => {
  it('accepte une règle minimale valide par opération', () => {
    for (const op of TRANSFORMATION_OPERATIONS) {
      const r: Record<string, unknown> = { operation: op, target: 'cible' };
      if (op === 'RENAME_FIELD' || op === 'COPY_FIELD') r.source = 'source';
      if (op === 'SET_CONSTANT' || op === 'DEFAULT_IF_NULL') r.value = 'v';
      if (op === 'CAST_TYPE') r.type = 'STRING';
      expect(() => rules(V, [r])).not.toThrow();
    }
  });

  it('rejette un objet non conforme', () => {
    expect(() => validateTransformationRules(null)).toThrow(TransformationError);
    expect(() => validateTransformationRules({})).toThrow(TransformationError);
    expect(() => validateTransformationRules({ version: V, rules: 'nope' })).toThrow(TransformationError);
  });

  it('exige une version (le versionnement n’est pas optionnel)', () => {
    expect(() => validateTransformationRules({ rules: [] })).toThrow(TransformationError);
    expect(() => validateTransformationRules({ version: '', rules: [] })).toThrow(TransformationError);
  });

  it('rejette une opération inconnue (pas d’exécution implicite)', () => {
    expect(() => rules(V, [{ operation: 'EVAL_JS', target: 'x' }])).toThrow(TransformationError);
  });

  it('rejette au-delà du plafond de règles', () => {
    const trop = Array.from({ length: MAX_RULES_PER_TRANSFORMATION + 1 }, () => ({
      operation: 'SET_CONSTANT',
      target: 't',
      value: 'v'
    }));
    expect(() => rules(V, trop)).toThrow(TransformationError);
  });

  it('rejette une règle sans cible', () => {
    expect(() => rules(V, [{ operation: 'SET_CONSTANT', value: 'v' }])).toThrow(TransformationError);
  });

  it('rejette CAST_TYPE sans type valide', () => {
    expect(() => rules(V, [{ operation: 'CAST_TYPE', target: 'x', type: 'string' }])).toThrow(TransformationError);
  });

  it('rejette une double écriture de cible (hors constantes)', () => {
    expect(() =>
      rules(V, [
        { operation: 'UPPER_CASE', target: 'nom' },
        { operation: 'TRIM_STRING', target: 'nom' }
      ])
    ).toThrow(TransformationError);
  });

  it('les règles retournées sont figées (immuabilité du snapshot)', () => {
    const r = rules(V, [{ operation: 'SET_CONSTANT', target: 'x', value: '1' }]);
    expect(Object.isFrozen(r)).toBe(true);
    expect(Object.isFrozen(r.rules)).toBe(true);
  });
});

describe('application déterministe', () => {
  const jeu = rules(V, [
    { operation: 'SET_CONSTANT', target: 'origine', value: 'CORE' },
    { operation: 'DEFAULT_IF_NULL', target: 'pays', value: 'TN' },
    { operation: 'RENAME_FIELD', source: 'nom', target: 'raisonSociale' }
  ]);

  it('est pure : l’entrée n’est pas mutée', () => {
    const entree = Object.freeze({ id: 1, nom: 'ACME', pays: null });
    const copie = JSON.stringify(entree);
    applyTransformation(jeu, entree);
    expect(JSON.stringify(entree)).toBe(copie);
  });

  it('est déterministe : deux appels donnent le même résultat', () => {
    const entree = { id: 1, nom: 'ACME', pays: null };
    const a = applyTransformation(jeu, entree);
    const b = applyTransformation(jeu, entree);
    expect(a.output).toEqual(b.output);
    expect(a.appliedRules).toBe(b.appliedRules);
    expect(a.failedFields).toEqual(b.failedFields);
  });

  it('applique SET_CONSTANT, DEFAULT_IF_NULL et RENAME_FIELD', () => {
    const out = applyTransformation(jeu, { id: 1, nom: 'ACME', pays: null });
    expect(out.output.origine).toBe('CORE');
    expect(out.output.pays).toBe('TN');
    expect(out.output.raisonSociale).toBe('ACME');
    expect(out.failedFields).toEqual([]);
  });

  it('DEFAULT_IF_NULL ne remplace pas une valeur présente', () => {
    const out = applyTransformation(jeu, { pays: 'FR' });
    expect(out.output.pays).toBe('FR');
  });

  it('signale les champs en échec sans masquer l’incident', () => {
    const strictes = rules(V, [
      { operation: 'CAST_TYPE', source: 'montant', target: 'montant', type: 'NUMBER' }
    ]);
    const out = applyTransformation(strictes, { montant: 'pas-un-nombre' });
    expect(out.failedFields).toContain('montant');
  });
});

describe('VERSIONNEMENT STRICT — empreinte de snapshot', () => {
  const v1 = rules('1.0.0', [{ operation: 'SET_CONSTANT', target: 'v', value: '1' }]);
  const v2 = rules('2.0.0', [{ operation: 'SET_CONSTANT', target: 'v', value: '2' }]);

  it('deux versions différentes produisent des empreintes différentes', () => {
    expect(transformationFingerprint('1.0.0', v1)).not.toBe(transformationFingerprint('2.0.0', v1));
  });

  it('mêmes version + règles produisent la même empreinte (rejouabilité)', () => {
    expect(transformationFingerprint('1.0.0', v1)).toBe(transformationFingerprint('1.0.0', v1));
  });

  it('changer les règles change l’empreinte même à version constante', () => {
    const variante = rules('1.0.0', [{ operation: 'SET_CONSTANT', target: 'v', value: '2' }]);
    expect(transformationFingerprint('1.0.0', v1)).not.toBe(transformationFingerprint('1.0.0', variante));
  });

  it('l’ordre des règles est signifiant (pas de normalisation silencieuse)', () => {
    const ab = rules(V, [
      { operation: 'SET_CONSTANT', target: 'x', value: 'a' },
      { operation: 'SET_CONSTANT', target: 'x', value: 'b' }
    ]);
    const ba = rules(V, [
      { operation: 'SET_CONSTANT', target: 'x', value: 'b' },
      { operation: 'SET_CONSTANT', target: 'x', value: 'a' }
    ]);
    expect(transformationFingerprint(V, ab)).not.toBe(transformationFingerprint(V, ba));
  });

  it('le snapshot figé rejoue à l’identique après évolution de la définition', () => {
    // L'exécution capture (version, règles). La définition passe à v2 ensuite.
    const snapshot = { version: '1.0.0', rules: v1 };
    const sortieInitiale = applyTransformation(snapshot.rules, { id: 1 }).output;
    // … la définition évolue en v2, le snapshot n'est pas touché :
    const sortieRejouee = applyTransformation(snapshot.rules, { id: 1 }).output;
    expect(sortieRejouee).toEqual(sortieInitiale);
    expect(sortieRejouee.v).toBe('1');
    expect(transformationFingerprint(snapshot.version, snapshot.rules)).toBe(
      transformationFingerprint('1.0.0', v1)
    );
    // … et diffère de ce que produirait v2.
    expect(transformationFingerprint(snapshot.version, snapshot.rules)).not.toBe(
      transformationFingerprint('2.0.0', v2)
    );
  });
});
