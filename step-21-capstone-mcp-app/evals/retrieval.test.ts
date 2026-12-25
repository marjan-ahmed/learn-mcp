// evals/retrieval.test.ts - Retrieval evals for step 8 semantic search
//
// Runs as a vitest test. Reports found-in-top-three and correct abstentions.
// CI runs with EMBEDDER=test (set in vitest.config.ts).
// Local runs can use EMBEDDER=workers-ai with a real Workers AI token.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { env } from "cloudflare:workers";
import { createTestUser } from "../test/auth";
import { callTool, useToken } from "../test/mcp";
import { forTenant } from "../src/db/tenant";
import { embed, embeddingModel } from "../src/embed";
import { minSimilarity, toVector, SEARCH_PASSAGES_SQL } from "../src/search";
// The question set itself: evals/retrieval.json, the file the step's README
// names and the checklist asks learners to record. Vite inlines it at build
// time, so this is a static import rather than a read - workerd has no file
// I/O, and an inlined copy would drift from the file CI is meant to run.
import evalsJson from "./retrieval.json";

type Expected = { document: string; line: number } | "abstain";

interface EvalQuestion {
  id: string;
  question: string;
  expected: Expected;
}

interface EvalCompany {
  name: string;
  questions: EvalQuestion[];
}

interface SearchResult {
  question: string;
  passages: { document: string; document_id: string; line: number; content: string; similarity: number }[];
  abstained: boolean;
  threshold: number;
  model: string;
}

let companies: { name: string; orgId: string; token: string; questions: EvalQuestion[] }[] = [];
let totalAnswerable = 0;
let foundInTop3 = 0;
let totalAbstain = 0;
let correctAbstain = 0;

// The same shape the JSON carries, narrowed from the type TypeScript infers
// for it: `expected` is a string or an object there, and only "abstain" is a
// string here.
const evals = evalsJson as { companies: EvalCompany[] };

// Hardcoded rules per company/document - matches search.test.ts pattern
const COMPANY_RULES: Record<string, Record<string, { line: number; content: string }[]>> = {
  "blue-harbor": {
    returns: [
      { line: 3, content: "1. Stock may be returned within 30 days of delivery, in its original packaging and unopened." },
      { line: 4, content: "2. A return needs a return authorisation number from support before the goods are shipped back." },
      { line: 5, content: "3. Returns accepted after inspection carry a 10 percent restocking fee, deducted from the refund." },
      { line: 6, content: "4. Faulty or wrongly shipped goods are replaced or refunded in full within 7 days, with the freight paid by us." },
      { line: 7, content: "5. Clearance items and special orders cannot be returned." },
    ],
    discounts: [
      { line: 3, content: "1. Trade customers pay the list price on the invoice; no discount applies to orders under 500." },
      { line: 4, content: "2. An order of 500 or more gets 5 percent off the whole order, applied before tax and shipping." },
      { line: 5, content: "3. A sales representative may discount up to 15 percent on one order when the customer buys a full pallet." },
      { line: 6, content: "4. A manager may discount up to 25 percent on one order, and the reason is recorded in the order notes before it is confirmed." },
      { line: 7, content: "5. Anything above 25 percent is refused; the customer is offered a volume price for the next quarter instead." },
    ],
    "credit-terms": [
      { line: 3, content: "1. Approved trade accounts are billed monthly and pay within 30 days of the invoice date." },
      { line: 4, content: "2. Payment within 10 days of the invoice earns 2 percent off the invoice total." },
      { line: 5, content: "3. A new account starts with a 5,000 credit limit, raised to 20,000 after six months of on-time payments." },
      { line: 6, content: "4. Orders above the account's credit limit are held until the balance is paid down." },
      { line: 7, content: "5. Invoices unpaid after 60 days stop further deliveries and go to collections." },
    ],
  },
  kestrel: {
    returns: [
      { line: 3, content: "1. Goods may be returned within 14 days of purchase with the receipt, unopened and in saleable condition." },
      { line: 4, content: "2. Opened items, perishables and clearance stock cannot be returned." },
      { line: 5, content: "3. A faulty item is refunded in full at any time within 12 months of purchase, with the receipt." },
      { line: 6, content: "4. Refunds go back to the original payment method within 5 working days of the goods reaching the store." },
      { line: 7, content: "5. Without a receipt, an exchange for the same item is the most we can do." },
    ],
    discounts: [
      { line: 3, content: "1. Walk-in and trade customers pay the shelf price on the receipt; no discount applies to orders under 50." },
      { line: 4, content: "2. Loyalty members get 5 percent off a single receipt, on stock sold at shelf price only." },
      { line: 5, content: "3. A store manager may discount up to 10 percent on one receipt, and only on stock that has been on the shelf for more than 90 days." },
      { line: 6, content: "4. Anything above 10 percent is refused at the till; the customer waits for the seasonal sale." },
      { line: 7, content: "5. Discount percentages are applied before tax, never after." },
    ],
    "credit-terms": [
      { line: 3, content: "1. Retail customers pay in full at the till or at checkout; the store does not offer customer accounts." },
      { line: 4, content: "2. Trade customers on a house account settle the full invoice within 7 days of purchase." },
      { line: 5, content: "3. Special orders need a 50 percent deposit when the order is placed, and the balance is due on collection." },
      { line: 6, content: "4. A house account overdue by more than 14 days is paused until it is cleared." },
    ],
  },
};

