// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A list of repos (the home page, an org's or folder's page): each one's path (/<org>[/<folder>]/<repo>), whether
// it's public, its name and description.

import type { RepoSummary } from "../account-types";
import { h } from "./ui";

/** @a repos as a list (@a empty: what to say when there are none, if anything; @a showOrg: their org and folders too). */
export function repoList(repos: RepoSummary[], empty: string | Node | null, showOrg = true) {
  const ul = h("ul", { className: "repo-list", "aria-label": "Repositories" });
  for (const r of repos)
    ul.append(
      h(
        "li",
        { className: "repo", "data-repo": r.path },
        h("a", { className: "repo-name", href: r.url }, showOrg ? h("span", { className: "repo-org", text: `${r.folder ? `${r.org}/${r.folder}` : r.org}/` }) : null, r.slug),
        h("span", { className: `badge ${r.public ? "public" : "private"}`, text: r.public ? "Public" : "Private" }),
        r.name !== r.slug ? h("span", { className: "muted", text: r.name }) : null,
        r.description ? h("p", { className: "repo-description", text: r.description }) : null,
      ),
    );
  if (!repos.length && empty) ul.append(h("li", { className: "empty" }, empty));
  return ul;
}
