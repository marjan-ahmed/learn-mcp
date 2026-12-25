import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestUser, type TestUser } from "./auth";
import { forTenant } from "../src/db/tenant";
import { testEmbed, TEST_EMBED_MODEL } from "../src/embed";
import { toVector } from "../src/search";
import { callTool, useToken } from "./mcp";
import { deleteCompanies, requireDatabase, withOwner } from "./neon";

// Searching by meaning, and the one thing that must never happen (prompt 5):
// one company's search returning another company's passage.
//
// A and B are BOTH shared tier, so their rows live in the same database and
// row-level security is the only wall between them. That is the case worth
// testing here; test/tenancy/ already covers a company in its own database.
//
// B's only rule is the question word for word. If a search ever forgot the
// company, B's passage would score 1.0 - nearer than anything A owns - so a
// leak could not hide in the middle of the list.

const QUESTION = "What discount can a manager approve on a large order?";

// A's three rules. Each answers the question in its own words, so a search for
// it should find all three, nearest first.
const A_RULES = [
  { line: 3, content: "1. A manager may discount up to 40 percent on one order." },
  { line: 4, content: "2. A manager may approve a discount on a large order." },
  { line: 5, content: "3. Large orders get a discount when a manager approves it." },
];
const B_RULE = { line: 3, content: QUESTION };

// Both companies' products carry the same sentence, so their vectors are
// identical: a leaked search would return them side by side, and only the name
// would give it away.
const SCANNER = "Handheld barcode scanner for counting stock in a warehouse.";
const A_PRODUCT = { product_id: 1, name: "Alpha Scanner" };
const B_PRODUCT = { product_id: 7001, name: "Bravo Scanner" };

let a!: TestUser;
let b!: TestUser;
let nobody!: TestUser; // a company with no policies and no products at all

beforeAll(async () => {
  requireDatabase();
  a = await createTestUser("admin");
  b = await createTestUser("admin");
  nobody = await createTestUser("admin");

  await seedPolicies(a.orgId, A_RULES);
  await seedPolicies(b.orgId, [B_RULE]);
  await seedProduct(a.orgId, A_PRODUCT.product_id, A_PRODUCT.name);
  await seedProduct(b.orgId, B_PRODUCT.product_id, B_PRODUCT.name);
}, 120_000);

afterAll(async () => {
  const orgIds = [a.orgId, b.orgId, nobody.orgId];
  await deleteCompanies(orgIds);
  // deleteCompanies cleans the sales tables it knows about. The policy tables
  // are not sales data, so they go here, with the owner's connection; the
  // passages follow their document by ON DELETE CASCADE.
  await withOwner((owner) => owner.query("DELETE FROM policy_documents WHERE org_id = ANY($1::text[])", [orgIds]));
}, 120_000);

// Writes one document per company, one row per rule, with the vectors this
// suite's embedder would produce. The tool embeds the question with the same
// model (EMBEDDER=test in vitest.config.ts), so the two sides match.
async function seedPolicies(orgId: string, rules: { line: number; content: string }[]): Promise<void> {
  const vectors = testEmbed(rules.map((rule) => rule.content));
  await forTenant({ orgId }, async (client) => {
    await client.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'discounts', 'Discounts')", [orgId]);
    for (const [index, rule] of rules.entries()) {
      await client.query(
        "INSERT INTO policy_passages (org_id, document_id, line, content, embedding_model, embedding) VALUES ($1, 'discounts', $2, $3, $4, $5::vector(1024))",
        [orgId, rule.line, rule.content, TEST_EMBED_MODEL, toVector(vectors[index])],
      );
    }
  });
}

// One product with an embedded description, so find_products has something to
// compare a search with. The description is the same sentence for both
// companies, on purpose (see SCANNER above).
async function seedProduct(orgId: string, productId: number, name: string): Promise<void> {
  const [vector] = testEmbed([SCANNER]);
  await forTenant({ orgId }, async (client) => {
    await client.query("INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, $2)", [orgId, `${name} Gear`]);
    await client.query(
      "INSERT INTO products (org_id, product_id, category_id, name, price, description, description_embedding) VALUES ($1, $2, 1, $3, 10, $4, $5::vector(1024))",
      [orgId, productId, name, SCANNER, toVector(vector)],
    );
  });
}

type Passage = { document: string; document_id: string; line: number; content: string; similarity: number };

