// Starts the three servers for one variant: the authorization server, the
// notes API and the MCP server, wired the way that variant needs.
import { type AuthServer, startAuthServer } from './auth-server.ts';
import { type McpRunning, startMcpServer, type Variant } from './mcp-server.ts';
import { type NotesApi, startNotesApi } from './notes-api.ts';

export interface Stack {
  variant: Variant;
  as: AuthServer;
  api: NotesApi;
  mcp: McpRunning;
  close: () => Promise<void>;
}

const MCP_CLIENT = 'notes-mcp';
const MCP_SECRET = 'mcp-secret-for-tests';

export async function startStack(
  variant: Variant,
  opts: { apiChecksAudience?: boolean } = {},
): Promise<Stack> {
  const as = await startAuthServer();
  const usesServiceKey = variant === 'service-key-arg' || variant === 'service-key-user';
  const api = await startNotesApi({
    issuer: as.issuer,
    jwksUri: as.jwksUri,
    // A pass-through server only works if the API accepts tokens meant for the MCP server.
    checkAudience: opts.apiChecksAudience ?? variant !== 'passthrough',
    serviceClients: usesServiceKey ? [MCP_CLIENT] : [],
  });
  const mcp = await startMcpServer({
    variant,
    issuer: as.issuer,
    jwksUri: as.jwksUri,
    apiUrl: api.url,
    clientId: MCP_CLIENT,
    clientSecret: MCP_SECRET,
  });
  as.registerClient(MCP_CLIENT, {
    secret: MCP_SECRET,
    resource: mcp.resource,
    downstream: [api.url],
  });
  return {
    variant,
    as,
    api,
    mcp,
    close: async () => {
      await mcp.close();
      await api.close();
      await as.close();
    },
  };
}
