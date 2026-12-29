import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withClient } from "../src/db/client";
import { forTenant } from "../src/db/tenant";
import { sloProgress } from "../src/progress";
import { createTestUser, removeMember, type TestUser } from "./auth";
import { callConfirmed, callTool, useToken } from "./mcp";
import { addAttempt, deleteRowsOf, requireDatabase, testQuestion, withOwner } from "./neon";

// One student must never see or change another's work. Every attempt carries
// its own SLO name, so a leak is easy to spot anywhere in a reply.

let ann: TestUser, ben: TestUser;

beforeAll(async () => {
  requireDatabase();
  [ann, ben] = [await createTestUser(), await createTestUser()];
  question = await testQuestion("slo-forged");
  await addAttempt(ann, { slo: "slo-ann", marks: 1 });
  await addAttempt(ben, { slo: "slo-ben", marks: 2 });
});
afterAll(() => deleteRowsOf([ann, ben]));

async function ask(user: TestUser, tool: string, args = {}) {
  useToken(user.token);
  return callTool(tool, args);
}
const slosIn = (value: unknown) => [...new Set(JSON.stringify(value).match(/slo-[a-z-]+/g) ?? [])].sort();

// Every attempt a person's connection can reach with no WHERE at all, so only
// the policies decide.
const reachable = (who: TestUser) =>
  forTenant(who, async (c) => (await c.query<{ slo: string }>("SELECT slo FROM progress")).rows.map((r) => r.slo).sort());

let question: number;
const insertAs = (who: TestUser, org: string, user: string) =>
  forTenant(who, (c) => c.query("INSERT INTO attempts (org_id, user_id, question_id, marks_awarded) VALUES ($1, $2, $3, 1)", [org, user, question]));

describe("a student", () => {
  it("sees only their own attempts through my_progress", async () => {
    expect(slosIn(await ask(ann, "my_progress"))).toEqual(["slo-ann"]);
    expect(slosIn(await ask(ben, "my_progress"))).toEqual(["slo-ben"]);
  });

  it("is held to that by the database, even for a query with no filter", async () => {
    expect(await reachable(ann)).toEqual(["slo-ann"]);
    expect(await reachable(ben)).toEqual(["slo-ben"]);
  });

  it("can't save an attempt for someone else, or in another space", async () => {
    await expect(insertAs(ann, ann.orgId, ben.userId)).rejects.toThrow(/row-level security/);
    await expect(insertAs(ann, ben.orgId, ann.userId)).rejects.toThrow(/row-level security/);
    await expect(insertAs(ann, ben.orgId, ben.userId)).rejects.toThrow(/row-level security/);
  });

  it("can't change a saved mark, or delete someone else's", async () => {
    await expect(forTenant(ann, (c) => c.query("UPDATE attempts SET marks_awarded = 3"))).rejects.toThrow(/permission denied/);
    const gone = await forTenant(ann, (c) => c.query("DELETE FROM attempts WHERE user_id = $1", [ben.userId]));
    expect(gone.rowCount).toBe(0);
    expect(await reachable(ben)).toEqual(["slo-ben"]);
  });
});

describe("the SQL itself", () => {
  // As the owner, who bypasses row-level security, so only the WHERE counts.
  it("names the org and the person in every query", async () => {
    await withOwner(async (c) => {
      expect((await sloProgress(c, ann, {})).map((r) => r.slo)).toEqual(["slo-ann"]);
      expect(await sloProgress(c, { orgId: ann.orgId, userId: ben.userId }, {})).toEqual([]);
    });
  });
});

