import { readFileSync } from 'node:fs';

const testRoot = process.env.TEST_ROOT ?? '/tmp/agrikonnect-core-mesh-test';

export type Mdm2Client =
  | 'core-mdm-02-editor' | 'core-mdm-02-validator' | 'core-mdm-02-resolver' | 'core-mdm-02-reader'
  | 'core-mdm-02-editor-validator' | 'core-mdm-02-editor-resolver';

export async function m2mToken(clientId: Mdm2Client): Promise<string> {
  const secrets = JSON.parse(readFileSync(`${testRoot}/secrets/mdm-02-m2m-clients.json`, 'utf8')) as Record<string, string>;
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

export async function allTokens(): Promise<Record<'editor' | 'validator' | 'resolver' | 'reader' | 'editorValidator' | 'editorResolver', string>> {
  const [editor, validator, resolver, reader, editorValidator, editorResolver] = await Promise.all([
    m2mToken('core-mdm-02-editor'),
    m2mToken('core-mdm-02-validator'),
    m2mToken('core-mdm-02-resolver'),
    m2mToken('core-mdm-02-reader'),
    m2mToken('core-mdm-02-editor-validator'),
    m2mToken('core-mdm-02-editor-resolver')
  ]);
  return { editor, validator, resolver, reader, editorValidator, editorResolver };
}
