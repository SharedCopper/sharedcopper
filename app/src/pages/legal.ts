// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /terms and /privacy: the server's Terms of Service and Privacy Policy (GET /api/legal; server/src/terms.ts, which
// serves these pages only where the server has terms). A signed-in user who hasn't accepted the current pair is sent
// to /terms?next=<path> (by the server for a page load, by loadMe and api() in a page): it shows the terms with an
// accept panel at the end (agree, the AI training setting of their personal org, Accept), then goes back to next.

import type { Legal, Me } from "../account-types";
import { signOut } from "./menu";
import { api, card, h, statusLine, toggle } from "./ui";

/** Where to go after accepting: a path on this site, else home. */
function nextPath(): string {
  const next = new URLSearchParams(location.search).get("next");
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}

export async function legalPage(main: HTMLElement, me: Me, which: "terms" | "privacy") {
  const legal = await api<Legal>("/api/legal");
  const doc = legal[which];
  document.title = `${doc.title} · SharedCopper`;
  const article = h("article", { className: "guide legal" }, h("h1", { text: doc.title }), h("p", { className: "muted", text: `Effective ${doc.effective}` }));
  // The server operator's own documents, rendered by the server from its TERMS_DIR: no one else's text reaches this
  article.insertAdjacentHTML("beforeend", doc.html);
  main.append(article);
  if (which === "terms" && me.user && legal.accepted === false) main.append(acceptPanel(legal));
  // A link to a section (/terms#<anchor>) lands on it once the page is drawn
  if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
}

/** Agree, choose the personal org's AI training setting, and accept: the record is the server's (terms_acceptances). */
function acceptPanel(legal: Legal): HTMLElement {
  const status = statusLine();
  let agreed = false;
  let aiTraining = legal.aiTraining ?? true;
  const accept = h("button", { type: "button", className: "primary", id: "accept-terms", text: "Accept and continue", disabled: true });
  const agree = toggle("I've read and agree to the Terms of Service and the Privacy Policy", false, (on) => {
    agreed = on;
    accept.disabled = !on;
  });
  const training = toggle("Use private projects to improve SharedCopper's AI", aiTraining, (on) => (aiTraining = on));
  accept.addEventListener("click", async () => {
    if (!agreed) return;
    accept.disabled = true;
    status.set("Saving…");
    try {
      await api("/api/legal/accept", { method: "POST", body: { terms: legal.terms.effective, privacy: legal.privacy.effective, aiTraining } });
      location.replace(nextPath());
    } catch (e) {
      status.set(`Not saved: ${(e as Error).message}`, true);
      accept.disabled = false;
    }
  });
  const leave = h("button", {
    type: "button",
    className: "link-btn",
    text: "Sign out instead",
    onclick: () => void signOut("/").catch((e) => status.set((e as Error).message, true)),
  });
  const panel = card(
    "Accept to continue",
    h("p", {}, "To use SharedCopper, accept the Terms of Service above and the ", h("a", { href: "/privacy", text: "Privacy Policy" }), "."),
    agree.el,
    training.el,
    h(
      "p",
      { className: "muted small" },
      "This setting covers your personal projects. Each organization you share has its own, which its owners set in the organization's settings. ",
      h("a", { href: "#ai-and-machine-learning", text: "What this means" }),
    ),
    h("div", { className: "accept-actions" }, accept, leave),
    status.el,
  );
  panel.id = "accept";
  return panel;
}
