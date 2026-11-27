// SPDX-License-Identifier: AGPL-3.0-or-later
//
// drizzle-kit: `bun run db:generate` writes a migration into drizzle/ for a change of src/db/schema.ts.
// The server applies them at start-up (src/db.ts); Cloudflare D1 takes the same SQL.

import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});
