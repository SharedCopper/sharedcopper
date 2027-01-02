// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Org and repo slugs: the names in /<org>/<repo> (plans/repo-model.md "URL scheme"). Lowercase letters,
// digits and single hyphens inside, 1–39 characters (GitHub's limit for user and org names). Top-level
// route names are reserved so an org can never shadow a page or an endpoint.

const SLUG = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;

/** First path segments the server or the app own (main.ts routes, the app's pages), and names kept back. */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  // the server's routes
  "api", "assets", "collab", "core", "fonts", "fplib", "symlib", "source", "health", "view",
  // pages, now or planned
  "about", "account", "admin", "dashboard", "docs", "explore", "gerbers", "go", "help", "join", "login", "logout", "new",
  "notifications", "oauth", "org", "orgs", "organizations", "pricing", "search", "settings", "signin", "signout",
  "signup", "status", "support", "terms", "privacy", "security", "user", "users",
  // names that would mislead
  "sharedcopper", "kicad", "root", "www", "mail", "git", "static", "public", "null", "undefined",
]);

export class SlugError extends Error {}

/** Why @a slug can't name an org or repo, or null when it can. */
export function slugProblem(slug: string): string | null {
  if (!SLUG.test(slug))
    return "use 1–39 lowercase letters, digits, and single hyphens, starting and ending with a letter or digit";
  if (RESERVED_SLUGS.has(slug)) return `"${slug}" is reserved`;
  return null;
}

/** @a slug if it can name an org or repo; throws SlugError otherwise. */
export function checkSlug(slug: string): string {
  const p = slugProblem(slug);
  if (p) throw new SlugError(p);
  return slug;
}

/** The slug closest to @a text (a GitHub login, an email's local part, a name), or "" when nothing is left. */
export function toSlug(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 39)
    .replace(/-+$/, "");
}
