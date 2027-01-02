// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The user guide (docs.html; plans/app-docs.md) at /docs (index.md) and /docs/<page> (docs/guide/<page>.md, rendered
// at build time by guide-plugin.ts). The pages' links between each other are /docs/<page> already.

// (First: the feedback dialog's recent errors start here)
import "../feedback/errors";
import { accountMenu, loadMe } from "../pages/menu";
import { h } from "../pages/ui";
import type { GuidePage } from "./types";

/** The guide's pages in reading order; a page not listed here follows them. */
const ORDER = ["index", "accounts", "projects", "board-editor", "schematic-editor", "libraries", "drawing-sheets", "sync", "together", "simulator", "gerber-viewer", "pcb-calculator", "plugins", "writing-plugins", "history", "git", "touch", "shortcuts", "links", "feedback"];

const modules = import.meta.glob<GuidePage>("../../../docs/guide/*.md", { eager: true, import: "default" });
const rank = (slug: string) => (ORDER.includes(slug) ? ORDER.indexOf(slug) : ORDER.length);
const pages = Object.values(modules).sort((a, b) => rank(a.slug) - rank(b.slug) || a.slug.localeCompare(b.slug));

const segs = location.pathname.split("/").filter(Boolean);
const slug = segs.length === 1 ? "index" : (segs[1] ?? "");
const page = segs.length <= 2 ? pages.find((p) => p.slug === slug) : undefined;
const url = (p: GuidePage) => (p.slug === "index" ? "/docs" : `/docs/${p.slug}`);

const nav = document.getElementById("docs-nav")!;
nav.append(
  h("ul", {}, ...pages.map((p) => h("li", {}, h("a", { href: url(p), "aria-current": p === page ? "page" : null, text: p.slug === "index" ? "Getting started" : p.title })))),
);

const main = document.getElementById("page")!;
if (page) {
  document.title = page.slug === "index" ? "SharedCopper guide" : `${page.title} · SharedCopper guide`;
  const article = h("article", { className: "guide" }, h("h1", { text: page.title }));
  // Our own Markdown, rendered when the app was built: no one else's text reaches this
  article.insertAdjacentHTML("beforeend", page.html);
  main.append(article);
  // A link to a section (/docs/<page>#<anchor>) lands on it once the page is drawn
  if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
} else {
  document.title = "Not found · SharedCopper guide";
  main.append(h("h1", { text: "Page not found" }), h("p", {}, "There's no guide page at this address. Go to ", h("a", { href: "/docs", text: "Getting started" }), "."));
}
main.setAttribute("aria-busy", "false");

// The account menu, as on the other pages (nothing on a server without accounts)
loadMe()
  .then((me) => document.getElementById("account-slot")!.replaceWith(accountMenu(me)))
  .catch(() => document.getElementById("account-slot")!.replaceWith(h("span", { className: "muted small", text: "Couldn't check sign-in status" })));
