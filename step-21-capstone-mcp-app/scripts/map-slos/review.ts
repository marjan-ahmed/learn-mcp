// The review screen. It runs on your computer, writes with the owner's
// connection, and is not part of the Worker, so no signed-in student can ever
// reach it. It listens on 127.0.0.1 only and every request needs the random key
// in the address this prints.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type pg from "pg";
import { rebuildPacket, scopeSlos, type Scope } from "./db.ts";
import { combine, type Coverage, type Packet } from "./rules.ts";

const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `body{font:15px/1.5 system-ui,sans-serif;max-width:60rem;margin:auto;padding:1rem;color-scheme:light dark}
h2{margin-top:2rem;border-bottom:2px solid;padding-bottom:.25rem}fieldset{margin:1rem 0;border:1px solid #8886;border-radius:6px}
pre{white-space:pre-wrap;font:inherit;background:#8881;padding:.5rem;border-radius:4px;max-height:16rem;overflow:auto}
table{border-collapse:collapse}td,th{border:1px solid #8886;padding:.25rem .6rem;text-align:left}
.approved{color:#1a7f37}.rejected{color:#b3261e}button{font:inherit;padding:.3rem .9rem;margin-right:.5rem}`;

const page = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><style>${STYLE}</style>${body}`;

const options = (values: string[], chosen: string) => values.map((v) => `<option${v === chosen ? " selected" : ""}>${v}</option>`).join("");

export async function startReview(db: pg.Client, scope: Scope, reviewer: string, port: number): Promise<void> {
  const key = randomBytes(18).toString("base64url");
  const same = (given: string) => given.length === key.length && timingSafeEqual(Buffer.from(given), Buffer.from(key));

  async function index(): Promise<string> {
    const slos = await scopeSlos(db, scope);
    const { rows } = await db.query<{ slo_id: number; proposed: number; approved: number; packet: string | null }>(
      `SELECT o.slo_id, count(*) FILTER (WHERE m.status = 'proposed')::int AS proposed,
              count(*) FILTER (WHERE m.status = 'approved')::int AS approved, max(k.coverage) AS packet
         FROM slos o LEFT JOIN slo_sources m USING (slo_id) LEFT JOIN slo_packets k USING (slo_id)
        WHERE o.slo_id = ANY ($1::int[]) GROUP BY o.slo_id`,
      [slos.map((s) => s.slo_id)],
    );
    const by = new Map(rows.map((r) => [r.slo_id, r]));
    return page(
      "Slate map review",
      `<h1>Map review: ${esc(scope.level)} ${esc(scope.subject)}, grade ${scope.grade}</h1><p>Reviewing as ${esc(reviewer)}.</p>
