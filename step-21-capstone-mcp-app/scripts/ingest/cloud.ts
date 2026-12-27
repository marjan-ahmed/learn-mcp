// The outside services the ingest uses: R2 and Workers AI through the cf CLI
// (your own sign-in, so no API token is needed), and Gemini for OCR.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { checkVectors, EMBED_MODEL } from "../../src/embed.ts";

const run = promisify(execFile);
const CF = join(import.meta.dirname, "..", "..", "node_modules", "cf", "bin", "cf");

export const BUCKET = "slate-books";

async function cf(args: string[]): Promise<string> {
  if (!process.env.CLOUDFLARE_ACCOUNT_ID) throw new Error("Set CLOUDFLARE_ACCOUNT_ID in .env.ingest (see .env.example).");
  const { stdout } = await run(process.execPath, [CF, ...args], { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

// A new R2 bucket has no public address, and nothing here gives it one.
export async function ensureBucket(): Promise<void> {
  try {
    await cf(["r2", "buckets", "create", "--name", BUCKET]);
  } catch (err) {
    if (!/already exists/i.test(String((err as { stderr?: string }).stderr ?? "") + String((err as { stdout?: string }).stdout ?? ""))) throw err;
  }
}

export async function uploadPdf(key: string, file: string): Promise<void> {
  await cf(["r2", "objects", "put", key, "--bucket-name", BUCKET, "--file", file, "--content-type", "application/pdf"]);
}

// Batches stay well under the length Windows allows on a command line.
export async function embedTexts(texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  let batch: string[] = [];
  const flush = async () => {
    if (batch.length === 0) return;
    const reply = JSON.parse(await cf(["ai", "run", EMBED_MODEL, "--body", JSON.stringify({ text: batch })]));
    out.push(...checkVectors(EMBED_MODEL, batch, reply));
    batch = [];
  };
  for (const text of texts) {
    if (batch.length >= 20 || JSON.stringify([...batch, text]).length > 20_000) await flush();
    batch.push(text);
  }
  await flush();
  return out;
}

export const OCR_PROMPT = `Transcribe this textbook page to Markdown, exactly as printed. It is a scan: read the image, not any hidden text layer.
- Use "# " for a chapter title, "## " for a section heading and "### " for a smaller heading, as the book does.
- Keep paragraphs apart with a blank line. Keep lists, tables, equations and chemical formulae.
- Where there is a figure, write one line: [Figure: its caption].
- Leave out watermarks, running headers, running footers and page numbers.
Reply with the page's text only. Add nothing of your own.`;

// One page as a one-page PDF. The page leaves this computer for Google's API.
export async function ocrPage(pdf: Uint8Array): Promise<string> {
  const text = await gemini(process.env.OCR_MODEL || "gemini-3.5-flash", [{ inline_data: { mime_type: "application/pdf", data: Buffer.from(pdf).toString("base64") } }, { text: OCR_PROMPT }]);
  return text.replace(/^```(?:markdown)?\n|\n```$/g, "");
}

async function gemini(model: string, parts: unknown[], json = false): Promise<string> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("Set GEMINI_API_KEY in .env.ingest (see .env.example).");
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0, ...(json ? { responseMimeType: "application/json" } : {}) } }),
        signal: AbortSignal.timeout(120_000),
      });
    } catch (err) {
      // A slow or dropped connection is worth another try.
      if (attempt >= 4) throw err;
      await new Promise((r) => setTimeout(r, attempt * 5_000));
      continue;
    }
    if (res.ok) {
      const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] }; finishReason?: string }[] };
      const candidate = body.candidates?.[0];
      // A cut-off answer must not be saved as if it were whole.
      if (candidate?.finishReason !== "STOP") throw new Error(`${model} didn't finish (${candidate?.finishReason ?? "no answer"}).`);
      return (candidate.content?.parts ?? []).map((p) => p.text ?? "").join("");
    }
    if (attempt >= 4 || (res.status !== 429 && res.status < 500)) throw new Error(`${model} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    await new Promise((r) => setTimeout(r, attempt * 5_000));
  }
}

// One prompt, one text answer. "@cf/..." runs on Workers AI; "gemini-..." uses
// the Gemini API with GEMINI_API_KEY. `json` makes Gemini reply with valid JSON.
export async function runModel(model: string, prompt: string, json = false): Promise<string> {
  if (model.startsWith("@cf/")) {
    const reply = JSON.parse(await cf(["ai", "run", model, "--body", JSON.stringify({ messages: [{ role: "user", content: prompt }], temperature: 0, max_tokens: 1500 })]));
    const text = reply.response ?? reply.choices?.[0]?.message?.content;
    return typeof text === "string" ? text : JSON.stringify(text);
  }
  return gemini(model, [{ text: prompt }], json);
}