async function seedCompanyPolicies(orgId: string, companyName: string): Promise<void> {
  const companyDocs = COMPANY_RULES[companyName];
  if (!companyDocs) return;

  for (const [documentId, rules] of Object.entries(companyDocs)) {
    const texts = rules.map((r) => r.content);
    const model = embeddingModel({ EMBEDDER: process.env.EMBEDDER ?? "test" });
    // Vectors from the embedder this run selected, never a fixed one: seeding
    // with test vectors while the tool searches with bge-m3 would make the
    // embedding_model filter match nothing and every question abstain.
    const vectors = await embed(env, texts);

    await forTenant({ orgId }, async (client) => {
      await client.query("BEGIN");
      try {
        const title = documentId.charAt(0).toUpperCase() + documentId.slice(1);
        await client.query(
          `INSERT INTO policy_documents (org_id, document_id, title, updated_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, updated_at = now()`,
          [orgId, documentId, title],
        );
        await client.query(`DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2`, [orgId, documentId]);
        for (const [index, rule] of rules.entries()) {
          await client.query(
            `INSERT INTO policy_passages (org_id, document_id, line, content, embedding_model, embedding)
             VALUES ($1, $2, $3, $4, $5, $6::vector(1024))`,
            [orgId, documentId, rule.line, rule.content, model, toVector(vectors[index])],
          );
        }
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      }
    });
  }
  console.log(`  Seeded policies for ${companyName} (${orgId})`);
}

