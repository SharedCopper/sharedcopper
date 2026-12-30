// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /join/<code>, for an invite link to one project (server/src/repo-share.ts; a sign-up invite's link of the same shape
// goes on to /login): who shares what, and a button that joins. Opening the page changes nothing.

import type { JoinInfo, Me, SignInMethods } from "../account-types";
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
    const [href, text] = me.user ? ["/", "Go to your repositories"] : ["/login", "Sign in"];
    main.append(h("p", { className: "notice", text: (e as Error).message }), h("p", {}, h("a", { className: "btn", href, text })));
    return;
  }
  // (Someone who has that access already just goes there)
  if (info.url) return location.replace(info.url);
  head(info.name);
  const can = info.role === "editor" ? "edit its schematic, board, and files" : "view and download its schematic, board, and files";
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
  const open = !me.user && (await api<SignInMethods>("/api/sign-in-methods")).signup === "open";
  const signIn = h("a", { className: "btn primary provider", id: "join-sign-in", href: `/login?next=${encodeURIComponent(location.pathname)}`, text: open ? "Sign in or create an account" : "Sign in to join" });
  const account = me.user
    ? `You'll join as ${me.user.name.replace(/ /g, "\u00a0")}${me.user.handle ? ` (@${me.user.handle})` : ""}.`
    : open
      ? "You'll come back here to join."
      : "Joining needs an account. This server is invite-only, and this link doesn't make an account: if you're new here, ask a server admin for a sign-up invite first.";
  main.append(
    card(
      "You're invited",
      h("p", {}, info.by ? h("strong", { text: info.by.replace(/ /g, "\u00a0") }) : "Someone", " invited you to join ", h("strong", { text: info.name }), ` in ${info.org} as ${info.role === "editor" ? "an editor" : "a viewer"}: you can ${can}.`),
      me.user ? null : h("p", { className: "muted", text: "SharedCopper is an editor for KiCad schematics and boards that runs in the browser." }),
      me.user ? join : signIn,
      h("p", { className: "muted small", text: account }),
      status.el,
    ),
  );
}
