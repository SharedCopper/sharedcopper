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

/** GET /api/projects/<id>/files: every file of the project's repository as it is now, by path. */
export interface ProjectFiles {
  files: {
    path: string;
    /** KiCad's files (server/src/projects.ts FileKind), or any other in the repository. */
    kind: "project" | "schematic" | "board" | "library" | "settings" | "model" | "simulation" | "other";
    /** null: not known without saving it (the board), or it has none of its own (a link). */
    bytes: number | null;
    special?: "link" | "submodule";
  }[];
}

/** GET /api/projects/<id>/plugins: the plugins that the project offers (server/src/project-plugins.ts). */
export interface ProjectPlugins {
  plugins: {
    /** Its folder's path: "plugins/<name>/". */
    folder: string;
    /** Its plugin.json. */
    manifest: string;
    /** Its files, by their paths in the folder. */
    files: string[];
    /** What is in them, in one text (app/src/plugins/package.ts versionOf()). */
    version: string;
  }[];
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

/** A folder the signed-in user is a member of themselves (plans/orgs-and-folders.md). */
export interface FolderSummary {
  id: string;
  org: string;
  orgName: string;
  /** Its path in the org ("customer/rev-b"). */
  path: string;
  name: string;
  role: OrgRole;
  /** Its page, /<org>/<path> */
  url: string;
}

/** GET /api/me: who is signed in (user null: nobody), their orgs, the folders they're a member of, and invitations. */
export interface Me {
  user: { id: string; name: string; handle: string | null; admin: boolean } | null;
  orgs: OrgSummary[];
  folders: FolderSummary[];
  invitations: InvitationForMe[];
  /** The server allows public repos (PUBLIC_REPOS=allow). */
  publicRepos: boolean;
  /** The path of the repo that someone without a project of their own can look around in (SAMPLE_PROJECT), or null. */
  sample: string | null;
  /** The server has terms that every user accepts (/terms, /privacy; server/src/terms.ts). */
  terms: boolean;
  /** Whether the signed-in user accepted the server's current terms: null signed out, or on a server without terms. */
  termsAccepted: boolean | null;
}

/** One of a server's legal documents (server/src/terms.ts): its title, effective date (YYYY-MM-DD), and HTML. */
export interface LegalDoc {
  title: string;
  effective: string;
  html: string;
}

/** GET /api/legal: the server's Terms of Service and Privacy Policy (404 on a server without them). */
export interface Legal {
  terms: LegalDoc;
  privacy: LegalDoc;
  /** Whether the signed-in user accepted this pair; null signed out. */
  accepted: boolean | null;
  /** Whether they have a passkey to sign their acceptance with (POST /api/legal/challenge); null signed out. */
  passkey: boolean | null;
}

/** A repo in a list (the home page, an org's page). */
export interface RepoSummary {
  id: string;
  org: string;
  /** Its folder's path in the org ("": the top level). */
  folder: string;
  slug: string;
  /** "<org>[/<folder>]/<slug>" */
  path: string;
  name: string;
  description: string | null;
  visibility: RepoVisibility;
  /** Readable signed out (the server, its org and the repo allow it). */
  public: boolean;
  /** Its page, /<org>[/<folder>]/<repo> */
  url: string;
  /** ms since the epoch (UTC) */
  createdAt: number;
  /** Its thumbnail (GET /api/projects/<id>/thumbnail[?kind=]: its project's), null: none (no project). */
  thumbnail: string | null;
}

/** GET /api/repos: every repo for a server admin ("all"), the signed-in user's orgs' repos ("mine"), or signed out the
 *  public ones (none when the server has none). */
export interface RepoList {
  scope: "all" | "mine" | "public";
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

/** A folder in a list (an org's or a folder's page). */
export interface FolderEntry {
  id: string;
  slug: string;
  name: string;
  /** Its path in the org ("customer/rev-b"). */
  path: string;
  /** Its page, /<org>/<path> */
  url: string;
}

/** GET /api/orgs/<slug>: the org, the folders and repos at its top level the viewer can see, and for members its
 *  members (owners: its invitations). */
export interface OrgPage {
  /** `slug` is the main one, whichever name was asked for; `aliases`, its other names (their URLs go to it);
   *  `aliasRequests`, the names its owners asked for that wait for a server admin (owners and admins; else null); `aiTraining`, whether its private repos may train the
   *  operator's AI features (null on a server without terms: server/src/terms.ts); `aiAssistant`, whether the AI
   *  assistant may be used on its designs (null on a server without one: server/src/ai/). */
  org: { id: string; slug: string; aliases: string[]; aliasRequests: string[] | null; name: string; personal: boolean; allowPublicRepos: boolean; defaultVisibility: RepoVisibility; agentReview: "review" | "live"; aiTraining: boolean | null; aiAssistant: boolean | null };
  /** The viewer's role there, or null. */
  role: OrgRole | null;
  folders: FolderEntry[];
  repos: RepoSummary[];
  members: OrgMember[] | null;
  invitations: OrgInvitation[] | null;
  /** The server allows public repos (PUBLIC_REPOS=allow). */
  publicRepos: boolean;
}

/** GET /api/admin/alias-requests: a name an org's owner asked for, waiting for a server admin. `taken`: another org
 *  has it by now, so approving it fails. */
export interface AliasRequest {
  org: { slug: string; name: string };
  slug: string;
  requestedBy: { name: string; handle: string | null } | null;
  createdAt: number;
  taken: boolean;
}

/** A folder's own member (their role reaches everything in it). */
export interface FolderMember {
  userId: string;
  name: string;
  handle: string | null;
  role: OrgRole;
  /** ms since the epoch (UTC) */
  since: number;
}

/** GET /api/folders/<org>/<path>: a folder, the folders above it, the folders and repos in it the viewer can see, and
 *  (for who has a role there) its own members. */
/** A folder's, repo's or API token's settings (server/src/db/schema.ts FolderSettings). */
export interface Settings {
  /** Agents' edits here wait for an editor to accept them (plans/mcp-agents.md step 5a). */
  agentReview?: "review";
  /** A repo's: "off" when the server doesn't run DRC and ERC by itself while people work (server/src/checks.ts). */
  checks?: "off";
}

/** A level above that makes agents' edits wait for review (the strictest wins): its folder's path, or its org's slug. */
export interface AgentReviewRule {
  level: "token" | "app" | "repo" | "folder" | "org";
  name: string;
}

/** An app the user lets act for them over OAuth (an MCP client: GET /api/me/apps; server accounts-db.ts). */
export interface ConnectedApp {
  /** Its OAuth client id: for most, the URL of its Client ID Metadata Document. */
  clientId: string;
  name: string;
  uri: string | null;
  icon: string | null;
  /** When they first allowed it (ms). */
  since: number;
  settings: Settings;
}

export interface FolderPage {
  org: { id: string; slug: string; name: string; personal: boolean };
  folder: FolderEntry & { settings: Settings };
  /** The folders above it and its org that make agents' edits wait for review, nearest first. */
  agentReviewInherited: AgentReviewRule[];
  /** The folders above it, the top one first. */
  crumbs: FolderEntry[];
  /** The viewer's role here (their org role, or their role in it or a folder above it: the highest), or null. */
  role: OrgRole | null;
  folders: FolderEntry[];
  repos: RepoSummary[];
  members: FolderMember[] | null;
  /** The server allows public repos (PUBLIC_REPOS=allow). */
  publicRepos: boolean;
}

/** DELETE /api/repos/<repo path>: what went to the trash (the folders in <data>/trash; none for an empty repo). */
export interface RepoDeleted {
  /** (collab/protocol.ts DeletedDoc) */
  deleted: { kind: "board" | "project" | "library"; id: string; name: string; title: string | null }[];
  trash: string[];
}

/** An org's quota limits (server/src/quotas.ts): null is no limit. */
export interface QuotaLimits {
  /** Repos that aren't public, outside the trash. */
  privateRepos: number | null;
  /** Bytes of its repos' files, history and git, outside the trash. */
  storageBytes: number | null;
  /** Minutes its jobs (DRC, ERC, exports, renders, fills, autoroutes) ran on the server this calendar month (UTC). */
  jobMinutes: number | null;
  /** Its documents open in a page at once. */
  openDocs: number | null;
  /** Credits its AI use (the assistant) may take this calendar month (UTC). A user's AI use is charged to
   *  their personal org (plans/ai-allowance.md). */
  aiCredits: number | null;
}

export type QuotaKind = keyof QuotaLimits;

/** What a server job's time counts as ("export": schematic and board files, "3d": renders and 3D models). */
export type JobKind = "autoroute" | "drc" | "erc" | "fill" | "export" | "3d" | "mcad";

/** GET /api/orgs/<slug>/usage (its members): what the org uses of each quota. */
export interface OrgUsage {
  limits: QuotaLimits;
  privateRepos: number;
  storageBytes: number;
  jobMinutes: number;
  /** The same minutes by what they went to (without those from before the server kept this). */
  jobKinds: Partial<Record<JobKind, number>>;
  /** The month the job minutes count (UTC): ms since the epoch of its start and of the next month's. */
  month: { start: number; resets: number };
  openDocs: number;
  /** The credits its AI use took this month (the job minutes' month), fractional. */
  aiCredits: number;
  /** Whether AI use is charged here: the server has AI on and this is a personal org (a user's AI use is charged to
   *  theirs, not to the org whose design it's about). */
  ai: boolean;
  /** For server admins: the limits without the org's own (the server's; none for an admin's personal org). */
  base?: QuotaLimits;
  /** For server admins: the org's own limits over the server's (PUT /api/orgs/<slug>/quota), or null. */
  override?: Partial<QuotaLimits> | null;
}

/** One of a repo's own members: they reach this repo alone (server/src/repo-share.ts). */
export interface RepoMember {
  userId: string;
  name: string;
  handle: string | null;
  role: "editor" | "viewer";
  since: number;
}

/** A link that makes people a repo's members, without its code. */
export interface RepoLink {
  id: string;
  role: "editor" | "viewer";
  createdAt: number;
  expiresAt: number | null;
  /** How many people may join with it (null: any number), and how many have. */
  maxUses: number | null;
  uses: number;
  /** It still lets someone in. */
  open: boolean;
}

/** Who a repo is shared with (GET /api/repos/<repo path>/-/members). */
export interface RepoShare {
  members: RepoMember[];
  links: RepoLink[];
}

/** What a share link opens (GET /api/join/<code>). */
export interface JoinInfo {
  name: string;
  /** Its organization's name. */
  org: string;
  /** Who made the link. */
  by: string | null;
  role: "editor" | "viewer";
  /** The repo's page, for someone who has that access already. */
  url: string | null;
  signedIn: boolean;
}