describe("Retrieval evals", { timeout: 180_000 }, () => {
  beforeAll(async () => {
    const embedder = process.env.EMBEDDER ?? "test";
    const model = embeddingModel({ EMBEDDER: embedder });
    // The floor the tool itself applies, read from src/search.ts rather than
    // copied here: a copy drifts, and then this prints a number nobody uses.
    const threshold = minSimilarity(model);

    console.log(`\n=== Retrieval evals (model: ${model}, embedder: ${embedder}, threshold: ${threshold}) ===\n`);

    // One throwaway company per entry in evals/retrieval.json, seeded with
    // that company's policies and signed in as its admin.
    for (const company of evals.companies) {
      const user = await createTestUser("admin");
      await seedCompanyPolicies(user.orgId, company.name);
      companies.push({ ...company, orgId: user.orgId, token: user.token });
    }
  });

  afterAll(() => {
    const foundRate = totalAnswerable > 0 ? (foundInTop3 / totalAnswerable * 100).toFixed(1) : "N/A";
    const abstainRate = totalAbstain > 0 ? (correctAbstain / totalAbstain * 100).toFixed(1) : "N/A";

    console.log("\n=== RETRIEVAL EVAL SUMMARY ===");
    console.log(`Answerable questions: ${totalAnswerable}`);
    console.log(`Found in top 3: ${foundInTop3} (${foundRate}%)`);
    console.log(`Abstain questions: ${totalAbstain}`);
    console.log(`Correct abstentions: ${correctAbstain} (${abstainRate}%)`);
    console.log("");

    // The per-question assertions are what fails the run; this summary is the
    // number a learner copies into NOTES.md, so it says so plainly when
    // nothing ran rather than reporting 0 of 0 as a pass.
    if (totalAnswerable + totalAbstain === 0) {
      console.error("No questions ran - an assertion above failed before any did.");
    } else if (foundInTop3 < totalAnswerable || correctAbstain < totalAbstain) {
      console.error("FAIL: retrieval quality dropped");
    } else {
      console.log("PASS: all retrieval targets met");
    }
  });

  it("loads companies", () => {
    expect(companies.length).toBeGreaterThan(0);
  });

  it("verifies data in database", async () => {
    const companyData = companies[0];
    const rows = await forTenant({ orgId: companyData.orgId }, async (client) => {
      const docs = await client.query("SELECT document_id, title FROM policy_documents WHERE org_id = $1", [companyData.orgId]);
      const passages = await client.query("SELECT document_id, line, content, embedding_model FROM policy_passages WHERE org_id = $1", [companyData.orgId]);
      return { docs: docs.rows, passages: passages.rows };
    });
    console.log(`  ${companyData.name}: ${rows.docs.length} documents, ${rows.passages.length} passages (${rows.passages[0]?.embedding_model ?? "none"})`);
    expect(rows.docs.length).toBeGreaterThan(0);
    expect(rows.passages.length).toBeGreaterThan(0);
  });

  it("runs raw search SQL directly", async () => {
    // The exact SQL search_sales_policy runs. The vector comes from the
    // embedder THIS run selected, because seeding wrote vectors from that same
    // embedder: a test vector compared against bge-m3 rows would be numbers
    // from two different spaces, and would mean nothing either way.
    const companyData = companies[0];
    const embedder = process.env.EMBEDDER ?? "test";
    const model = embeddingModel({ EMBEDDER: embedder });
    const [vector] = await embed(env, ["How many days do I have to return stock?"]);
    
    const rows = await forTenant({ orgId: companyData.orgId }, async (client) => {
      return client.query(SEARCH_PASSAGES_SQL, [companyData.orgId, toVector(vector), model]);
    });
    
    expect(rows.rows.length).toBeGreaterThan(0);
  });

  it("runs all retrieval questions", async () => {
    for (const companyConfig of evals.companies) {
      const companyData = companies.find((c) => c.name === companyConfig.name);
      if (!companyData) throw new Error(`Company ${companyConfig.name} not seeded`);
      
      useToken(companyData.token);

      for (const q of companyConfig.questions) {
        const result = await callTool("search_sales_policy", { question: q.question });
        const sc = result.structuredContent as SearchResult;

        if (q.expected === "abstain") {
          totalAbstain++;
          if (sc.abstained) {
            correctAbstain++;
            console.log(`  ✓ ${q.id}: correctly abstained`);
          } else {
            const top3 = sc.passages.slice(0, 3).map((p) => `${p.document_id}:${p.line}`).join(", ");
            console.log(`  ✗ ${q.id}: should abstain but got passages [${top3}]`);
          }
          expect(sc.abstained).toBe(true);
        } else {
          totalAnswerable++;
          const expected = q.expected as { document: string; line: number };
          // document_id, not document: the tool returns the document's TITLE
          // as `document` ("Returns") and its slug as `document_id`, and the
          // evals name the expected document by slug.
          const found = sc.passages.slice(0, 3).some(
            (p) => p.document_id === expected.document && p.line === expected.line
          );
          if (found) {
            foundInTop3++;
            console.log(`  ✓ ${q.id}: found in top 3`);
          } else {
            const top3 = sc.passages.slice(0, 3).map((p) => `${p.document_id}:${p.line}`).join(", ") || "(none)";
            console.log(`  ✗ ${q.id}: expected ${expected.document}:${expected.line}, top 3 = [${top3}]`);
          }
          expect(found).toBe(true);
        }
      }
    }
  });
});