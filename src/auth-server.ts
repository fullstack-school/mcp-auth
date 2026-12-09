// A small OAuth authorization server for the tests: ES256 JWT access tokens with
// an `aud` claim (RFC 8707), client credentials, and RFC 8693 token exchange.
// It skips the browser half (authorize, PKCE, consent): `mint` stands in for a
// finished sign-in. Use your identity provider in production.
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JWTPayload,
  jwtVerify,
  SignJWT,
} from 'jose';
import { json, type Running, serve } from './http.ts';

export const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
export const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';

export interface Client {
  secret: string;
  /** The resource whose tokens this client may exchange (its own audience). */
  resource: string;
  /** Resources it may ask for a token to (exchange or client credentials). */
  downstream: string[];
}

export interface AuthServer extends Running {
  issuer: string;
  jwksUri: string;
  /** Requests answered by the token endpoint, for the bench. */
  tokenRequests: () => number;
  registerClient: (id: string, client: Client) => void;
  /** A user's access token, as if they had just signed in through `clientId`. */
  mint: (claims: { sub: string; aud: string; clientId: string; ttl?: number }) => Promise<string>;
}

export async function startAuthServer(): Promise<AuthServer> {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'ES256', use: 'sig' };
  const keySet = createLocalJWKSet({ keys: [jwk] });
  const clients = new Map<string, Client>();
  let issuer = '';
  let count = 0;

  const sign = (payload: JWTPayload & { client_id: string }, aud: string, ttl = 300) =>
    new SignJWT(payload)
      .setProtectedHeader({ alg: 'ES256', kid: 'k1', typ: 'at+jwt' })
      .setIssuer(issuer)
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime(`${ttl}s`)
      .sign(privateKey);

  const authenticate = (request: Request): [string, Client] | undefined => {
    const header = request.headers.get('authorization') ?? '';
    if (!header.startsWith('Basic ')) return;
    const [id, secret] = Buffer.from(header.slice(6), 'base64').toString().split(':');
    const client = clients.get(id);
    return client && client.secret === secret ? [id, client] : undefined;
  };

  const running = await serve((base) => {
    issuer = base;
    return async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === '/.well-known/oauth-authorization-server') {
        return json({
          issuer,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          grant_types_supported: ['client_credentials', TOKEN_EXCHANGE],
          token_endpoint_auth_methods_supported: ['client_secret_basic'],
          code_challenge_methods_supported: ['S256'],
        });
      }
      if (pathname === '/jwks') return json({ keys: [jwk] });
      if (pathname !== '/token' || request.method !== 'POST')
        return json({ error: 'not_found' }, 404);

      count++;
      const caller = authenticate(request);
      if (!caller) return json({ error: 'invalid_client' }, 401);
      const [clientId, client] = caller;
      const form = new URLSearchParams(await request.text());
      const resource = form.get('resource') ?? '';
      if (!client.downstream.includes(resource)) return json({ error: 'invalid_target' }, 400);

      if (form.get('grant_type') === 'client_credentials') {
        const token = await sign({ sub: clientId, client_id: clientId }, resource);
        return json({ access_token: token, token_type: 'Bearer', expires_in: 300 });
      }

      if (form.get('grant_type') === TOKEN_EXCHANGE) {
        if (form.get('subject_token_type') !== ACCESS_TOKEN_TYPE)
          return json({ error: 'invalid_request' }, 400);
        try {
          // Only a token issued for the caller's own resource can be exchanged.
          const { payload } = await jwtVerify(form.get('subject_token') ?? '', keySet, {
            issuer,
            audience: client.resource,
          });
          const token = await sign(
            { sub: payload.sub, client_id: clientId, act: { sub: clientId } },
            resource,
            Math.max(1, (payload.exp ?? 0) - Math.floor(Date.now() / 1000)),
          );
          return json({
            access_token: token,
            issued_token_type: ACCESS_TOKEN_TYPE,
            token_type: 'Bearer',
            expires_in: 300,
          });
        } catch {
          return json({ error: 'invalid_grant' }, 400);
        }
      }
      return json({ error: 'unsupported_grant_type' }, 400);
    };
  });

  return {
    ...running,
    issuer,
    jwksUri: `${issuer}/jwks`,
    tokenRequests: () => count,
    registerClient: (id, client) => clients.set(id, client),
    mint: ({ sub, aud, clientId, ttl }) => sign({ sub, client_id: clientId }, aud, ttl),
  };
}
