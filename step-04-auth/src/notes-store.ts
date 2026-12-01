/**
 * Notes storage, kept in Cloudflare Workers KV.
 *
 * Why KV and not a module-level variable: Cloudflare runs as many copies of a
 * Worker as it needs, and it may answer the next request from a different copy
 * in a different city. Anything held in memory belongs to one copy and one
 * moment, so a note saved on one request would simply not exist for the next
 * one. KV is a shared store every copy reads.
 *
 * New in step 4: every key starts with `org:<orgId>:user:<userId>:`, built by
 * the tenant module from the verified token. Two users in the same company, and
 * two companies, therefore never read each other's notes, and no tool ever
 * passes a company or user id to get there.
 *
 * KV is eventually consistent: a write can take up to a minute to reach other
 * regions. That is fine for notes. Real business data moves to Postgres in
 * step 5, where reads are consistent.
 */

/** One account note, as stored in KV and returned to the model. */
export type Note = {
  id: string;
  customer: string;
  text: string;
  createdAt: string;
};

/** The part of a note that `list` returns with the keys, without reading values. */
type NoteMetadata = {
  customer: string;
  createdAt: string;
};

// Ids only ever use these characters, which keeps "note:" + id unambiguous and
// stops a caller from reaching keys outside the notes namespace with ".." .
export const NOTE_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/** The KV key for one note inside one user's scope. */
function keyFor(scope: string, id: string): string {
  return `${scope}note:${id}`;
}

/**
 * The resource URI for one note, the address a host shows when a user attaches
 * it to a conversation. Resources and KV keys are deliberately separate: the
 * URI is what the client sees, the key is what KV stores, and neither leaks the
 * other. The URI stays short because the tenant scope already limits what a
 * read callback can reach.
 */
export function noteUri(id: string): string {
  return `note://${id}`;
}

/** Saves a new note and returns it, including the id the model needs later. */
export async function addNote(
  env: Env,
  scope: string,
  input: { customer: string; text: string },
): Promise<Note> {
  const note: Note = {
    id: crypto.randomUUID(),
    customer: input.customer.trim(),
    text: input.text.trim(),
    createdAt: new Date().toISOString(),
  };

  // The value is the whole note. The metadata repeats the two fields that
  // listing sorts and filters on, so a list request does not have to fetch
  // every value just to order them.
  await env.NOTES.put(keyFor(scope, note.id), JSON.stringify(note), {
    metadata: { customer: note.customer, createdAt: note.createdAt } satisfies NoteMetadata,
  });

  return note;
}

/** Reads one note, or null when no note has that id in this scope. */
export async function findNote(env: Env, scope: string, id: string): Promise<Note | null> {
  const raw = await env.NOTES.get(keyFor(scope, id));
  return raw === null ? null : (JSON.parse(raw) as Note);
}

/**
 * Returns the newest notes first, optionally only for one customer.
 *
 * KV lists keys in lexicographic order, not by age, so the order comes from the
 * createdAt metadata. The prefix is the tenant scope, so a list can only ever
 * page through the caller's own notes.
 */
export async function listNotes(
  env: Env,
  scope: string,
  options: { customer?: string; limit: number },
): Promise<Note[]> {
  const listed = await env.NOTES.list<NoteMetadata>({
    prefix: `${scope}note:`,
    limit: 200,
  });
  const wanted = options.customer?.trim().toLowerCase();

  const page = listed.keys
    .filter((entry) =>
      wanted === undefined ? true : (entry.metadata?.customer ?? "").toLowerCase().includes(wanted),
    )
    .sort((a, b) =>
      (b.metadata?.createdAt ?? "").localeCompare(a.metadata?.createdAt ?? ""),
    )
    .slice(0, options.limit);

  const values = await Promise.all(page.map((entry) => env.NOTES.get(entry.name)));

  return values
    .filter((raw): raw is string => raw !== null)
    .map((raw) => JSON.parse(raw) as Note);
}

/**
 * Deletes one note and returns what was deleted, or null when it was already
 * gone. KV's delete says nothing about whether the key existed, so the note is
 * read first: the model needs to know whether it actually removed something.
 */
export async function removeNote(env: Env, scope: string, id: string): Promise<Note | null> {
  const existing = await findNote(env, scope, id);
  if (existing === null) return null;

  await env.NOTES.delete(keyFor(scope, id));
  return existing;
}
