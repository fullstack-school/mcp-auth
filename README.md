# mcp-auth

[![ci](https://github.com/fullstack-school/mcp-auth/actions/workflows/ci.yml/badge.svg)](https://github.com/fullstack-school/mcp-auth/actions/workflows/ci.yml) [![Node 24.7+](https://img.shields.io/badge/node-24.7%2B-2f6f4f)](https://nodejs.org) [![Article](https://img.shields.io/badge/article-fullstack.school-2f6f4f)](https://fullstack.school/mcp-server-authentication/) [![Open in Codespaces](https://img.shields.io/badge/open_in-Codespaces-24292f?logo=github&logoColor=white)](https://codespaces.new/fullstack-school/mcp-auth)

An MCP server in front of an existing notes API, built four ways on the MCP TypeScript SDK v2, with three probes that each count the notes a caller got without the right to.

<!-- run compare -->
```console
$ npm run -s matrix
variant           other-app token     Alice asks for Bob           MCP token at the API
passthrough       ✗ 3 notes returned  ✓ only Alice's notes         ✗ note deleted at the API
service-key-arg   ✓ refused (401)     ✗ 2 of Bob's notes returned  ✓ refused (401)
service-key-user  ✓ refused (401)     ✓ only Alice's notes         ✓ refused (401)
exchange          ✓ refused (401)     ✓ only Alice's notes         ✓ refused (401)
```

## What it shows

Measured on 9 December 2026 with `@modelcontextprotocol/server` 2.5.0 (MCP spec 2026-07-28) and jose 6.3.1, on an AMD EPYC 7B13 (Debian 13, Linux 6.12, Node 24.23.0). The article: [MCP server authentication: stop passing the user's token to your API](https://fullstack.school/mcp-server-authentication/).

- A server that forwards the client's token needs an API that skips its audience check. Then a token Alice gave a calendar app reads her 3 notes through the MCP server, and her MCP token deletes a note at the API directly, which no tool allows.
- Replacing pass-through with the server's own API key fixes both and opens a new hole: a `list_notes` tool with a `userId` argument returns Bob's 2 notes to Alice.
- Taking the user from the verified token, or exchanging the token for one issued to the API (RFC 8693), holds on all three probes. The exchange adds 0.75 to 0.79 ms per tool call at p50 against an authorization server on the same machine, in four runs of 500 calls.

## Run it

```bash
git clone https://github.com/fullstack-school/mcp-auth.git && cd mcp-auth
npm install
npm test          # every cell of the matrix, the 401 challenge, RFC 9728, the exchange
npm run matrix    # the table above, on fresh servers per cell
npm run matrix -- --variant passthrough   # one row
npm run bench     # list_notes through a connected client, service key vs exchange
```

Everything runs on 127.0.0.1 with no accounts and no Docker: the authorization server, the API and the MCP server start on free ports per test.

## Use it in your project

Set `expectedResource` on the SDK's `requireBearerAuth`, and fill `AuthInfo.resource` from the token's `aud` in your verifier. Without it the gate checks the signature and the expiry, and any audience gets through:

<!-- include: src/mcp-server.ts#gate -->
```ts
const verifier = {
  async verifyAccessToken(token: string): Promise<AuthInfo> {
    try {
      const { payload } = await jwtVerify(token, keys, { issuer: options.issuer });
      const aud = [payload.aud ?? []].flat();
      return {
        token,
        clientId: String(payload.client_id),
        scopes: [],
        expiresAt: payload.exp,
        // Report this server's audience if the token has it; the gate compares.
        resource: aud.includes(resource.href) ? resource : undefined,
        extra: { sub: payload.sub },
      };
    } catch {
      throw new OAuthError(OAuthErrorCode.InvalidToken, 'invalid token');
    }
  },
};

const gate = requireBearerAuth({
  verifier,
  resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource),
  // Optional in the SDK. Without it, a token for any audience gets through.
  expectedResource: options.variant === 'passthrough' ? undefined : resource,
});
```

Then take the user from the verified token inside each tool, never from an argument the model fills in:

<!-- include: src/mcp-server.ts#serviceKeyUser -->
```ts
server.registerTool(
  'list_notes',
  { description: "List the signed-in user's notes" },
  async () =>
    // The owner comes from the verified token, never from the arguments.
    text(await api(`/notes?owner=${encodeURIComponent(user)}`, await serviceToken())),
);
```

## How it works

`startStack(variant)` starts three servers: an authorization server that signs ES256 access tokens with an `aud` claim, the notes API (Alice has 3 notes, Bob has 2), and the MCP server with one tool, `list_notes`. The exchange variant trades the client's token for one whose audience is the API:

<!-- include: src/mcp-server.ts#exchange -->
```ts
// RFC 8693: trade the token the client sent us (audience: this MCP server)
// for one whose audience is the API. The user stays the token's `sub`.
const exchange = async (subjectToken: string) => {
  const t = await tokenRequest({
    grant_type: TOKEN_EXCHANGE,
    subject_token: subjectToken,
    subject_token_type: ACCESS_TOKEN_TYPE,
    resource: options.apiUrl,
  });
  return t.access_token;
};
```

| File | What it does |
|---|---|
| [src/auth-server.ts](src/auth-server.ts) | Tokens with `aud`, client credentials, RFC 8693 token exchange, the JWKS |
| [src/notes-api.ts](src/notes-api.ts) | The existing API: a user reads and deletes their own notes, a service client names the owner |
| [src/mcp-server.ts](src/mcp-server.ts) | The four variants, the gate and the RFC 9728 metadata |
| [src/probes.ts](src/probes.ts) | The three probes, each counting what the caller should not have got |
| [src/bench.ts](src/bench.ts) | Times `list_notes` with the service key and with the exchange |

## What the tests prove

- Pass-through leaks on two probes and holds on the third only because the API still scopes rows to the token's user.
- Pass-through fails outright (the API answers 401) when the API checks its own audience.
- The service key with a `userId` argument refuses foreign tokens and still returns Bob's notes to Alice.
- With no token the server answers 401 with a `resource_metadata` challenge, and its RFC 9728 document names the authorization server.
- A token issued for the API itself, or an expired one, is refused at the MCP server.
- The exchanged token keeps Alice as `sub`, names the API as `aud` and the MCP server in `act`. The authorization server refuses to exchange a token issued for another app.

## Limits

- The authorization server skips the browser half of OAuth (authorize, PKCE, consent, client registration): tests mint the token a finished sign-in would give. Use your identity provider in production.
- No scopes: every probe here is about audience and owner. Scopes narrow what a token may do on top of that.
- The bench runs everything on one machine. A real identity provider adds a network round trip per exchange, so cache the exchanged token for its lifetime.
- One SDK version (2.5.0). `expectedResource` is in `@modelcontextprotocol/server`; check that your framework adapter passes it on.

MIT licence. Questions and corrections: [open an issue](https://github.com/fullstack-school/mcp-auth/issues).
