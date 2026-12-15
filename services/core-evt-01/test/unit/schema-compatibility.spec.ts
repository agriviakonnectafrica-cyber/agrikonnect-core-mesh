import { assertCompatible, evaluateCompatibility } from '../../src/domain/schema-compatibility';

/**
 * Moteur de compatibilité JSON Schema 2020-12 (D03/D04 / RES-15).
 *
 * Le scénario central du Lot 4 est explicite :
 *   - AJOUT d'un champ OPTIONNEL  en 1.1.0 → PASS (BACKWARD) ;
 *   - SUPPRESSION d'un champ REQUIS en 1.1.0 → REFUS (422 SCHEMA_INCOMPATIBLE).
 */
const base = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  type: 'object',
  additionalProperties: false,
  required: ['eventDefinitionId', 'eventCode', 'status'],
  properties: {
    eventDefinitionId: { type: 'string', format: 'uuid' },
    eventCode: { type: 'string', minLength: 5 },
    status: { type: 'string', enum: ['DRAFT', 'PUBLISHED'] },
    description: { type: 'string' }
  }
};

describe('BACKWARD (défaut RES-15)', () => {
  it('PASS : ajout d’un champ OPTIONNEL en 1.1.0', () => {
    const next = {
      ...base,
      properties: { ...base.properties, owningService: { type: 'string' } }
    };
    const report = evaluateCompatibility({ mode: 'BACKWARD', previous: base, next, firstVersion: false, majorChange: false });
    expect(report.compatible).toBe(true);
    expect(report.issues).toEqual([]);
    expect(report.comparedNodes).toBeGreaterThan(3);
  });

  it('REFUS : ajout d’un champ OBLIGATOIRE (casse les anciens documents)', () => {
    const next = {
      ...base,
      required: [...base.required, 'owningService'],
      properties: { ...base.properties, owningService: { type: 'string' } }
    };
    const report = evaluateCompatibility({ mode: 'BACKWARD', previous: base, next, firstVersion: false, majorChange: false });
    expect(report.compatible).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain('REQUIRED_ADDED');
    expect(report.issues[0]!.message).toContain('obligatoire');
  });

  it('REFUS : suppression d’une propriété déclarée (additionalProperties=false)', () => {
    const { eventCode: _removed, ...remaining } = base.properties;
    const next = {
      ...base,
      required: base.required.filter((key) => key !== 'eventCode'),
      properties: remaining
    };
    const report = evaluateCompatibility({ mode: 'BACKWARD', previous: base, next, firstVersion: false, majorChange: false });
    expect(report.compatible).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain('PROPERTY_REMOVED');
  });

  it('REFUS : suppression d’un champ optionnel quand additionalProperties=false', () => {
    const { description: _removed, ...remaining } = base.properties;
    const next = { ...base, properties: remaining };
    const report = evaluateCompatibility({ mode: 'BACKWARD', previous: base, next, firstVersion: false, majorChange: false });
    expect(report.compatible).toBe(false);
    expect(report.issues[0]!.pointer).toContain('/properties/description');
  });

  it('REFUS : type changé', () => {
    const next = { ...base, properties: { ...base.properties, eventCode: { type: 'integer' } } };
    const report = evaluateCompatibility({ mode: 'BACKWARD', previous: base, next, firstVersion: false, majorChange: false });
    expect(report.compatible).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain('TYPE_RESTRICTED');
  });

  it('REFUS : valeur d’enum retirée', () => {
    const next = { ...base, properties: { ...base.properties, status: { type: 'string', enum: ['DRAFT'] } } };
    const report = evaluateCompatibility({ mode: 'BACKWARD', previous: base, next, firstVersion: false, majorChange: false });
    expect(report.compatible).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain('ENUM_VALUE_REMOVED');
  });

  it('REFUS : borne resserrée (maxLength)', () => {
    const next = { ...base, properties: { ...base.properties, eventCode: { type: 'string', minLength: 5, maxLength: 10 } } };
    const report = evaluateCompatibility({ mode: 'BACKWARD', previous: base, next, firstVersion: false, majorChange: false });
    expect(report.compatible).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain('BOUND_TIGHTENED');
  });

  it('REFUS : additionalProperties passé à false', () => {
    const open = { ...base, additionalProperties: true };
    const report = evaluateCompatibility({
      mode: 'BACKWARD', previous: open, next: { ...base, additionalProperties: false }, firstVersion: false, majorChange: false
    });
    expect(report.compatible).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain('ADDITIONAL_PROPERTIES_RESTRICTED');
  });

  it('REFUS : pattern ou format modifié (indécidable → fail-closed)', () => {
    for (const patch of [{ pattern: '^[A-Z]+$' }, { format: 'date-time' }]) {
      const next = { ...base, properties: { ...base.properties, eventCode: { type: 'string', minLength: 5, ...patch } } };
      const report = evaluateCompatibility({ mode: 'BACKWARD', previous: base, next, firstVersion: false, majorChange: false });
      expect(report.compatible).toBe(false);
    }
  });

  it('PASS : élargissement d’enum et ajout de propriété optionnelle imbriquée', () => {
    const next = {
      ...base,
      properties: {
        ...base.properties,
        status: { type: 'string', enum: ['DRAFT', 'PUBLISHED', 'DEPRECATED'] },
        metadata: { type: 'object', properties: { tag: { type: 'string' } } }
      }
    };
    const report = evaluateCompatibility({ mode: 'BACKWARD', previous: base, next, firstVersion: false, majorChange: false });
    expect(report.compatible).toBe(true);
  });
});

