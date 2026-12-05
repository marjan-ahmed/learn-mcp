import { env } from "cloudflare:workers";
import { getCaller } from "../auth/caller";
import { notesChanged } from "./events";
import type { Note, NoteSummary } from "./schema";

// All KV access for notes goes through this file, so the tools never need to
// know the key format.
//
// Every key starts with the company and the user the note belongs to:
//   org:<orgId>:user:<userId>:note:<noteId>
// Both come from getCaller(), which reads the verified token (company) and
// the token's user, never from a tool argument. So a tool can only ever build
// a key inside the caller's own space: another user's note isn't hidden, it's
// unreachable, even with its exact note ID.
//
// Why KV and not a variable in memory: Cloudflare runs many copies of this
// Worker and may start or stop any of them at any time. A note kept in one
// copy's memory is missing when the next call lands on another copy, and gone
// when that copy stops. KV is shared by every copy. It is eventually
// consistent: a write shows up at once where it was made, but can take up to
// about 60 seconds to reach other locations, which is fine for notes.

// The caller's own key space. Listing uses exactly this prefix, so it can't
// return anyone else's notes.
function ownPrefix(): string {
  const { orgId, userId } = getCaller();
  return `org:${orgId}:user:${userId}:note:`;
}
const PREVIEW_LENGTH = 80;

// Largest timestamp a JavaScript Date can hold. Subtracting "now" from it gives
// a number that gets smaller over time, so newer notes sort first in KV, which
// lists keys in byte order.
const MAX_TIME = 8_640_000_000_000_000;

export function newNoteId(now: Date): string {
  const newestFirst = (MAX_TIME - now.getTime()).toString(36).padStart(11, "0");
  const random = crypto.randomUUID().replaceAll("-", "").slice(0, 4);
  return `n_${newestFirst}${random}`;
}

function keyFor(id: string): string {
  return `${ownPrefix()}${id}`;
}

function summaryOf(note: Note): NoteSummary {
  const summary: NoteSummary = {
    id: note.id,
    account: note.account,
    kind: note.kind,
    preview: note.text.length > PREVIEW_LENGTH ? `${note.text.slice(0, PREVIEW_LENGTH - 1)}…` : note.text,
    createdAt: note.createdAt,
  };
  if (note.followUpOn) summary.followUpOn = note.followUpOn;
  if (note.tags?.length) summary.tags = note.tags;
  return summary;
}

export async function saveNote(note: Note): Promise<void> {
  // The summary rides along as metadata, so list_notes can show every note on a
  // page from one list() call instead of one get() per note.
  await env.NOTES.put(keyFor(note.id), JSON.stringify(note), { metadata: summaryOf(note) });
  // The list of note:// resources just changed, so tell any listening client.
  notesChanged();
}

export async function findNote(id: string): Promise<Note | null> {
  return env.NOTES.get<Note>(keyFor(id), "json");
}

export async function removeNote(id: string): Promise<void> {
  await env.NOTES.delete(keyFor(id));
  notesChanged();
}

export type NotesPage = { notes: NoteSummary[]; nextCursor?: string };

// With a tag, KV can't filter for us: it only lists keys by prefix. So we read
// pages of `limit` keys and keep the notes that have the tag, until we have
// `limit` matches, reach the end, or have read MAX_TAG_SCAN_PAGES pages. The
// last limit keeps one call cheap; a short page with a nextCursor just means
// "keep going". Each KV page holds at most `limit` notes, so the first page
// always fits, and we never stop halfway through a page (which would skip
// matches): a page that would overflow is left for the next call.
const MAX_TAG_SCAN_PAGES = 5;

export async function listNotes(limit: number, cursor?: string, tag?: string): Promise<NotesPage> {
  if (tag) return listNotesWithTag(limit, tag, cursor);
  const page = await env.NOTES.list<NoteSummary>({ prefix: ownPrefix(), limit, cursor: cursor ?? null });
  const notes = page.keys.flatMap((key) => (key.metadata ? [key.metadata] : []));
  // Check list_complete, not the number of keys: KV can return a short or even
  // empty page that still has more after it.
  return page.list_complete ? { notes } : { notes, nextCursor: page.cursor };
}

async function listNotesWithTag(limit: number, tag: string, cursor?: string): Promise<NotesPage> {
  const notes: NoteSummary[] = [];
  let next = cursor;
  for (let read = 0; read < MAX_TAG_SCAN_PAGES; read++) {
    const page = await env.NOTES.list<NoteSummary>({ prefix: ownPrefix(), limit, cursor: next ?? null });
    const matches = page.keys.flatMap((key) => (key.metadata?.tags?.includes(tag) ? [key.metadata] : []));
    // Only possible after the first page, so `next` is set here.
    if (notes.length + matches.length > limit) return { notes, nextCursor: next };
    notes.push(...matches);
    if (page.list_complete) return { notes };
    next = page.cursor;
    if (notes.length === limit) break;
  }
  return { notes, nextCursor: next };
}
