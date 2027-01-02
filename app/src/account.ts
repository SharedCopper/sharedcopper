// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The signed-in account, from the server's session (better-auth's GET /api/auth/get-session; plans/accounts-phase2.md).
// Null signed out, and on a server without accounts (no data dir: /api/auth answers 400), where pages go by the
// name typed into them (collab/identity.ts resolveName). Asked once per page.

export interface Account {
  id: string;
  name: string;
}

let current: Promise<Account | null> | null = null;
let accounts = true;

/** Who is signed in on this page, or null. */
export function currentAccount(): Promise<Account | null> {
  current ??= (async () => {
    const r = await fetch("/api/auth/get-session", { headers: { accept: "application/json" } });
    // A server without accounts
    if (r.status === 400) {
      accounts = false;
      return null;
    }
    if (!r.ok) throw new Error(`the server didn't say who is signed in (${r.status} ${r.statusText})`);
    const s = (await r.json()) as { user?: { id: string; name: string } } | null;
    return s?.user ? { id: s.user.id, name: s.user.name } : null;
  })();
  return current;
}

/** The server has accounts, so someone signed out is a guest to it, whatever they call themselves. */
export async function hasAccounts(): Promise<boolean> {
  await currentAccount();
  return accounts;
}
