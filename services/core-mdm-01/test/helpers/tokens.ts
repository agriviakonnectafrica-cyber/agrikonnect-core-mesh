import { readFileSync } from 'node:fs';

const testRoot = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';

export type MdmClient = 'core-mdm-01-editor' | 'core-mdm-01-validator' | 'core-mdm-01-publisher' | 'core-mdm-01-reader' | 'core-mdm-01-editor-validator';

export async function m2mToken(clientId: MdmClient): Promise<string> {
  const secrets = JSON.parse(readFileSync(`${testRoot}/secrets/mdm-01-m2m-clients.json`, 'utf8')) as Record<string, string>;
  const secret = secrets[clientId];
  if (!secret) throw new Error(`Secret de test absent pour ${clientId}`);
  const response = await fetch('http://127.0.0.1:18080/realms/agrikonnect-test/protocol/openid-connect/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: secret })
  });
  if (!response.ok) throw new Error(`Émission de jeton refusée pour ${clientId} : ${response.status}`);
  const body = await response.json() as { access_token?: string };
  if (!body.access_token) throw new Error(`Jeton absent pour ${clientId}`);
  return body.access_token;
}

export async function allTokens(): Promise<Record<'editor' | 'validator' | 'publisher' | 'reader' | 'editorValidator', string>> {
  const [editor, validator, publisher, reader, editorValidator] = await Promise.all([
    m2mToken('core-mdm-01-editor'),
    m2mToken('core-mdm-01-validator'),
    m2mToken('core-mdm-01-publisher'),
    m2mToken('core-mdm-01-reader'),
    m2mToken('core-mdm-01-editor-validator')
  ]);
  return { editor, validator, publisher, reader, editorValidator };
}
