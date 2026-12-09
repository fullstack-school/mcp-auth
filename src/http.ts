// A web-standard fetch handler served on 127.0.0.1 with node:http, so the
// authorization server, the notes API and the MCP server share one shape.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { toWebRequest } from '@modelcontextprotocol/node';

export type FetchHandler = (request: Request) => Promise<Response>;

export interface Running {
  url: string;
  close: () => Promise<void>;
}

/** Listen on a free port; `build` gets the base URL before the first request. */
export async function serve(
  build: (baseUrl: string) => Promise<FetchHandler> | FetchHandler,
): Promise<Running> {
  let handler: FetchHandler | undefined;
  const server: Server = createServer(async (req, res) => {
    try {
      const response = await (handler as FetchHandler)(await toWebRequest(req));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) Readable.fromWeb(response.body as never).pipe(res);
      else res.end();
    } catch (error) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(String(error));
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const url = `http://127.0.0.1:${port}`;
  handler = await build(url);
  return {
    url,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}
