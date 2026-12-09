// RFC 8693 at the authorization server: what the exchanged token carries, and
// which tokens it refuses to exchange.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { decodeJwt } from 'jose';
import { ACCESS_TOKEN_TYPE, TOKEN_EXCHANGE } from '../src/auth-server.ts';
import { type Stack, startStack } from '../src/stack.ts';

let stack: Stack;
before(async () => {
  stack = await startStack('exchange');
});
after(() => stack.close());

const exchange = (subjectToken: string, secret = 'mcp-secret-for-tests') =>
  fetch(`${stack.as.issuer}/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${Buffer.from(`notes-mcp:${secret}`).toString('base64')}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: TOKEN_EXCHANGE,
      subject_token: subjectToken,
      subject_token_type: ACCESS_TOKEN_TYPE,
      resource: stack.api.url,
    }),
  });

test('the exchanged token keeps Alice as sub, names the API as aud and the MCP server as actor', async () => {
  const token = await stack.as.mint({ sub: 'alice', aud: stack.mcp.resource, clientId: 'claude' });
  const response = await exchange(token);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { access_token: string; issued_token_type: string };
  assert.equal(body.issued_token_type, ACCESS_TOKEN_TYPE);
  const claims = decodeJwt(body.access_token);
  assert.equal(claims.sub, 'alice');
  assert.equal(claims.aud, stack.api.url);
  assert.deepEqual(claims.act, { sub: 'notes-mcp' });
});

test('a token issued for another app cannot be exchanged', async () => {
  const token = await stack.as.mint({
    sub: 'alice',
    aud: 'https://calendar.example',
    clientId: 'calendar',
  });
  const response = await exchange(token);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'invalid_grant' });
});

test('the exchange needs the MCP server to authenticate as itself', async () => {
  const token = await stack.as.mint({ sub: 'alice', aud: stack.mcp.resource, clientId: 'claude' });
  assert.equal((await exchange(token, 'wrong')).status, 401);
});
