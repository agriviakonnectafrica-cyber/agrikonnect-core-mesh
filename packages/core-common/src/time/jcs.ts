import canonicalize from 'canonicalize';

export function assertNfc(value: unknown, path = '$'): void {
  if (typeof value === 'string') {
    if (value.normalize('NFC') !== value) throw new Error(`Texte non NFC au chemin ${path}.`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNfc(item, `${path}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      assertNfc(key, `${path}.<key>`);
      assertNfc(item, `${path}.${key}`);
    }
  }
}

export function jcsBytes(value: unknown): Buffer {
  assertNfc(value);
  const encoded = canonicalize(value as never);
  if (encoded === undefined) throw new Error('Valeur non canonicalisable en JCS.');
  return Buffer.from(encoded, 'utf8');
}

export function jcsText(value: unknown): string {
  return jcsBytes(value).toString('utf8');
}