import { z } from "zod";

// Which isolation model a company is on (TENANCY.md, decisions 1 and 2).
//   shared:     the shared Neon database, with row-level security (step 6).
//   enterprise: the company's own Neon database, behind its own Hyperdrive
//               config, with the same migrations and row-level security.
//
// A company's tier and database binding live in the server's own `tenants`
// table, looked up by the company from the verified token, never from a tool
// argument (TENANCY.md, decision 4). The lookup is in src/tenant/config.ts.
export const TierSchema = z.enum(["shared", "enterprise"]);
export type Tier = z.infer<typeof TierSchema>;
