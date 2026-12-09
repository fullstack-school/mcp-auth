// npm run bench: the cost of a token exchange on every tool call. Times
// list_notes through one connected MCP client, service key vs exchange.
import { cpus } from 'node:os';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startStack } from './stack.ts';

const CALLS = Number(process.env.CALLS ?? 500);
const WARMUP = 50;

async function time(variant: 'service-key-user' | 'exchange') {
  const stack = await startStack(variant);
  const token = await stack.as.mint({
    sub: 'alice',
    aud: stack.mcp.resource,
    clientId: 'claude',
    ttl: 3600,
  });
  const client = new Client({ name: 'bench', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(stack.mcp.resource), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  const samples: number[] = [];
  for (let i = 0; i < WARMUP + CALLS; i++) {
    const start = performance.now();
    await client.callTool({ name: 'list_notes', arguments: {} });
    if (i >= WARMUP) samples.push(performance.now() - start);
  }
  const before = stack.as.tokenRequests();
  await client.callTool({ name: 'list_notes', arguments: {} });
  const perCall = stack.as.tokenRequests() - before;
  await client.close();
  await stack.close();
  samples.sort((a, b) => a - b);
  const at = (q: number) => samples[Math.floor(q * (samples.length - 1))];
  return { variant, p50: at(0.5), p95: at(0.95), perCall };
}

const service = await time('service-key-user');
const exchange = await time('exchange');
console.log(`${CALLS} list_notes calls each, after ${WARMUP} warm-up, all on 127.0.0.1`);
console.log(`${cpus()[0].model.trim()}, ${cpus().length} cores, Node ${process.version}`);
for (const r of [service, exchange]) {
  console.log(
    `${r.variant.padEnd(17)} p50 ${r.p50.toFixed(2)} ms  p95 ${r.p95.toFixed(2)} ms  token requests per call: ${r.perCall}`,
  );
}
console.log(`exchange adds ${(exchange.p50 - service.p50).toFixed(2)} ms per call at p50`);
