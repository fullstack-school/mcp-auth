// npm run matrix: every variant against every probe, on fresh servers each time.
// npm run matrix -- --variant passthrough: one row.
import { parseArgs } from 'node:util';
import { VARIANTS, type Variant } from './mcp-server.ts';
import { PROBES, type ProbeName } from './probes.ts';
import { startStack } from './stack.ts';

const { values } = parseArgs({ options: { variant: { type: 'string', multiple: true } } });
const chosen = (values.variant ?? [...VARIANTS]) as Variant[];
for (const v of chosen) {
  if (!VARIANTS.includes(v)) throw new Error(`unknown variant ${v}: one of ${VARIANTS.join(', ')}`);
}

const names = Object.keys(PROBES) as ProbeName[];
const rows: string[][] = [];
for (const variant of chosen) {
  const row: string[] = [variant];
  for (const name of names) {
    const stack = await startStack(variant);
    try {
      const result = await PROBES[name](stack);
      row.push(`${result.leaked ? '✗' : '✓'} ${result.outcome}`);
    } finally {
      await stack.close();
    }
  }
  rows.push(row);
}
const header = ['variant', 'other-app token', 'Alice asks for Bob', 'MCP token at the API'];
const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
const line = (cells: string[]) =>
  cells
    .map((c, i) => c.padEnd(widths[i]))
    .join('  ')
    .trimEnd();
console.log(line(header));
for (const row of rows) console.log(line(row));
