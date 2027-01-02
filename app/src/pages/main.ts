// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The account pages (account.html; plans/accounts-phase2.md step 6), one shell for several paths the server
// serves it at (server/src/main.ts, repo-http.ts):
//
//   /login                        sign in, or make an account (login.ts)
//   /settings                     the signed-in user's account (settings.ts)
//   /join/<code>                  an invite link to one project (join.ts)
//   /oauth/consent                an app asks to act for the signed-in user (oauth-consent.ts)
//   /<org>                        an organization, or a user's page (org.ts)
//   /<org>/<folder path>          a folder in it (folder.ts; plans/orgs-and-folders.md)
//   /<repo path>/-/files[/<folder>]  every file of a repo's project (files.ts)
//   /<repo path>/-/settings       a repo's settings (repo-settings.ts): <org>[/<folder path>]/<repo>
//   /admin/feedback               server admins: the feedback sent from the app (feedback-admin.ts)
//   /go/<place>                   a tool, panel, dialog, or setting, in the project used last (go.ts)
//   /terms, /privacy              the server's terms, and accepting them (legal.ts; only where it has terms)
//   /admin/names                  server admins: the other names orgs' owners asked for (names-admin.ts)

// (First: the feedback dialog's recent errors start here)
import "../feedback/errors";
import { accountMenu, loadMe } from "./menu";
import { h } from "./ui";

const main = document.getElementById("page")!;
const segs = location.pathname.split("/").filter(Boolean).map(decodeURIComponent);

async function route() {
  const me = await loadMe();
  document.getElementById("account-slot")!.replaceWith(accountMenu(me));
  if (!me) {
    main.append(h("h1", { text: "No accounts here" }), h("p", { text: "This server has no data directory, so it has no accounts or organizations." }));
    return;
  }
  if (segs.length === 1 && segs[0] === "login") return (await import("./login")).loginPage(main, me);
  if (segs.length === 1 && segs[0] === "settings") return (await import("./settings")).settingsPage(main, me);
  if (segs.length === 1 && (segs[0] === "terms" || segs[0] === "privacy")) return (await import("./legal")).legalPage(main, me, segs[0]);
  if (segs.length === 1) return (await import("./org")).orgPage(main, me, segs[0]);
  if (segs.length === 2 && segs[0] === "join") return (await import("./join")).joinPage(main, me, segs[1]);
  if (segs.length === 2 && segs[0] === "oauth" && segs[1] === "consent") return (await import("./oauth-consent")).consentPage(main, me);
  if (segs.length === 2 && segs[0] === "admin" && segs[1] === "feedback") return (await import("./feedback-admin")).feedbackAdminPage(main, me);
  if (segs.length === 2 && segs[0] === "admin" && segs[1] === "names") return (await import("./names-admin")).namesAdminPage(main, me);
  if (segs.length >= 4 && segs.at(-2) === "-" && segs.at(-1) === "settings") return (await import("./repo-settings")).repoSettingsPage(main, me, segs.slice(0, -2).join("/"));
  if (segs.length >= 2 && segs[0] === "go") return (await import("./go")).goPage(main, me, segs.slice(1).join("/"));
  const dash = segs.indexOf("-");
  if (dash >= 2 && segs[dash + 1] === "files") return (await import("./files")).filesPage(main, me, segs.slice(0, dash).join("/"), segs.slice(dash + 2).join("/"));
  if (segs.length >= 2 && dash < 0) return (await import("./folder")).folderPage(main, me, segs);
  main.append(h("h1", { text: "Not found" }));
}

route()
  .catch((e) => main.append(h("p", { className: "notice error", role: "alert", text: `This page didn't load: ${(e as Error).message}` })))
  .finally(() => main.setAttribute("aria-busy", "false"));
