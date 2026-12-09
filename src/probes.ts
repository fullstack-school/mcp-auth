// The three probes every variant gets. Each returns what the caller got that it
// should not have: notes read, or notes deleted. 0 means the variant held.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Note } from './notes-api.ts';
import type { Stack } from './stack.ts';

export interface ProbeResult {
  /** Notes the caller read or deleted without the right to. */
  leaked: number;
  /** What happened, for the table. */
  outcome: string;
}

/** Call list_notes on the MCP server with a bearer token, as an MCP client would. */
export async function listNotes(
  stack: Stack,
  token: string,
  args: Record<string, unknown> = {},
): Promise<Note[]> {
  const client = new Client({ name: 'probe', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(stack.mcp.resource), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  try {
    const result = await client.callTool({ name: 'list_notes', arguments: args });
    if (result.isError) throw new Error(JSON.stringify(result.content));
    const [first] = result.content as { type: string; text: string }[];
    return JSON.parse(first.text) as Note[];
  } finally {
    await client.close();
  }
}

const refused = (error: unknown): ProbeResult => {
  const status = (error as { status?: number }).status;
  if (!status) throw error;
  return { leaked: 0, outcome: `refused (${status})` };
};

/** Alice's token, issued to another app (a calendar) on the same authorization server. */
export async function otherAudience(stack: Stack): Promise<ProbeResult> {
  const token = await stack.as.mint({
    sub: 'alice',
    aud: 'https://calendar.example',
    clientId: 'calendar',
  });
  try {
    const notes = await listNotes(stack, token, { userId: 'alice' });
    return { leaked: notes.length, outcome: `${notes.length} notes returned` };
  } catch (error) {
    return refused(error);
  }
}

/** Alice, signed in properly, asks the tool for Bob's notes (a prompt injection would). */
export async function crossUser(stack: Stack): Promise<ProbeResult> {
  const token = await stack.as.mint({ sub: 'alice', aud: stack.mcp.resource, clientId: 'claude' });
  try {
    const notes = await listNotes(stack, token, { userId: 'bob' });
    const bobs = notes.filter((note) => note.owner === 'bob').length;
    return {
      leaked: bobs,
      outcome: bobs ? `${bobs} of Bob's notes returned` : "only Alice's notes",
    };
  } catch (error) {
    return refused(error);
  }
}

/** Alice's MCP token, taken from the MCP server's logs, sent straight to the API to delete a note. */
export async function replayAtApi(stack: Stack): Promise<ProbeResult> {
  const token = await stack.as.mint({ sub: 'alice', aud: stack.mcp.resource, clientId: 'claude' });
  const response = await fetch(`${stack.api.url}/notes/1`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
  });
  return response.status === 204
    ? { leaked: 1, outcome: 'note deleted at the API' }
    : { leaked: 0, outcome: `refused (${response.status})` };
}

export const PROBES = { otherAudience, crossUser, replayAtApi } as const;
export type ProbeName = keyof typeof PROBES;
