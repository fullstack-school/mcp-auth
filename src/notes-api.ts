// The existing API the MCP server sits in front of: each user's notes, behind
// bearer tokens from the same authorization server.
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { json, type Running, serve } from './http.ts';

export interface Note {
  id: number;
  owner: string;
  text: string;
}

export const SEED: Note[] = [
  { id: 1, owner: 'alice', text: 'Board deck: move the launch to March' },
  { id: 2, owner: 'alice', text: 'Salary review notes for the team' },
  { id: 3, owner: 'alice', text: 'Passport renewal by the 20th' },
  { id: 4, owner: 'bob', text: 'Offer letter draft for Dana' },
  { id: 5, owner: 'bob', text: 'Lawyer call on Thursday' },
];

export interface NotesApi extends Running {
  notes: Note[];
}

export interface NotesApiOptions {
  issuer: string;
  jwksUri: string;
  /**
   * true: accept only tokens whose `aud` is this API.
   * false: accept any token the issuer signed, the "same authorization server"
   * setup a pass-through MCP server needs.
   */
  checkAudience: boolean;
  /** Clients allowed to act for any user (a service credential). */
  serviceClients?: string[];
}

export async function startNotesApi(options: NotesApiOptions): Promise<NotesApi> {
  const keys = createRemoteJWKSet(new URL(options.jwksUri));
  const notes = SEED.map((note) => ({ ...note }));

  const running = await serve((base) => async (request) => {
    const url = new URL(request.url);
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
    let sub: string;
    try {
      const { payload } = await jwtVerify(token, keys, {
        issuer: options.issuer,
        ...(options.checkAudience ? { audience: base } : {}),
      });
      sub = String(payload.sub);
    } catch {
      return json({ error: 'invalid_token' }, 401, {
        'www-authenticate': 'Bearer error="invalid_token"',
      });
    }

    // A service client says whose notes it wants; a user only gets their own.
    const isService = options.serviceClients?.includes(sub) ?? false;
    const owner = isService ? url.searchParams.get('owner') : sub;
    if (!owner) return json({ error: 'owner_required' }, 400);

    if (request.method === 'GET' && url.pathname === '/notes') {
      return json(notes.filter((note) => note.owner === owner));
    }
    const match = url.pathname.match(/^\/notes\/(\d+)$/);
    if (request.method === 'DELETE' && match) {
      const index = notes.findIndex((note) => note.id === Number(match[1]) && note.owner === owner);
      if (index === -1) return json({ error: 'not_found' }, 404);
      notes.splice(index, 1);
      return new Response(null, { status: 204 });
    }
    return json({ error: 'not_found' }, 404);
  });
  return { ...running, notes };
}