<table><tr><th>SLO</th><th>Outcome</th><th>To review</th><th>Approved</th><th>Packet</th></tr>${slos
        .map((s) => {
          const r = by.get(s.slo_id);
          return `<tr><td><a href="/slo?id=${s.slo_id}&key=${key}">${esc(s.code)}</a></td><td>${esc(s.text)}</td><td>${r?.proposed ?? 0}</td><td>${r?.approved ?? 0}</td><td>${esc(r?.packet ?? "none")}</td></tr>`;
        })
        .join("")}</table>`,
    );
  }

  async function sloPage(sloId: number): Promise<string> {
    const slo = (await scopeSlos(db, scope)).find((s) => s.slo_id === sloId);
    if (!slo) return page("Not found", "<p>No such SLO.</p>");
    const { rows: sources } = await db.query<{ source_id: number; title: string; rank: number; coverage: Coverage; status: string; note: string | null }>(
      "SELECT m.source_id, s.title, m.rank, m.coverage, m.status, m.note FROM slo_sources m JOIN sources s USING (source_id) WHERE m.slo_id = $1 ORDER BY m.rank, s.title",
      [sloId],
    );
    const { rows: passages } = await db.query<{ source_id: number; passage_id: number; coverage: Coverage; reason: string; chapter: string; section: string; page_from: number; page_to: number; text: string }>(
      `SELECT m.source_id, m.passage_id, m.coverage, m.reason, p.chapter, p.section, p.page_from, p.page_to, p.text
         FROM slo_source_passages m JOIN passages p USING (passage_id) WHERE m.slo_id = $1
        ORDER BY (m.coverage = 'none'), m.score DESC`,
      [sloId],
    );
    const { rows: flags } = await db.query<{ flag_id: number; kind: string; source: string; other: string | null; note: string; resolved_at: Date | null }>(
      `SELECT f.flag_id, f.kind, a.title AS source, b.title AS other, f.note, f.resolved_at
         FROM book_flags f JOIN sources a ON a.source_id = f.source_id LEFT JOIN sources b ON b.source_id = f.other_source_id
        WHERE f.slo_id = $1 ORDER BY f.flag_id`,
      [sloId],
    );
    const { rows: allSources } = await db.query<{ source_id: number; title: string }>(
      "SELECT source_id, title FROM sources JOIN subjects su USING (subject_id) WHERE su.level_code = $1 AND su.slug = $2 ORDER BY aku_rank, title",
      [scope.level, scope.subject],
    );
    const packet = (await db.query<{ body: Packet; tokens: number }>("SELECT body, tokens FROM slo_packets WHERE slo_id = $1", [sloId])).rows[0];
    const hidden = `<input type="hidden" name="key" value="${key}"><input type="hidden" name="slo" value="${sloId}">`;
    const sourceOptions = allSources.map((s) => `<option value="${s.source_id}">${esc(s.title)}</option>`).join("");
    const rows = sources
      .map(
        (s) => `<form method="post" action="/row"><fieldset><legend><b>${esc(s.title)}</b> (rank ${s.rank}) <span class="${s.status}">${s.status}</span></legend>
${hidden}<input type="hidden" name="source" value="${s.source_id}">
<p><label>Coverage <select name="coverage"><option value="auto">from the passages</option>${options(["full", "partial", "none"], s.coverage)}</select></label>
<label>Note <input name="note" size="50" maxlength="500" value="${esc(s.note)}"></label></p>
${passages
  .filter((p) => p.source_id === s.source_id)
  .map(
    (p) => `<details${p.coverage === "none" ? "" : " open"}><summary><select name="p${p.passage_id}">${options(["full", "partial", "none"], p.coverage)}</select>
${esc(p.chapter)} / ${esc(p.section)}, p. ${p.page_from}${p.page_to === p.page_from ? "" : `-${p.page_to}`}: ${esc(p.reason)}</summary><pre>${esc(p.text)}</pre></details>`,
  )
  .join("")}
<p><button name="do" value="approved">Approve</button><button name="do" value="rejected">Reject</button><button name="do" value="proposed">Save for later</button></p></fieldset></form>`,
      )
      .join("");
    return page(
      `SLO ${slo.code}`,
      `<p><a href="/?key=${key}">All SLOs</a></p><h1>${esc(slo.code)} ${esc(slo.text)}</h1>
<p>Command word <b>${esc(slo.command_word)}</b>, level ${esc(slo.level)}. ${esc(slo.depth_note)}</p>
<p>To keep a wrong passage out of the packet, set it to none.</p>
<h2>Sources</h2>${rows || "<p>Nothing mapped yet. Run the map step.</p>"}
<h2>Book errors and conflicts</h2>
<ul>${flags
        .map(
          (f) => `<li>${f.resolved_at ? "<s>" : ""}${f.kind === "conflict" ? `Conflict: ${esc(f.source)} and ${esc(f.other)}` : `Error in ${esc(f.source)}`}: ${esc(f.note)}${f.resolved_at ? "</s>" : `
<form method="post" action="/resolve" style="display:inline">${hidden}<button name="flag" value="${f.flag_id}">Resolved</button></form>`}</li>`,
        )
        .join("")}</ul>