describe('FORWARD et FULL', () => {
  it('FORWARD : suppression d’un champ optionnel est compatible, ajout requis ne l’est pas', () => {
    const { description: _removed, ...remaining } = base.properties;
    const shrunk = { ...base, properties: remaining };
    const forwardOk = evaluateCompatibility({ mode: 'FORWARD', previous: base, next: shrunk, firstVersion: false, majorChange: false });
    expect(forwardOk.compatible).toBe(true);

    const grown = {
      ...base,
      required: [...base.required, 'owningService'],
      properties: { ...base.properties, owningService: { type: 'string' } }
    };
    const forwardRefused = evaluateCompatibility({ mode: 'FORWARD', previous: base, next: grown, firstVersion: false, majorChange: false });
    expect(forwardRefused.compatible).toBe(false);
  });

  it('FULL exige les deux sens : une asymétrie suffit à refuser', () => {
    // CAS 1 — nouveau champ OBLIGATOIRE sur un objet FERMÉ : les documents de
    // l'ancien schéma deviennent invalides (le nouveau exige `owningService`),
    // donc BACKWARD et FORWARD refusent tous deux, et FULL aussi.
    const grown = {
      ...base,
      required: [...base.required, 'owningService'],
      properties: { ...base.properties, owningService: { type: 'string' } }
    };
    expect(evaluateCompatibility({ mode: 'BACKWARD', previous: base, next: grown, firstVersion: false, majorChange: false }).compatible).toBe(false);
    expect(evaluateCompatibility({ mode: 'FORWARD', previous: base, next: grown, firstVersion: false, majorChange: false }).compatible).toBe(false);
    expect(evaluateCompatibility({ mode: 'FULL', previous: base, next: grown, firstVersion: false, majorChange: false }).compatible).toBe(false);

    // CAS 2 — propriété OPTIONNELLE supprimée dans un objet OUVERT :
    //   BACKWARD accepte (les documents qui la portaient restent valides : la clé
    //   devient libre, donc autorisée) ;
    //   FORWARD refuse (la clé n'est plus typée : un document du NOUVEAU schéma
    //   peut y mettre n'importe quelle valeur que l'ANCIEN interdisait).
    const open = { ...base, additionalProperties: true };
    const { description: _dropped, ...remaining } = open.properties;
    const shrunk = { ...open, properties: remaining };
    expect(evaluateCompatibility({ mode: 'BACKWARD', previous: open, next: shrunk, firstVersion: false, majorChange: false }).compatible).toBe(true);
    expect(evaluateCompatibility({ mode: 'FORWARD', previous: open, next: shrunk, firstVersion: false, majorChange: false }).compatible).toBe(false);
    expect(evaluateCompatibility({ mode: 'FULL', previous: open, next: shrunk, firstVersion: false, majorChange: false }).compatible).toBe(false);
  });
});

describe('Gardes-fous', () => {
  it('première version : aucune comparaison possible, publication autorisée', () => {
    const report = evaluateCompatibility({ mode: 'BACKWARD', previous: {}, next: base, firstVersion: true, majorChange: false });
    expect(report.compatible).toBe(true);
    expect(report.comparedNodes).toBe(0);
  });

  it('montée MAJOR interdite sur une définition existante (D02)', () => {
    const report = evaluateCompatibility({
      mode: 'BACKWARD', previous: base, next: { ...base, type: 'string' }, firstVersion: false, majorChange: true
    });
    expect(report.compatible).toBe(false);
    expect(report.issues[0]!.code).toBe('MAJOR_CHANGE_FORBIDDEN');
  });

  it('assertCompatible lève 422 SCHEMA_INCOMPATIBLE avec les anomalies', () => {
    const report = evaluateCompatibility({
      mode: 'BACKWARD', previous: base,
      next: { ...base, required: [...base.required, 'x'] }, firstVersion: false, majorChange: false
    });
    try {
      assertCompatible(report);
      throw new Error('assertCompatible aurait dû lever.');
    } catch (error) {
      const candidate = error as { statusCode?: number; code?: string; message?: string };
      expect(candidate.code).toBe('SCHEMA_INCOMPATIBLE');
      expect(candidate.statusCode).toBe(422);
      expect(candidate.message).toContain('incompatible');
    }
  });

  it('$ref modifié = rupture (fail-closed)', () => {
    const previous = { type: 'object', properties: { a: { $ref: '#/$defs/A' } } };
    const next = { type: 'object', properties: { a: { $ref: '#/$defs/B' } } };
    const report = evaluateCompatibility({ mode: 'BACKWARD', previous, next, firstVersion: false, majorChange: false });
    expect(report.compatible).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain('REF_CHANGED');
  });

  it('mot de composition modifié (oneOf) = rupture', () => {
    const previous = { type: 'object', oneOf: [{ type: 'string' }, { type: 'number' }] };
    const next = { type: 'object', oneOf: [{ type: 'string' }] };
    const report = evaluateCompatibility({ mode: 'BACKWARD', previous, next, firstVersion: false, majorChange: false });
    expect(report.compatible).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain('COMPOSITION_CHANGED');
  });
});
