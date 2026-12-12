// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /terms and /privacy: the server's Terms of Service and Privacy Policy (GET /api/legal; server/src/terms.ts, which
// serves these pages only where the server has terms). A signed-in user who hasn't accepted the current pair is sent
// to /terms?next=<path> (by the server for a page load, by loadMe and api() in a page): it shows the terms with an
// accept panel at the end (what AI training means, agree, Accept: signed with their passkey, or an offer to add one),
// then goes back to next.

import type { Legal, Me } from "../account-types";
import { startAuthentication, type PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { authClient } from "./auth-client";
import { signOut } from "./menu";
import { api, card, h, statusLine, toggle, unwrap } from "./ui";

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

/** Agree and accept, signed with a passkey where the user has one (one without is offered one, not made to add it):
 *  the record is the server's (terms_acceptances, with the signature). */
function acceptPanel(legal: Legal): HTMLElement {
  const status = statusLine();
  const dates = { terms: legal.terms.effective, privacy: legal.privacy.effective };
  let agreed = false;
  let hasPasskey = legal.passkey === true;
  const accept = h("button", { type: "button", className: "primary", id: "accept-terms", disabled: true });
  // After a passkey fails or is cancelled: its owner may be away from it, and Settings is past this page
  const unsigned = h("button", { type: "button", className: "link-btn", id: "accept-unsigned", text: "Accept without a passkey", disabled: true });
  unsigned.hidden = true;
  const addKey = h("button", { type: "button", id: "add-passkey", text: "Add a passkey" });
  const keyNote = h("p", { className: "muted small" });
  const draw = () => {
    accept.textContent = hasPasskey ? "Sign with your passkey and accept" : "Accept and continue";
    keyNote.textContent = hasPasskey
      ? "Your passkey signs your acceptance, to record that it was you."
      : "You can add a passkey to sign your acceptance and to sign in faster next time. It's optional.";
    addKey.hidden = hasPasskey;
  };
  draw();
  const agree = toggle("I've read and agree to the Terms of Service and the Privacy Policy", false, (on) => {
    agreed = on;
    accept.disabled = unsigned.disabled = !on;
  });

  /** Accept (with the passkey's response, signed), then go on; a failure is shown and the buttons come back. */
  const save = async (signWith: boolean) => {
    if (!agreed) return;
    accept.disabled = unsigned.disabled = true;
    try {
      let passkey: unknown;
      if (signWith) {
        status.set("Waiting for your passkey…");
        const { options } = await api<{ options: PublicKeyCredentialRequestOptionsJSON }>("/api/legal/challenge", { method: "POST", body: dates });
        passkey = await startAuthentication({ optionsJSON: options });
      }
      status.set("Saving…");
      await api("/api/legal/accept", { method: "POST", body: passkey ? { ...dates, passkey } : dates });
      location.replace(nextPath());
    } catch (e) {
      status.set(`Not accepted: ${(e as Error).message}`, true);
      accept.disabled = unsigned.disabled = false;
      if (signWith) unsigned.hidden = false;
    }
  };
  accept.addEventListener("click", () => void save(hasPasskey));
  unsigned.addEventListener("click", () => void save(false));
  addKey.addEventListener("click", async () => {
    addKey.disabled = true;
    status.set("");
    try {
      unwrap(await authClient.passkey.addPasskey({ name: `Passkey added ${new Date().toISOString().slice(0, 16).replace("T", " ")}Z` }));
      hasPasskey = true;
      draw();
      status.set("Passkey added. Your acceptance will be signed with it.");
    } catch (e) {
      status.set(`No passkey was added: ${(e as Error).message}`, true);
    } finally {
      addKey.disabled = false;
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
    h(
      "p",
      { className: "muted small" },
      "Your repositories, private ones included, may be used to train and improve SharedCopper's AI, unless AI training is off for their organization. ",
      h("a", { href: "#ai-and-machine-learning", text: "What this means" }),
    ),
    agree.el,
    keyNote,
    h("div", { className: "accept-actions" }, accept, addKey, unsigned, leave),
    status.el,
  );
  panel.id = "accept";
  return panel;
}