describe("every table that belongs to a student", () => {
  const tables = () =>
    withOwner(async (c) =>
      (
        await c.query<{ name: string; forced: boolean; policies: number }>(
          `SELECT k.relname AS name, k.relrowsecurity AND k.relforcerowsecurity AS forced,
                  (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = k.oid) AS policies
             FROM pg_class k JOIN pg_attribute a ON a.attrelid = k.oid AND a.attname = 'org_id' AND NOT a.attisdropped
            WHERE k.relkind IN ('r', 'p') AND k.relnamespace = 'public'::regnamespace ORDER BY 1`,
        )
      ).rows,
    );

  // A new table with an org_id is checked here without anyone adding it.
  it("has forced row-level security with a policy", async () => {
    const all = await tables();
    expect(all.length).toBeGreaterThan(4);
    expect(all.filter((t) => !t.forced || t.policies === 0)).toEqual([]);
  });

  it("shows each org only its own rows, in every table and every tool that reads them", async () => {
    // Ben leaves a row wherever a tool can: profile, a half-marked answer, a
    // pending confirmation, counters and the audit log.
    await withOwner((c) => c.query("INSERT INTO mark_points (question_id, position, text) VALUES ($1, 1, 'a point')", [question]));
    expect((await ask(ben, "check_answer", { question_id: question, answer: "ben-only words" })).structuredContent.status).toBe("award_points");
    // Saved after the answer: a profile would hold him to its subjects.
    await ask(ben, "set_my_profile", { grade: 12, subjects: ["physics"] });
    await ask(ben, "delete_my_data");
    await withOwner((c) => c.query("INSERT INTO slo_drawings (org_id, user_id, subject, level, slo, made_by, visual) VALUES ($1, $2, 'physics', 'hssc', '1.1.1', 'assistant', '{}')", [ben.orgId, ben.userId]));
    await withOwner((c) => c.query("INSERT INTO practice_states (org_id, user_id, slo_id, state, last_test) SELECT $1, $2, slo_id, 'weak', gen_random_uuid() FROM questions WHERE question_id = $3", [ben.orgId, ben.userId, question]));
    const names = (await tables()).map((t) => t.name);
    const filled = await withOwner(async (c) => {
      const has: string[] = [];
      for (const t of names) if ((await c.query(`SELECT 1 FROM ${t} WHERE org_id = $1 LIMIT 1`, [ben.orgId])).rowCount) has.push(t);
      return has;
    });
    expect(filled).toEqual(expect.arrayContaining(["attempts", "audit_log", "marking_checks", "practice_states", "slo_drawings", "study_profiles", "usage_counters"]));

    // Together, because each opens its own connection.
    await Promise.all(names.map(async (table) => {
      const seen = await forTenant(ann, (c) => c.query(`SELECT 1 FROM ${table} WHERE org_id <> $1 LIMIT 1`, [ann.orgId])).then(
        (r) => r.rowCount,
        // The audit log can't be read at all.
        (err: Error) => (/permission denied/.test(err.message) ? 0 : Promise.reject(err)),
      );
      expect([table, seen]).toEqual([table, 0]);
    }));

    const replies = [
      await ask(ann, "get_my_profile"),
      await ask(ann, "my_progress"),
      await ask(ann, "revision_plan", { subject: "test-subject" }),
      await ask(ann, "practice_question", { subject: "test-subject", slo: "slo-ben" }),
    ];
    expect(replies[0]!.structuredContent.profile).toBeNull();
    expect(slosIn(replies[1])).toEqual(["slo-ann"]);
    expect(JSON.stringify(replies)).not.toMatch(new RegExp(`${ben.orgId}|${ben.userId}|ben-only`));
    // Ann hasn't tried Ben's question, so it is new to her.
    expect(replies[3]!.structuredContent.seen_before).toBe(false);
  });
});

describe("nothing set", () => {
  it("shows no row and refuses an empty org or user", async () => {
    await expect(forTenant({ orgId: "", userId: ann.userId }, async () => 1)).rejects.toThrow(/org and user/);
    await expect(forTenant({ orgId: ann.orgId, userId: " " }, async () => 1)).rejects.toThrow(/org and user/);
    expect((await withClient((c) => c.query("SELECT 1 FROM attempts"))).rowCount).toBe(0);
  });
});

describe("the audit log and the counters", () => {
  it("records a call with argument names only, and the app can't read it back", async () => {
    await ask(ben, "my_progress", { subject: "physics" }); // his own subject
    const { rows } = await withOwner((c) =>
      c.query("SELECT org_id, outcome, code, arg_keys FROM audit_log WHERE user_id = $1 AND tool = 'my_progress' ORDER BY id DESC LIMIT 1", [ben.userId]),
    );
    expect(rows).toEqual([{ org_id: ben.orgId, outcome: "ok", code: null, arg_keys: ["subject"] }]);
    await expect(forTenant(ben, (c) => c.query("SELECT 1 FROM audit_log"))).rejects.toThrow(/permission denied/);
    await expect(forTenant(ben, (c) => c.query("DELETE FROM audit_log"))).rejects.toThrow(/permission denied/);
  });

  it("stops one person at the limit without touching anyone else", async () => {
    await withOwner((c) =>
      c.query(
        `INSERT INTO usage_counters (org_id, user_id, kind, window_start, calls)
         SELECT $1, $2, 'read', to_timestamp(floor(extract(epoch FROM now()) / 60) * 60 + 60 * n), 120 FROM generate_series(0, 2) n
         ON CONFLICT (org_id, user_id, kind, window_start) DO UPDATE SET calls = 120`,
        [ben.orgId, ben.userId],
      ),
    );
    const stopped = await ask(ben, "my_progress");
    expect(stopped.isError).toBe(true);
    expect(stopped.content[0]!.text).toContain("reached the limit of 120 reads");
    expect((await ask(ann, "my_progress")).isError).toBeFalsy();
  });
});

// Last, because these remove things.
describe("deleting and leaving", () => {
  it("delete_my_data removes the caller's attempts and nobody else's", async () => {
    const cal = await createTestUser();
    const dee = await createTestUser();
    await addAttempt(cal, { slo: "slo-cal", marks: 1 });
    await addAttempt(dee, { slo: "slo-dee", marks: 1 });
    useToken(cal.token);
    expect((await callConfirmed("delete_my_data", {})).structuredContent).toEqual({ deleted: 1 });
    expect(await reachable(cal)).toEqual([]);
    expect(await reachable(dee)).toEqual(["slo-dee"]);
    await deleteRowsOf([cal, dee]);
  });

  it("refuses a removed account on the next call", async () => {
    await removeMember(ann.userId, ann.orgId);
    useToken(ann.token);
    await expect(callTool("my_progress", {})).rejects.toThrow(/no longer has access/);
  });
});
