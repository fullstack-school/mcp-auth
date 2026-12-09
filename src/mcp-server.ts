// The MCP server in front of the notes API, in four variants. Each has one
// tool, list_notes, and they differ only in how they check the incoming token
// and what they send to the API.
import {
  type AuthInfo,
  createMcpHandler,
  getOAuthProtectedResourceMetadataUrl,
  McpServer,
  OAuthError,
  OAuthErrorCode,
  oauthMetadataResponse,
  requireBearerAuth,
} from '@modelcontextprotocol/server';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import * as z from 'zod/v4';
import { ACCESS_TOKEN_TYPE, TOKEN_EXCHANGE } from './auth-server.ts';
import { type Running, serve } from './http.ts';

export const VARIANTS = ['passthrough', 'service-key-arg', 'service-key-user', 'exchange'] as const;
export type Variant = (typeof VARIANTS)[number];

export interface McpOptions {
  variant: Variant;
  issuer: string;
  jwksUri: string;
  apiUrl: string;
  clientId: string;
  clientSecret: string;
}

export interface McpRunning extends Running {
  /** The canonical URI clients ask the authorization server for (RFC 8707). */
  resource: string;
}

const text = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
});

export async function startMcpServer(options: McpOptions): Promise<McpRunning> {
  const keys = createRemoteJWKSet(new URL(options.jwksUri));
  const basic = `Basic ${Buffer.from(`${options.clientId}:${options.clientSecret}`).toString('base64')}`;

  const tokenRequest = async (form: Record<string, string>) => {
    const response = await fetch(`${options.issuer}/token`, {
      method: 'POST',
      headers: { authorization: basic, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form),
    });
    if (!response.ok) throw new Error(`token endpoint answered ${response.status}`);
    return (await response.json()) as { access_token: string; expires_in: number };
  };

  // The server's own credential, cached until a minute before it expires.
  let service: { token: string; until: number } | undefined;
  const serviceToken = async () => {
    if (!service || service.until < Date.now()) {
      const t = await tokenRequest({ grant_type: 'client_credentials', resource: options.apiUrl });
      service = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 };
    }
    return service.token;
  };

  // #region exchange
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
  // #endregion exchange

  const api = async (path: string, token: string) => {
    const response = await fetch(`${options.apiUrl}${path}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error(`notes API answered ${response.status}`);
    return response.json();
  };

  const buildServer = (authInfo: AuthInfo | undefined) => {
    const server = new McpServer({ name: 'notes', version: '1.0.0' });
    const user = authInfo?.extra?.sub as string;

    if (options.variant === 'passthrough') {
      // #region passthrough
      server.registerTool('list_notes', { description: "List the user's notes" }, async () =>
        // Forwards whatever token the client sent.
        text(await api('/notes', authInfo?.token ?? '')),
      );
      // #endregion passthrough
    }

    if (options.variant === 'service-key-arg') {
      // #region serviceKeyArg
      server.registerTool(
        'list_notes',
        { description: "List a user's notes", inputSchema: z.object({ userId: z.string() }) },
        // The model chooses userId; the API trusts the service key for any owner.
        async ({ userId }) =>
          text(await api(`/notes?owner=${encodeURIComponent(userId)}`, await serviceToken())),
      );
      // #endregion serviceKeyArg
    }

    if (options.variant === 'service-key-user') {
      // #region serviceKeyUser
      server.registerTool(
        'list_notes',
        { description: "List the signed-in user's notes" },
        async () =>
          // The owner comes from the verified token, never from the arguments.
          text(await api(`/notes?owner=${encodeURIComponent(user)}`, await serviceToken())),
      );
      // #endregion serviceKeyUser
    }

    if (options.variant === 'exchange') {
      server.registerTool(
        'list_notes',
        { description: "List the signed-in user's notes" },
        async () => text(await api('/notes', await exchange(authInfo?.token ?? ''))),
      );
    }
    return server;
  };

  const handler = createMcpHandler(({ authInfo }) => buildServer(authInfo));

  const running = await serve((base) => {
    const resource = new URL(`${base}/mcp`);

    // #region gate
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
    // #endregion gate

    const oauthMetadata = {
      issuer: options.issuer,
      authorization_endpoint: `${options.issuer}/authorize`,
      token_endpoint: `${options.issuer}/token`,
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
    };

    return async (request: Request) => {
      const metadata = oauthMetadataResponse(request, {
        oauthMetadata,
        resourceServerUrl: resource,
      });
      if (metadata) return metadata;
      if (new URL(request.url).pathname !== '/mcp')
        return new Response('not found', { status: 404 });
      const auth = await gate(request);
      if (auth instanceof Response) return auth;
      return handler.fetch(request, { authInfo: auth });
    };
  });

  return { ...running, resource: `${running.url}/mcp` };
}
