// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The tests' organization and repos: uploads go into an org (accounts phase 2, server/src/main.ts inNewRepo).
//
//  - testOrg(dataDir): through the server's admin command (src/admin.ts), the user test@example.com and their
//    personal org "test", for tests that upload through the API (the form's `org` field). Run it before or
//    while the server runs on that data dir; again is fine.
//  - testRepo(db): a repo in that org, straight in the database, for store-level tests (ProjectStore and
//    BoardStore's create take a repo id).

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { AccountsDb } from "../src/accounts-db.ts";
import type { MetaDb } from "../src/db.ts";
import * as t from "../src/db/schema.ts";

export const TEST_ORG = "test";
const ADMIN = fileURLToPath(new URL("../src/admin.ts", import.meta.url));

export function testOrg(dataDir: string): string {
  const r = spawnSync(process.execPath, [ADMIN, "--data", dataDir, "user", "add", "--email", "test@example.com", "--name", "Test", "--login", TEST_ORG], {
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error(`admin.ts user add failed (${r.status}): ${r.stderr}`);
  const { org } = JSON.parse(r.stdout.trim().split("\n").pop()!) as { org: string };
  if (org !== TEST_ORG) throw new Error(`the test user's org is ${org}, not ${TEST_ORG} (a data dir used by something else?)`);
  return org;
}

/** A server's arguments @a args, after testOrg() on the data dir they name (`--data <dir>`). */
export function withTestOrg<T extends string[]>(args: T): T {
  const i = args.indexOf("--data");
  if (i < 0 || !args[i + 1]) throw new Error("withTestOrg: the arguments have no --data <dir>");
  testOrg(args[i + 1]);
  return args;
}

/** A repo named @a name in the org "test" (made with its user the first time), in @a db directly. */
export async function testRepo(db: MetaDb, name = "test-repo"): Promise<string> {
  const accounts = new AccountsDb(db);
  let org = await accounts.orgBySlug(TEST_ORG);
  if (!org) {
    const userId = `test-user-${Date.now()}`;
    const now = new Date();
    db.drizzle.insert(t.user).values({ id: userId, name: "Test", email: `${userId}@example.com`, emailVerified: false, createdAt: now, updatedAt: now }).run();
    await accounts.createPersonalOrg({ userId, name: "Test", slug: TEST_ORG });
    org = (await accounts.orgBySlug(TEST_ORG))!;
  }
  return (await accounts.createRepo({ orgId: org.id, name })).id;
}
