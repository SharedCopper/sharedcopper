// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the server's account and repo-list endpoints answer (server/src/accounts-http.ts, repo-http.ts), shared
// by the server and the pages (app/src/pages/): plans/accounts-phase2.md step 6.
// (No imports: the server reads this file too, with its own module rules.)

export type OrgRole = "owner" | "editor" | "viewer";
export type RepoVisibility = "public" | "private";

/** GET /api/sign-in-methods: what the sign-in page offers. */
export interface SignInMethods {
  /** Passkeys (needs PUBLIC_URL, as every method does). */
  passkey: boolean;
  github: boolean;
  google: boolean;
  /** The server's OIDC providers (OIDC_PROVIDERS): sign in with POST /api/auth/sign-in/social {provider: id}. */
  oidc: { id: string; name: string }[];
  /** SIGNUP: invite (a new account needs an invite link) or open. */
  signup: "invite" | "open";
  /** This browser holds an invite (it opened /join/<code>) that can still be used. */
  invited: boolean;
  /** No account exists yet: the first one needs no invite but the server's setup code, and is its admin. */
  firstAccount: boolean;
  /** This browser holds the server's setup code (it opened /setup/<code> from the server's log): it may make the
   *  first account. */
  setup: boolean;
}

/** An org as the signed-in user sees it in their list. */
export interface OrgSummary {
  id: string;
  slug: string;
  name: string;
  /** The user's own org (its slug is their handle). */
  personal: boolean;
  role: OrgRole;
  allowPublicRepos: boolean;
  defaultVisibility: RepoVisibility;
}

/** An invitation to join an org, open for the signed-in user (accept: POST /api/auth/organization/accept-invitation). */
export interface InvitationForMe {
  id: string;
  org: { slug: string; name: string };
  role: OrgRole;
  inviter: string;
  /** ms since the epoch (UTC) */
  expiresAt: number;
}

/** GET /api/me: who is signed in (user null: nobody), their orgs and invitations. */
export interface Me {
  user: { id: string; name: string; handle: string | null; admin: boolean } | null;
  orgs: OrgSummary[];
  invitations: InvitationForMe[];
  /** The server allows public repos (PUBLIC_REPOS=allow). */
  publicRepos: boolean;
}

/** A repo in a list (the home page, an org's page). */
export interface RepoSummary {
  id: string;
  org: string;
  slug: string;
  name: string;
  description: string | null;
  visibility: RepoVisibility;
  /** Readable signed out (the server, its org and the repo allow it). */
  public: boolean;
  /** Its page, /<org>/<repo> */
  url: string;
  /** ms since the epoch (UTC) */
  createdAt: number;
}

/** GET /api/repos: the signed-in user's orgs' repos, or signed out the public ones (none when the server has none). */
export interface RepoList {
  scope: "mine" | "public";
  repos: RepoSummary[];
}

export interface OrgMember {
  memberId: string;
  userId: string;
  name: string;
  handle: string | null;
  role: OrgRole;
  /** ms since the epoch (UTC) */
  since: number;
}

export interface OrgInvitation {
  id: string;
  name: string | null;
  handle: string | null;
  role: OrgRole;
  /** ms since the epoch (UTC) */
  expiresAt: number;
}

/** GET /api/orgs/<slug>: the org, the repos the viewer can read, and for members its members (owners: its invitations). */
export interface OrgPage {
  org: { id: string; slug: string; name: string; personal: boolean; allowPublicRepos: boolean; defaultVisibility: RepoVisibility };
  /** The viewer's role there, or null. */
  role: OrgRole | null;
  repos: RepoSummary[];
  members: OrgMember[] | null;
  invitations: OrgInvitation[] | null;
  /** The server allows public repos (PUBLIC_REPOS=allow). */
  publicRepos: boolean;
}

/** DELETE /api/repos/<org>/<repo>: what went to the trash (the folders in <data>/trash; none for an empty repo). */
export interface RepoDeleted {
  /** (collab/protocol.ts DeletedDoc) */
  deleted: { kind: "board" | "project"; id: string; name: string; title: string | null }[];
  trash: string[];
}
