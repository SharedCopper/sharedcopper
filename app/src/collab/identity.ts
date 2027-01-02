// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Who this page is to the people it works with: a name, and the colour it always has.

import { currentAccount, hasAccounts } from "../account";

/** Each at least 4.5:1 under the white initials, and clear on the dark canvas. */
const PALETTE = ["#ca480a", "#1875c7", "#27843a", "#ae3ec9", "#9d6500", "#0c7f93", "#d6336c"];

/** A user's colour (presence, previews), the same on every page. */
export function colorFor(name: string) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

const NAME_KEY = "sharedcopper.name";

function storedName() {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

/** The name this page goes by: the account's when signed in, Guest when signed out (the server names peers so anyway);
 *  on a server without accounts, ?name=, the one stored in this browser, or asked for once. */
export async function resolveName(params: URLSearchParams): Promise<string> {
  const account = await currentAccount();
  if (account) return account.name;
  if (await hasAccounts()) return "Guest";
  const fromUrl = params.get("name");
  if (fromUrl) return fromUrl;
  const stored = storedName();
  if (stored) return stored;
  const dialog = document.getElementById("name-dialog") as HTMLDialogElement | null;
  const input = document.getElementById("name-input") as HTMLInputElement | null;
  if (!dialog || !input) return `user-${Math.floor(Math.random() * 1000)}`;
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener("close", resolve, { once: true }));
  const name = input.value.trim() || `user-${Math.floor(Math.random() * 1000)}`;
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // private window
  }
  return name;
}
