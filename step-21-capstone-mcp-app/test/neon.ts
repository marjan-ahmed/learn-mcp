import { env } from "cloudflare:workers";
import { Client } from "pg";
import { forTenant } from "../src/db/tenant";
import type { TestUser } from "./auth";

// Attempts for the tests, in the real Neon dev branch. Every user is new on
// each run, and each file deletes its users' rows afterwards.

export function requireDatabase(): void {
  if (!env.TEST_OWNER_DATABASE_URL) {
    throw new Error("No dev database configured. Fill in .env and .env.migrations (see .env.example) to run the database tests.");
  }
}

// The owner's connection, which bypasses row-level security: for looking at the
// result from outside and for cleaning up, never the way a tool works.
export async function withOwner<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const owner = new Client({ connectionString: env.TEST_OWNER_DATABASE_URL });
  owner.on("error", () => {});
  await owner.connect();
  try {
    return await fn(owner);
  } finally {
    await owner.end().catch(() => {});
  }
}

// A subject made up for the tests, so no test depends on real content.
const TEST_SUBJECT = "test-subject";

// A CRQ for the SLO code, creating the subject, topic and SLO it sits under.
export async function testQuestion(slo: string, marks = 3): Promise<number> {
  return withOwner(async (c) => {
    const one = async (sql: string, values: unknown[]) => (await c.query<{ id: number }>(sql, values)).rows[0]!.id;
    const subject = await one(
      `INSERT INTO subjects (level_code, slug, name, config) VALUES ('ssc', $1, 'Test', '{}')
       ON CONFLICT (level_code, slug) DO UPDATE SET name = 'Test' RETURNING subject_id AS id`,
      [TEST_SUBJECT],
    );
    const topic = await one(
      `INSERT INTO topics (subject_id, grade, number, title, free) VALUES ($1, 10, 11, 'Test', true)
       ON CONFLICT (subject_id, grade, number) DO UPDATE SET free = true RETURNING topic_id AS id`,
      [subject],
    );
    const subtopic = await one(
      `INSERT INTO subtopics (topic_id, number, title) VALUES ($1, 1, 'Test')
       ON CONFLICT (topic_id, number) DO UPDATE SET title = 'Test' RETURNING subtopic_id AS id`,
      [topic],
    );
    const sloId = await one(
      `INSERT INTO slos (subtopic_id, code, text, command_word, level) VALUES ($1, $2, 'Test', 'define', 'remember')
       ON CONFLICT (subtopic_id, code) DO UPDATE SET text = 'Test' RETURNING slo_id AS id`,
      [subtopic, slo],
    );
    return one("INSERT INTO questions (slo_id, type, marks, stem) VALUES ($1, 'crq', $2, 'Test') RETURNING question_id AS id", [sloId, marks]);
  });
}

export type NewAttempt = { slo: string; marks: number; of?: number };

// Saves an attempt as the person themself, through the same path a tool takes.
export async function addAttempt(user: TestUser, a: NewAttempt): Promise<void> {
  const question = await testQuestion(a.slo, a.of);
  await forTenant(user, (c) =>
    c.query("INSERT INTO attempts (org_id, user_id, question_id, marks_awarded) VALUES ($1, $2, $3, $4)", [user.orgId, user.userId, question, a.marks]),
  );
}

export async function deleteRowsOf(users: TestUser[]): Promise<void> {
  const ids = users.map((u) => u.userId);
  await withOwner(async (owner) => {
    await owner.query("DELETE FROM org_passes WHERE org_id = ANY ($1::text[])", [users.map((u) => u.orgId)]);
    // Payment tables in this order, because each points at the next.
    for (const table of ["payment_events", "payments", "checkouts", "seats", "answer_records", "attempts", "marking_checks", "study_profiles", "slo_drawings", "practice_states", "usage_counters", "confirmations", "audit_log"]) {
      await owner.query(`DELETE FROM ${table} WHERE user_id = ANY ($1::text[])`, [ids]);
    }
  });
}

// A paid month, as the owner's script gives one. For tests that make more calls
// than Free allows, or that need every chapter.
export async function givePass(user: TestUser): Promise<void> {
  await withOwner((c) => c.query("SELECT add_pass($1, 'monthly', 'manual', $2)", [user.orgId, `test-${crypto.randomUUID()}`]));
}