<form method="post" action="/flag">${hidden}<select name="kind"><option value="book_error">Book error</option><option value="conflict">Books disagree</option></select>
<select name="source">${sourceOptions}</select> and (for a disagreement) <select name="other"><option value="">none</option>${sourceOptions}</select>
<p><textarea name="note" rows="3" cols="70" maxlength="2000" required></textarea></p><button>Add</button></form>
<h2>Packet</h2>${packet ? `<p>${esc(packet.body.coverage)}, ${packet.tokens} tokens of passages.</p><pre>${esc(JSON.stringify(packet.body, null, 2))}</pre>` : "<p>No packet: nothing is approved.</p>"}`,
    );
  }

  async function saveRow(form: URLSearchParams, sloId: number): Promise<void> {
    const sourceId = Number(form.get("source"));
    const status = form.get("do") ?? "";
    if (!["approved", "rejected", "proposed"].includes(status)) throw new Error("Unknown action.");
    const marks = [...form].filter(([name]) => /^p\d+$/.test(name)) as [string, Coverage][];
    await db.query("BEGIN");
    try {
      for (const [name, coverage] of marks) {
        await db.query("UPDATE slo_source_passages SET coverage = $1 WHERE slo_id = $2 AND source_id = $3 AND passage_id = $4 AND coverage <> $1", [coverage, sloId, sourceId, Number(name.slice(1))]);
      }
      const chosen = form.get("coverage");
      const coverage = chosen === "auto" ? combine(marks.map(([, c]) => ({ passageId: 0, coverage: c, reason: "", score: 0 }))) : chosen;
      const decided = status !== "proposed";
      await db.query(
        "UPDATE slo_sources SET coverage = $1, status = $2, note = nullif($3, ''), decided_by = $4, decided_at = CASE WHEN $5 THEN now() END WHERE slo_id = $6 AND source_id = $7",
        [coverage, status, form.get("note") ?? "", decided ? reviewer : null, decided, sloId, sourceId],
      );
      await db.query("COMMIT");
    } catch (err) {
      await db.query("ROLLBACK");
      throw err;
    }
    await rebuildPacket(db, sloId);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, html: string) =>
      res
        .writeHead(status, {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
          "referrer-policy": "no-referrer",
          "cache-control": "no-store",
        })
        .end(html);
    // A page elsewhere that points a made-up host name at this computer is refused.
    if (req.headers.host !== `127.0.0.1:${port}`) return void send(403, "Forbidden");
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    let form = url.searchParams;
    if (req.method === "POST") {
      let body = "";
      for await (const chunk of req) {
        body += String(chunk);
        if (body.length > 100_000) return void send(413, "Too large");
      }
      form = new URLSearchParams(body);
    }
    if (!same(form.get("key") ?? "")) return void send(403, "Forbidden. Use the address the script printed.");

    if (req.method === "GET") return void send(200, url.pathname === "/slo" ? await sloPage(Number(url.searchParams.get("id"))) : await index());

    const sloId = Number(form.get("slo"));
    if (url.pathname === "/row") await saveRow(form, sloId);
    else if (url.pathname === "/flag") {
      const other = form.get("kind") === "conflict" ? Number(form.get("other")) || null : null;
      await db.query("INSERT INTO book_flags (slo_id, kind, source_id, other_source_id, note, created_by) VALUES ($1, $2, $3, $4, $5, $6)", [sloId, form.get("kind"), Number(form.get("source")), other, form.get("note"), reviewer]);
    } else if (url.pathname === "/resolve") await db.query("UPDATE book_flags SET resolved_at = now() WHERE flag_id = $1 AND slo_id = $2", [Number(form.get("flag")), sloId]);
    else return void send(404, "Not found");
    res.writeHead(303, { location: `/slo?id=${sloId}&key=${key}` }).end();
  }

  // One request at a time: they share one database connection.
  let queue = Promise.resolve();
  const server = createServer((req, res) => {
    queue = queue.then(() =>
      handle(req, res).catch((err) => {
        console.error(err);
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" }).end(`Couldn't do that: ${(err as Error).message}`);
      }),
    );
  });
  await new Promise<void>((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  console.log(`Review screen: http://127.0.0.1:${port}/?key=${key}\nPress Ctrl+C to stop.`);
}
