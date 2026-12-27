import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db/tenant";
import { createTestUser } from "./auth";
import { requireDatabase, testQuestion, withOwner } from "./neon";

// The content tables: everyone reads the same rows, nobody but the loader
// writes them, and the shape rules hold in the database itself.

describe("content tables", () => {
  it("force row-level security on every table that has a user_id", async () => {
    requireDatabase();
    const { rows } = await withOwner((c) =>
      c.query<{ name: string; forced: boolean }>(
        `SELECT c.relname AS name, c.relrowsecurity AND c.relforcerowsecurity AS forced
           FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'user_id'
          WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' ORDER BY 1`,
      ),
    );
    expect(rows.map((r) => r.name)).toContain("attempts");
    expect(rows.filter((r) => !r.forced)).toEqual([]);
  });

  it("can't be written by the app", async () => {
    const user = await createTestUser();
    for (const sql of ["UPDATE slos SET text = 'x'", "DELETE FROM questions", "INSERT INTO levels VALUES ('ssc', 'x')", "UPDATE subjects SET name = 'x'"]) {
      await expect(forTenant(user, (c) => c.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
  });

  it("refuses an MCQ without four options and one key", async () => {
    await testQuestion("slo-mcq");
    await withOwner(async (c) => {
      const add = async (keys: boolean[]) => {
        await c.query("BEGIN");
        try {
          const { rows } = await c.query<{ id: number }>(
            "INSERT INTO questions (slo_id, type, marks, stem) SELECT slo_id, 'mcq', 1, 'q' FROM slos WHERE code = 'slo-mcq' LIMIT 1 RETURNING question_id AS id",
          );
          for (const [i, key] of keys.entries()) {
            await c.query("INSERT INTO question_options (question_id, label, text, is_key) VALUES ($1, $2, 'o', $3)", [rows[0]!.id, "ABCD"[i], key]);
          }
          await c.query("SET CONSTRAINTS ALL IMMEDIATE");
        } finally {
          await c.query("ROLLBACK");
        }
      };
      await expect(add([true, false, false, false])).resolves.toBeUndefined();
      await expect(add([true, false, false])).rejects.toThrow(/four options/);
      await expect(add([false, false, false, false])).rejects.toThrow(/four options/);
    });
  });
});
