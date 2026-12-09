// What the spec makes the MCP server's job: 401 with a challenge, RFC 9728
// metadata, and only tokens issued for this server.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { listNotes } from '../src/probes.ts';
import { type Stack, startStack } from '../src/stack.ts';

let stack: Stack;
before(async () => {
  stack = await startStack('exchange');
});
after(() => stack.close());

const post = (token?: string) =>
  fetch(stack.mcp.resource, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });

test('no token: 401 with a challenge that points at the resource metadata', async () => {
  const response = await post();
  assert.equal(response.status, 401);
  assert.match(
    response.headers.get('www-authenticate') ?? '',
    /^Bearer .*resource_metadata="[^"]+\/\.well-known\/oauth-protected-resource\/mcp"/,
  );
});

test('the RFC 9728 document names this server and its authorization server', async () => {
  const response = await fetch(`${stack.mcp.url}/.well-known/oauth-protected-resource/mcp`);
  assert.deepEqual(await response.json(), {
    resource: stack.mcp.resource,
    authorization_servers: [stack.as.issuer],
  });
});

test('a token issued for the notes API itself is refused at the MCP server', async () => {
  const token = await stack.as.mint({ sub: 'alice', aud: stack.api.url, clientId: 'web' });
  assert.equal((await post(token)).status, 401);
});

test('an expired token is refused', async () => {
  const token = await stack.as.mint({
    sub: 'alice',
    aud: stack.mcp.resource,
    clientId: 'claude',
    ttl: -10,
  });
  assert.equal((await post(token)).status, 401);
});

test("Alice's own token for the MCP server lists her three notes", async () => {
  const token = await stack.as.mint({ sub: 'alice', aud: stack.mcp.resource, clientId: 'claude' });
  const notes = await listNotes(stack, token);
  assert.deepEqual(
    notes.map((n) => n.owner),
    ['alice', 'alice', 'alice'],
  );
});

test('pass-through fails against an API that checks its audience', async () => {
  const strict = await startStack('passthrough', { apiChecksAudience: true });
  try {
    const token = await strict.as.mint({
      sub: 'alice',
      aud: strict.mcp.resource,
      clientId: 'claude',
    });
    await assert.rejects(listNotes(strict, token), /notes API answered 401/);
  } finally {
    await strict.close();
  }
});
