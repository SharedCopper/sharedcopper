// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A list of repos (the home page, an org's or folder's page): each one's thumbnail (thumbnail.ts), path
// (/<org>[/<folder>]/<repo>), whether it's public, its name, description, and quick actions (Copy link, Settings).

import type { Me, RepoSummary } from "../account-types";
import { thumbnailTile } from "../thumbnail";
import { icon } from "../icons";
import { h } from "./ui";

export interface RepoListOptions {
  /** Show `<org>[/<folder>]/` before the repo slug (default true). */
  showOrg?: boolean;
  /** Whether the viewer can open repository settings (`/-/settings`) for repo @a r. */
  canManage?: (r: RepoSummary) => boolean;
}

/** Whether @a me can manage repository settings for @a r (org owner, folder owner, or server admin). */
export function canManageRepo(me: Me | null, r: RepoSummary): boolean {
  if (!me?.user) return false;
  if (me.user.admin) return true;
  if (me.orgs.some((o) => o.slug === r.org && o.role === "owner")) return true;
  if (r.folder) {
    return me.folders.some((f) => f.org === r.org && f.role === "owner" && (r.folder === f.path || r.folder.startsWith(`${f.path}/`)));
  }
  return false;
}

/** Compact one-click copy link button for a repo row. */
function copyRepoLink(r: RepoSummary) {
  const ic = h("span", { className: "btn-ic-wrap", "aria-hidden": "true" }, icon("link"));
  const lbl = h("span", { text: "Copy link" });
  const btn = h(
    "button",
    { type: "button", className: "repo-action-btn", "aria-label": `Copy link to ${r.name}` },
    ic,
    lbl,
  );
  let timer: ReturnType<typeof setTimeout> | null = null;
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(`${location.origin}${r.url}`);
      ic.replaceChildren(icon("check"));
      lbl.textContent = "Copied";
      btn.classList.add("copied");
    } catch {
      lbl.textContent = "Failed";
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      ic.replaceChildren(icon("link"));
      lbl.textContent = "Copy link";
      btn.classList.remove("copied");
    }, 1800);
  });
  return btn;
}

/** @a repos as a list (@a empty: what to say when there are none, if anything; @a opts: showOrg boolean or options). */
export function repoList(repos: RepoSummary[], empty: string | Node | null, opts: boolean | RepoListOptions = true) {
  const options: RepoListOptions = typeof opts === "boolean" ? { showOrg: opts } : opts;
  const showOrg = options.showOrg ?? true;
  const ul = h("ul", { className: "repo-list", "aria-label": "Repositories" });
  for (const r of repos) {
    const canManage = options.canManage?.(r) ?? false;
    const actions = h(
      "div",
      { className: "repo-actions" },
      copyRepoLink(r),
      canManage
        ? h(
            "a",
            { className: "btn repo-action-btn", href: `${r.url}/-/settings`, "aria-label": `Settings for ${r.name}` },
            icon("settings"),
            h("span", { text: "Settings" }),
          )
        : null,
    );
    ul.append(
      h(
        "li",
        { className: "repo has-thumb", "data-repo": r.path },
        // (The picture opens the repo too; the name is its link for keyboards and screen readers)
        h("a", { className: "thumb-link", href: r.url, tabindex: "-1", "aria-hidden": "true" }, thumbnailTile(r.thumbnail)),
        h(
          "div",
          { className: "repo-body" },
          h(
            "div",
            { className: "repo-head-row" },
            h("a", { className: "repo-name", href: r.url }, showOrg ? h("span", { className: "repo-org", text: `${r.folder ? `${r.org}/${r.folder}` : r.org}/` }) : null, r.slug),
            h("span", { className: `badge ${r.public ? "public" : "private"}`, text: r.public ? "Public" : "Private" }),
            r.name !== r.slug ? h("span", { className: "muted", text: r.name }) : null,
            actions,
          ),
          r.description ? h("p", { className: "repo-description", text: r.description }) : null,
        ),
      ),
    );
  }
  if (!repos.length && empty) ul.append(h("li", { className: "empty" }, empty));
  return ul;
}
