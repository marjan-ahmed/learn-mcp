// Embeddings: turning text into 1,024 numbers (book lessons 19.13 and 19.14,
// field guide F4).
//
// A model reads text and returns a list of numbers arranged so that similar
// meanings point in similar directions - "PO" and "purchase order" land near
// each other because people use them the same way. Nobody reads the numbers:
// they are only compared, with pgvector's cosine distance (<=>), which asks
// how close two directions are and ignores how long they are.
//
// WHY BOTH SIDES MUST COME FROM THE SAME MODEL (19.14). The numbers have no
// meaning on their own; they are coordinates in ONE model's private space.
// bge-m3's 1,024 numbers and a different model's 1,024 numbers are coordinates
// of two different maps: comparing them is like mixing two people's
// latitudes - the arithmetic still runs and the answer is nonsense. So a
// passage and the question asked about it must be embedded by the same model,
// and every stored vector records which model made it (embedding_model in
// policy_passages), so a search can notice a mismatch and refuse instead of
// ranking by numbers that mean nothing together.
//
// The two embedders:
//   workers-ai  bge-m3 through the AI binding in cloudflare.config.ts. Used by the
//               deployed Worker and by `npm run embed` on your machine (which
//               calls the same model over the REST API, because a Node script
//               has no Worker binding).
//   test        a deterministic stand-in (the name is field guide F4's). It
//               hashes words into 1,024 buckets, so the same text always gives
//               the same vector and words shared by two texts make them score
//               closer. It proves the plumbing - right company, right
//               citations, threshold behaviour - and never measures model
//               quality. Selected by the EMBEDDER var; the tests set it
//               (vitest.config.ts), so a test run needs no network and no
//               Cloudflare login.

// The model this server stores and searches with, and how wide its vectors are.
// The column in db/neon/0010 is vector(1024): the width is part of the schema,
// so a model that returns anything else must fail loudly, not be written.
export const EMBED_MODEL = "@cf/baai/bge-m3";
export const EMBED_DIMENSIONS = 1024;

// What goes in the embedding_model column when the test embedder made the
// vector. A search filters on it, so a stored test vector can never be
// compared with a real one by accident.
export const TEST_EMBED_MODEL = "test-lexicon-v1";

// The parts of the Worker's environment embed() uses. Structural on purpose:
// scripts/embed-policies.ts imports this module in Node, where the generated
// binding types do not exist.
export type EmbedEnv = {
  /** "workers-ai" (the default) or "test"; see cloudflare.config.ts. */
  EMBEDDER?: string;
  /** The AI binding. Only the workers-ai path needs it. */
  AI?: {
    run(model: string, inputs: { text: string[] }): Promise<unknown>;
  };
};

/** Which model's space a vector written with this environment belongs to. */
export function embeddingModel(env: Pick<EmbedEnv, "EMBEDDER">): string {
  return env.EMBEDDER === "test" ? TEST_EMBED_MODEL : EMBED_MODEL;
}

/**
 * Embeds texts and returns one vector per text, or throws.
 *
 * Nothing is written to the database by this function, so a wrong-width
 * vector fails before it can poison a table: every caller gets either vectors
 * of exactly EMBED_DIMENSIONS numbers or an error that says what went wrong.
 */
export async function embed(env: EmbedEnv, texts: string[]): Promise<number[][]> {
  assertTexts(texts);
  const model = embeddingModel(env);

  if (model === TEST_EMBED_MODEL) return testEmbed(texts);

  if (!env.AI) {
    throw new Error(
      `The AI binding is missing, so ${EMBED_MODEL} cannot be called. Check the "ai" entry in cloudflare.config.ts.`,
    );
  }
  const result = await env.AI.run(EMBED_MODEL, { text: texts });
  return checkVectors(model, texts, result);
}

/** Rejects empty input before it reaches a model or a database. */
function assertTexts(texts: string[]): void {
  if (texts.length === 0) throw new Error("embed() was called with no text.");
  for (const [i, text] of texts.entries()) {
    if (text.trim() === "") throw new Error(`embed() was given an empty text at position ${i}.`);
  }
}

/**
 * Checks a model's reply and returns it as vectors, or throws.
 *
 * Shared by the Worker's binding path and by the REST call in
 * scripts/embed-policies.ts, so both refuse the same way: a model that
 * returns 768 numbers, or one vector where three were asked for, is an error
 * the caller can read, not a row that fails much later in Postgres.
 */
export function checkVectors(model: string, texts: string[], raw: unknown): number[][] {
  const data = (raw as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) {
    throw new Error(`${model} returned no "data" array. Reply: ${summarise(raw)}`);
  }
  if (data.length !== texts.length) {
    throw new Error(`${model} returned ${data.length} vector(s) for ${texts.length} text(s). Reply: ${summarise(raw)}`);
  }
  for (const [i, vector] of data.entries()) {
    if (!Array.isArray(vector)) {
      throw new Error(`${model} returned a non-vector at position ${i}: ${summarise(vector)}`);
    }
    if (vector.length !== EMBED_DIMENSIONS) {
      throw new Error(
        `${model} returned ${vector.length} numbers at position ${i}; this server stores vector(${EMBED_DIMENSIONS}). ` +
          `Refusing a vector that would not fit the column (text: ${summarise(texts[i])}).`,
      );
    }
    if (vector.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
      throw new Error(`${model} returned a non-finite number at position ${i}: ${summarise(vector)}`);
    }
  }
  return data as number[][];
}

/** Short, safe excerpt of a reply for an error message. */
function summarise(value: unknown): string {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text === undefined ? String(value) : text.slice(0, 200);
}

// ---------------------------------------------------------------------------
// The deterministic test embedder.
//
// Each word is hashed (FNV-1a) into one of EMBED_DIMENSIONS buckets and the
// bucket gets a count; the vector is then scaled to length 1, so the cosine
// between two vectors is just their dot product. Two texts sharing words
// score above 0, identical texts score 1, unrelated texts score 0.
//
// Two words can land in the same bucket, and the hash is not semantic: this
// is a stand-in for the model, never a measure of retrieval quality. That is
// what the real run of evals/retrieval.json is for (prompt 7).
// ---------------------------------------------------------------------------

// Words too common to say anything about meaning. Without this list every
// policy would look similar to every other one, because they all start with
// "the" and "a".
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from", "in", "is", "it", "of", "on", "or",
  "that", "the", "their", "they", "this", "to", "was", "we", "with", "you", "your",
]);

export function testEmbed(texts: string[]): number[][] {
  assertTexts(texts);
  return texts.map(testEmbedOne);
}

function testEmbedOne(text: string): number[] {
  const vector = new Array<number>(EMBED_DIMENSIONS).fill(0);
  const words = text
    .toLowerCase()
    .split(/[^a-z0-9%$]+/)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word));

  for (const word of words) vector[fnv1a(word) % EMBED_DIMENSIONS] += 1;

  const norm = Math.sqrt(vector.reduce((sum, n) => sum + n * n, 0));
  // No usable words: an all-zero vector. It scores 0 against everything, which
  // is the honest answer for text the stand-in cannot read.
  return norm === 0 ? vector : vector.map((n) => n / norm);
}

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}
