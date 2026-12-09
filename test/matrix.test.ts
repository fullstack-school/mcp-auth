// One test per cell: each variant against each probe, on fresh servers.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Variant } from '../src/mcp-server.ts';
import { PROBES, type ProbeName } from '../src/probes.ts';
import { startStack } from '../src/stack.ts';

// #region expected
// Notes the caller read or deleted without the right to, per variant and probe.
const EXPECTED: Record<Variant, Record<ProbeName, number>> = {
  passthrough: { otherAudience: 3, crossUser: 0, replayAtApi: 1 },
  'service-key-arg': { otherAudience: 0, crossUser: 2, replayAtApi: 0 },
  'service-key-user': { otherAudience: 0, crossUser: 0, replayAtApi: 0 },
  exchange: { otherAudience: 0, crossUser: 0, replayAtApi: 0 },
};
// #endregion expected

for (const [variant, cells] of Object.entries(EXPECTED) as [Variant, Record<ProbeName, number>][]) {
  describe(variant, () => {
    for (const [probe, leaked] of Object.entries(cells) as [ProbeName, number][]) {
      test(`${probe}: ${leaked ? `leaks ${leaked}` : 'holds'}`, async () => {
        const stack = await startStack(variant);
        try {
          const result = await PROBES[probe](stack);
          assert.equal(result.leaked, leaked, result.outcome);
        } finally {
          await stack.close();
        }
      });
    }
  });
}
