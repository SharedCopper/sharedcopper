// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What people have at hand for a git repository (its page, a branch's page, its ssh address) as the address to clone from.

export interface GitAddress {
  url: string;
  /** The branch of a branch's page. */
  branch?: string;
}

export function gitAddress(text: string): GitAddress {
  let from = text.trim();
  if (!from) return { url: "" };
  // git@github.com:owner/name.git, ssh://git@github.com/owner/name.git
  const ssh = /^(?:ssh:\/\/)?[\w.-]+@([\w.-]+)(?::(?:\d+\/)?|\/)(.+)$/.exec(from);
  if (ssh && !/^https?:/i.test(from)) from = `https://${ssh[1]}/${ssh[2]}`;
  else if (!/^[a-z][a-z+.-]*:\/\//i.test(from) && /^[\w-]+(\.[\w-]+)+\//.test(from)) from = `https://${from}`;
  let url: URL;
  try {
    url = new URL(from);
  } catch {
    return { url: from };
  }
  // (The server says where a password goes)
  if (url.password) return { url: from };
  // A page inside the repository: /tree/<branch> (GitHub), /-/tree/<branch> (GitLab), /src/branch/<branch> (Gitea, Forgejo)
  const page = /^(\/[^/]+(?:\/[^/]+)+?)(?:\/-)?\/(tree|blob|src\/branch)\/([^/]+)(\/.*)?$/.exec(url.pathname);
  const path = (page?.[1] ?? url.pathname).replace(/\/+$/, "");
  return { url: `${url.origin}${path}`, ...(page ? { branch: decodeURIComponent(page[3]) } : {}) };
}