describe("search_sales_policy", { timeout: 120_000 }, () => {
  it("returns the caller's own nearest passages with document, line and similarity", async () => {
    useToken(a.token);
    const reply = await callTool("search_sales_policy", { question: QUESTION });
    expect(reply.isError).toBeFalsy();

    const result = reply.structuredContent;
    expect(result.abstained).toBe(false);
    expect(result.model).toBe(TEST_EMBED_MODEL);
    expect(result.threshold).toBeGreaterThan(0);
    expect(result.passages).toHaveLength(A_RULES.length);

    for (const passage of result.passages as Passage[]) {
      expect(passage.document).toBe("Discounts");
      expect(passage.document_id).toBe("discounts");
      expect(A_RULES.map((rule) => rule.line)).toContain(passage.line);
      expect(A_RULES.map((rule) => rule.content)).toContain(passage.content);
      expect(passage.similarity).toBeGreaterThanOrEqual(result.threshold);
    }

    // Nearest first, which is the order the tool promises the model.
    const similarities = (result.passages as Passage[]).map((passage) => passage.similarity);
    expect([...similarities].sort((x, y) => y - x)).toEqual(similarities);

    // The text tells the model what to cite, not just what was found.
    expect(reply.content[0]!.text).toContain("Discounts, line");
  });

  it("abstains below the floor instead of citing something nearly right", async () => {
    useToken(a.token);
    const reply = await callTool("search_sales_policy", { question: "What is the airspeed velocity of an unladen swallow?" });
    expect(reply.isError).toBeFalsy();

    const result = reply.structuredContent;
    expect(result.abstained).toBe(true);
    expect(result.passages).toEqual([]);
    // The message is what the model repeats to the user, so it has to say the
    // policies don't cover it, and say not to guess.
    expect(reply.content[0]!.text).toContain("policies don't cover");
    expect(reply.content[0]!.text).not.toContain("A manager may discount");
  });

  it("never returns another company's passage", async () => {
    useToken(a.token);
    const reply = await callTool("search_sales_policy", { question: QUESTION });
    const contents = (reply.structuredContent.passages as Passage[]).map((passage) => passage.content);

    // Not one of B's, which is the nearest passage of all.
    expect(contents).not.toContain(B_RULE.content);
    for (const content of contents) expect(A_RULES.map((rule) => rule.content)).toContain(content);

    // Not vacuous: B owns the passage and does get it back, so the row exists,
    // is reachable by its owner, and was genuinely left out of A's answer.
    useToken(b.token);
    const theirs = await callTool("search_sales_policy", { question: QUESTION });
    expect(theirs.structuredContent.passages[0].content).toBe(B_RULE.content);
  });

  it("abstains with a setup message when the company has no policies at all", async () => {
    useToken(nobody.token);
    const reply = await callTool("search_sales_policy", { question: QUESTION });
    expect(reply.structuredContent.abstained).toBe(true);
    expect(reply.structuredContent.passages).toEqual([]);
    expect(reply.content[0]!.text).toContain("npm run embed");
  });
});

describe("find_products", { timeout: 120_000 }, () => {
  it("finds the caller's own products by meaning and no others", async () => {
    useToken(a.token);
    const reply = await callTool("find_products", { search: "a scanner for counting stock in a warehouse" });
    expect(reply.isError).toBeFalsy();

    const result = reply.structuredContent;
    expect(result.model).toBe(TEST_EMBED_MODEL);
    expect(result.products).toHaveLength(1);
    expect(result.products[0].product_id).toBe(A_PRODUCT.product_id);
    expect(result.products[0].name).toBe(A_PRODUCT.name);
    expect(result.products[0].description).toBe(SCANNER);
    expect(result.products[0].similarity).toBeGreaterThan(0);

    // B's product carries the same description, so it would have matched just
    // as well. It must not be here.
    expect(JSON.stringify(result)).not.toContain(B_PRODUCT.name);
    expect(JSON.stringify(result)).not.toContain(String(B_PRODUCT.product_id));
    expect(reply.content[0]!.text).toContain("list_orders");
  });

  it("says so when the company has no embedded descriptions", async () => {
    useToken(nobody.token);
    const reply = await callTool("find_products", { search: "a scanner for counting stock" });
    expect(reply.isError).toBeFalsy();
    expect(reply.structuredContent.products).toEqual([]);
    expect(reply.content[0]!.text).toContain("npm run embed");
  });
});
