// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /join/<code>, for an invite link to one project (server/src/repo-share.ts; a sign-up invite's link of the same shape
// goes on to /login): who shares what, and a button that joins. Opening the page changes nothing.

import type { JoinInfo, Me } from "../account-types";
import { api, card, h, statusLine } from "./ui";

export async function joinPage(main: HTMLElement, me: Me, code: string) {
  document.title = "Invite · SharedCopper";
  main.classList.add("signin");
  const head = (text: string) => main.append(h("header", { className: "page-head" }, h("h1", { text })));
  const path = `/api/join/${encodeURIComponent(code)}`;
  let info: JoinInfo;
  try {
    info = await api<JoinInfo>(path);
  } catch (e) {
    if (![404, 410].includes((e as { status?: number }).status ?? 0)) throw e;
    head("This link doesn't work");
    main.append(h("p", { className: "notice", text: (e as Error).message }));
    return;
  }
  // (Someone who has that access already just goes there)
  if (info.url) return location.replace(info.url);
  head(info.name);
  const can = info.role === "editor" ? "edit its schematic, board, and files" : "look at everything in it and download its files";
  const status = statusLine();
  const join = h("button", {
    type: "button",
    className: "provider primary",
    id: "join",
    text: "Join project",
    onclick: async () => {
      join.disabled = true;
      status.set("Joining…");
      try {
        location.assign((await api<{ url: string }>(path, { method: "POST" })).url);
      } catch (e) {
        join.disabled = false;
        status.set(`You haven't joined: ${(e as Error).message}`, true);
      }
    },
  });
  const signIn = h("a", { className: "btn primary provider", id: "join-sign-in", href: `/login?next=${encodeURIComponent(location.pathname)}`, text: "Sign in to join" });
  main.append(
    card(
      "You're invited",
      h("p", {}, info.by ? h("strong", { text: info.by.replace(/ /g, "\u00a0") }) : "Someone", ` invites you to the project `, h("strong", { text: info.name }), ` in ${info.org}, as ${info.role === "editor" ? "an editor" : "a viewer"}: you can ${can}.`),
      me.user ? join : signIn,
      status.el,
    ),
  );
}
