// SPDX-License-Identifier: AGPL-3.0-or-later
//
// SharedCopper document server: one session per open document (session.ts) in the document host
// (doc-host.ts), the wasm core in-process, clients over a WebSocket at /collab, heavy jobs (DRC,
// export for older KiCad) on a
// job worker (jobs.ts). It also serves the web app, the core and the fonts with the cross-origin
// isolation headers the core's threads need, so one origin (one container) is the whole service.
//
// Configuration: environment variables (the container), or the same settings as flags (dev/tests):
//
//   PORT / --port               8080           listen port
//   HOST / --host               127.0.0.1      listen address (the image sets 0.0.0.0)
//   DATA_DIR / --data           (none)         boards and projects: the metadata database
//                                              (sharedcopper.db, db.ts), blobs, journals, snapshots
//                                              (data.ts); without it only --doc documents exist, in memory
//   ALLOWED_HOSTS / --allowed-hosts  (any)     comma list of Host names to answer (DNS rebinding /
//                                              cross-site WebSocket guard); loopback always allowed
//   CORE_DIR / --core                          kicad-web-core.mjs/.wasm (+ precompressed .br/.gz)
//   FONTS_DIR / --fonts                        the pinned font set, served at /fonts/ with its index
//                                              (index.tsv, from the core's fontIndex())
//   APP_DIR / --app                            the built web app (app/dist)
//   FPLIB_DIR / --fplib                        KiCad's footprint libraries, bundled (scripts/fplib/),
//                                              served at /fplib/ (index.json, libs/<Library>.json,
//                                              fp-info.json: server/scripts/fp-info.mjs)
//   SYMLIB_DIR / --symlib                      KiCad's symbol libraries, bundled (scripts/symlib/),
//                                              served at /symlib/ (index.json, libs/<Library>.json)
//   TEMPLATES_DIR / --templates                KiCad's project templates, bundled (scripts/templates/): GET /api/templates
//                                              (its index.json), /api/templates/images/<file>, /api/templates/sheets/<file>
//   KICAD_CATALOG / --catalog                  KiCad's catalog of color themes, libraries, and plugins (catalog.ts;
//                                              default: the KiCad team's): the URL of its repository.json, or "off"
//   MODELS_LOCK                 ../../models.lock  KiCad's 3D model library (kicad-packages3D) for the git
//                                              renders' 3D views (models.ts), with kicad-web-models in
//                                              CORE_DIR and a data dir: files fetched as boards name them
//                                              and kept under DATA_DIR/models3d
//   SNAPSHOT_EVERY (50), SNAPSHOT_INTERVAL_S (60), MAX_UPLOAD_MB (100), CORE_THREADS (8)
//   CHECKPOINT_EVERY (200)                     a permanent save at most every N op groups per
//                                              document: rebuilding an old version (history) starts there
//   CHECKPOINT_REPLAY_MS (1000)                ...and once the groups since the last one take this
//                                              long to replay (measured per group; 0: by count only)
//   DOC_IDLE_S (600)                           close a document (snapshot first) after this long
//                                              with no clients, requests or jobs; it reopens on its
//                                              next use (doc-host.ts; 0: never)
//   BETTER_AUTH_SECRET                         signs sessions and tokens (accounts, auth.ts); unset: a random one
//                                              generated once into DATA_DIR/auth-secret and kept
//   GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET     sign in with GitHub (an OAuth app; needs PUBLIC_URL); both or neither
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET     sign in with Google (an OAuth client; needs PUBLIC_URL); both or neither
//   OIDC_PROVIDERS                             sign in with OIDC providers: <id>[,<id>...], each with OIDC_<ID>_NAME,
//                                              _DISCOVERY_URL, _CLIENT_ID, _CLIENT_SECRET (all required; needs PUBLIC_URL)
//   SIGNUP (invite)                            invite: a new account needs an invite (/join/<code>); open: anyone may
//                                              sign up. Either way the first account is the admin and needs the
//                                              one-time setup code the log prints while there are no users (/setup/<code>)
//   PUBLIC_REPOS / --public-repos              required with a data dir: allow (a repo may be public: readable signed
//                                              out, cached at the edge, when its org allows it too) or deny (access.ts)
//   QUOTAS / --quotas                          required with a data dir: off (no limits) or each org's limits, e.g.
//                                              private-repos=3,storage=500MB,job-minutes=120,open-docs=10 (a quota left
//                                              out has no limit; quotas.ts, docs/deploy.md); ai-credits=500 is each
//                                              user's AI allowance a month
//   ANTHROPIC_API_KEY                          the key the AI assistant's calls are paid with. Unset: no assistant
//   AI / --ai                                  required with ANTHROPIC_API_KEY: the assistant's provider, model,
//                                              monthly pool, and what a credit covers, e.g.
//                                              provider=anthropic,model=claude-opus-5-5,pool=$50,credit=$0.02
//                                              (ai/config.ts, plans/ai-allowance.md)
//   AI_PROMPTS_DIR                             the operator's own instructions for the assistant (ai/prompts.ts)
//   TERMS_DIR                                  the operator's Terms of Service and Privacy Policy (terms.md and
//                                              privacy.md there; terms.ts): every user accepts them before anything
//                                              else. Unset: no terms. Needs a data dir
//   BOARD_HOUSES                               "off": no ordering of boards (ordering.ts). Unset: PCBWay, AISLER, JLCPCB
//   CACHE_PURGE                                required with PUBLIC_REPOS=allow: cloudflare (CLOUDFLARE_ZONE_ID and
//                                              CLOUDFLARE_API_TOKEN, scoped Zone > Cache Purge) or none (no edge cache):
//                                              public repos' data is purged by tag when who may read it changes
//   GIT_MIRROR_EVERY_H (24)                  sync each project's mirror (B3c, git-mirror.ts) this often
//   THUMBNAIL_QUIET_S (60)                     draw a changed project's thumbnails (thumbnails.ts) once it has been
//                                              this quiet (at most 10 minutes after its first change)
//   GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY_FILE SharedCopper's GitHub App (mirrors on GitHub); both or neither
//   GITHUB_WEBHOOK_SECRET_FILE                 the App's webhook secret: POST /api/github/webhook (github-webhook.ts)
//                                              syncs a mirror pushed to on GitHub, and follows a mirror's repository
//                                              when it's renamed, transferred or deleted. Needs the App; unset: none
//   GITHUB_API_URL, GITHUB_URL                 GitHub's API and web origins (https://api.github.com,
//                                              https://github.com; GitHub Enterprise Server's instead)
//   MIRROR_KEY_FILE                            32 bytes, base64: encrypts mirrors' tokens at rest
//   METRICS_PORT                               GET /metrics for Prometheus (metrics.ts: the autoroute runs) on this port,
//                                              without a login: not for the public. Unset: not served
//   SHAREDCOPPER_REVISION                      source commit, reported by /health
//   FEEDBACK_UPSTREAM_URL (https://sharedcopper.com/api/app-feedback)  where copies of feedback go when the sender
//                                              asks to send one to the SharedCopper developers (feedback.ts); off:
//                                              the dialog doesn't offer it. Needs PUBLIC_URL (each copy names its server)
//   SAMPLE_PROJECT                             the path of the (public) repo that a link to a tool opens for someone
//                                              without a project (/go/<place>: app/src/pages/go.ts); default: none
//   SHAREDCOPPER_SOURCE                        the source repository's URL; with the revision,
//                                              /source redirects to that commit's tree (the
//                                              AGPL/GPL source offer every page links to)
//
//   --doc <id>=<board.kicad_pcb> [--journal <dir> [--resume]]   documents from files (M2 tests)
//
// Access (access.ts): with a data dir, every route below that touches a repo's data checks the viewer's level on
// it: their session cookie, or a token (an API key: Authorization: Bearer <key>, or basic auth as git sends it).
// Reading needs read (a repo they can't read is a 404, as one that doesn't exist); edits, imports, uploads and
// version names need write; deleting and mirrors need admin. Lists show what the viewer can read. Without a data
// dir there are no accounts: only the --doc documents, which anyone who reaches the server may edit.
//
// HTTP: GET /health; GET /source (302 to the exact commit served);
// GET/POST /api/me/libraries and /api/orgs/<org>/libraries (?contents: with each file's text; the user's own library
// tables and libraries, and an organization's: owned-libs.ts); POST .../libraries/parts and /api/projects/<id>/library/parts (Save a Copy: library-parts.ts);
// GET /api/projects/<id>/library/files?path=<library> (its files as text, up to the last edit made in its editor);
// GET/PUT /api/viewstate/<key> (signed in: a page's view state, per user; JSON);
// accounts (auth.ts, accounts-http.ts): /api/auth/* (better-auth), GET /join/<code> (an invite's link), GET /setup/<code>
// (the first account's setup link),
// /api/invites (server admins: GET, POST {uses?, days?, note?}, PATCH /<id> {expiresAt}, DELETE /<id> or ?group=),
// GET /api/sign-in-methods,
// GET /api/me, GET /api/orgs/<org>, POST /api/orgs/<org>/invitations {handle, role} (owners);
// feedback (feedback.ts): GET|POST /api/feedback (signed in: the Send feedback dialog), /api/admin/feedback[/<id>[/...]]
// (server admins: read it, set its status), and its page /admin/feedback;
// POST /api/convert (multipart: files + paths? (JSON list), choice?, title?, org?, folder?): another tool's design
// (Altium, Eagle, PADS, ...) converted with KiCad's importers on the server (convert.ts) and added, as a project when
// it has a schematic, else as a board: 201 {id, url, converted}. Files that hold several designs: 200 {choices}, nothing
// added; the same request with one's id as `choice` converts it. KiCad's refusal: 422 {error, converted, messages};
// POST /api/git-zip {url, branch?, token?} (signed in): the files of a git repository as a zip, for the New repository page
// (git-fetch.ts); X-Git-Branch and X-Git-Commit say which;
// An upload goes into a new repo of the organization its `org` field names (default: the uploader's own), which
// they must be an editor or owner of, and answers with the page's URL
// (repo-urls.ts); the lists and each document's info give theirs (url; a project's board alone: boardUrl).
// GET /api/boards; POST /api/boards (multipart: pcb, pro?, dru? (custom rules, kept with the board), title?, by?, org); GET /api/boards/<id> (info); GET /api/boards/<id>/compat?target=10.0;
// GET /api/boards/<id>/download?format=kicad10|native[&force=1][&seq=N];
// DELETE /api/boards/<id> (409 for a project's board: delete the project);
// POST /api/boards/<id>/schematic (an empty schematic for a board alone: 201, the project it is now; 409 if it has one).
// GET /api/boards/<id>/export/<command>?<options> (M11 g: `kicad-cli pcb export <command>` on the board at the current
// seq: gerbers, drill, pos, ipc2581, odb, ipcd356, gencad, hyperlynx, svg, dxf, pdf, ps, png, stats, stackup, bom;
// kicad-cli's options by their long names, a switch as name=true, a repeated option repeated, define-var=NAME=value;
// one file as itself, several as a zip; kicad-cli's refusal is a 422 with its reason).
// History (B1; a project's schematic: the same under /api/projects/<id>/schematic/history; one of its libraries:
// under /api/projects/<id>/library/history, with ?path=<the library's path in the project>):
// GET /api/boards/<id>/history?before=<seq>&limit=<n> (a page of versions, newest first, and the named
// ones; with ?item=<kiid>, repeated for more, the versions that touched those items and what each did to them);
// GET /api/boards/<id>/history/<seq>/project ({doc, seq, at, name?, schematic, board}: the versions the project's documents
// had when that one was made); GET /api/boards/<id>/history/<seq>/restore (the ops that bring the document back to <seq>,
// which the client applies as its own group); PUT /api/boards/<id>/history/names/<seq> (JSON {name, by}:
// name or rename a version); DELETE /api/boards/<id>/history/names/<seq>; POST
// /api/boards/<id>/history/plan (B1b: JSON PlanRequest, restore an area or items, revert, replay,
// compare: the ops, the diff, conflicts and net changes); GET /api/boards/<id>/history/plans/<id>/board
// (that plan's result board, kept a few minutes); GET /api/boards/<id>/history/<seq>/fabrication[?folder=gerbers]
// (a named version's Gerbers, drill files, placement and BOM in a zip, or one folder of it: fabrication.ts). A version's board is
// GET /api/boards/<id>/download?format=native&seq=<seq> (a schematic's: /api/projects/<id>/schematic?seq=).
// /api/boards/<id>/mcad/... (mcad/api.ts): MCAD peers (an add-in's calls carry its link code), IDX baselines,
// proposals both ways and their answers, the board page's review of a peer's proposals (merged, previewed as a
// History plan, answered as one group).
// Projects (projects.ts): GET /api/projects; POST /api/projects (multipart: zip, or files + paths (JSON
// list of each file's path in a dropped folder); title?, by?, org; or JSON {name, title?, org?, folder?, template?}: a
// new project, empty (new-project.ts) or from one of KiCad's templates (templates.ts)); GET /api/projects/<id> (info);
// GET /api/projects/<id>/files (what the repository has now); GET /api/projects/<id>/files/<path> (a file as uploaded or last imported);
// POST /api/projects/<id>/board (an empty board for a project without one: 201 {board, import}; 409 if it has one);
// GET /api/projects/<id>/chips (the chip modules of its own, project-chips.ts);
// GET /api/projects/<id>/plugins (those that the project offers, project-plugins.ts), .../plugins/<folder>/<path> (a file of one);
// POST /api/projects/<id>/files (B3a: import changed files; multipart: zip, or files (+ paths); base, source,
// author, force, dryRun, remove; see docs/deploy.md); GET /api/projects/<id>/imports (the import log);
// GET /api/projects/<id>/imports/blobs/<sha256> (a file version an import recorded);
// GET /api/projects/<id>/download?format=kicad10|native[&force=1] (zip; the board as the live document; &path=: one sheet, or the project file);
// GET /api/projects/<id>/pin-map.json and pin-map.h (for the firmware: what each chip's pins are for, pin-map.ts; now, or
// &version=<name>: at a named version, "latest": the newest named one);
// DELETE /api/projects/<id> (with its board). A delete moves the files to <data>/trash (trash.ts) and
// answers 200 {deleted: [{kind, id, name, title}], trash: "<folder>"}; open pages are told (`deleted`).
// Repos (repo-http.ts): /<org>/<repo>[/<project path>] and /<org>/<repo>/-/board[/<project path>] (pages),
// /<org>/<repo>/-/tree|blob|raw/<ref>/<path>, GET /api/repos (a server admin's: all; the viewer's; or the public ones),
// GET|PATCH|DELETE /api/repos/<repo path> (<org>/<folders…>/<repo>; PATCH renames or moves too; DELETE: to the trash),
// GET /api/repos/<repo path>/-/access; a renamed or moved repo's old path redirects.
// Git (B3b, git.ts): /<org>/<repo>.git is the repo's project as a git repository over smart HTTP (clone, fetch,
// pull; push of a fast-forward of the live tip, imported as with POST .../files); named versions are tags.
// Mirrors (B3c, git-mirror.ts): GET/PUT/DELETE /api/projects/<id>/mirror (JSON {kind: "github-app", repo}
// or {kind: "token", url, token, username?}, branch?, by?); POST /api/projects/<id>/mirror/sync (sync now,
// answers the outcome). Synced daily and after each named version; see docs/deploy.md "Mirrors".
// Renders (git-readme.ts, made at mirror syncs): GET /api/projects/<id>/renders/<file> (the latest, as on the
// mirror's sharedcopper/renders branch, or kept here when too large for git) and
// GET /api/projects/<id>/releases/<tag>/<file> (a release tag's, kept here only).
// Pages: / (the repo, project and board lists, and the upload), /new (a new repo: an empty project or an upload), a repo's
// pages (above, with /<org>/<repo>/-/settings), /login, /settings, /<org> (the account pages: accounts-http.ts
// gives them /api/sign-in-methods, /api/me and /api/orgs/<org>), /?doc=<id> (a board by id: the --doc documents),
// /view (local viewer).
// Runs on Node 22.18+ (type stripping); see docs/design/collab-protocol.md for why not Bun.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mcpRoute, type McpHost } from "./mcp.ts";
import { existsSync, mkdirSync, readFileSync, writeSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { WebSocketServer, type WebSocket } from "ws";
import type { HistoryPlan, PlanRequest } from "../../app/src/collab/protocol.ts";
import { loadCore } from "./core.ts";
import { openData } from "./data.ts";
import { withDoc } from "./doc-host.ts";
import { JobRunner, type PcbExportOptions, type SchExportKind } from "./jobs.ts";
import { sha256 } from "./blobs.ts";
import { ModelError, ModelGlbs, type ModelFile, type ModelGlb } from "./model-glb.ts";
import { BoardRenderer, modelsBuildId, Packages3D, readModelsLock, SceneCache } from "./models.ts";
import { freeroutingFromEnv } from "./router/freerouting.ts";
import { metricsPortFromEnv, metricsServer } from "./metrics.ts";
import { Routers, type AutorouteOptions, type AutorouteProgress, type Router } from "./router/router.ts";
import { sharedCopperRouterFromEnv } from "./router/sharedcopper.ts";
import { availableParallelism } from "node:os";
import { gunzipSync, gzip } from "node:zlib";
import { checkGit, DbGitCommitStore, FileGitBridge, GIT_BRANCH, OtherFilesError } from "./git.ts";
import { sameState, type GitState } from "./git-plan.ts";
import { ProjectGitSource } from "./git-source.ts";
import { Thumbnails } from "./thumbnails.ts";
import { ContinuousChecks } from "./checks.ts";
import { FabricationFiles } from "./fabrication.ts";
import { Ordering, type HouseId } from "./ordering.ts";
import { header } from "../../chips/pinmap.ts";
import { PinMaps } from "./pin-map.ts";
import type { ProjectFiles } from "../../app/src/account-types.ts";
import type { ColorTheme } from "../../app/src/color-theme.ts";
import { placeOf } from "../../app/src/places/places.ts";
import { THEMES_VIEW_KEY, USER_VIEW_KEYS, viewStateKB } from "../../app/src/viewstate-keys.ts";
import { isPersonalKind, isThumbnailKind, THUMBNAIL_IMAGE_MAX_BYTES } from "../../app/src/thumbnail-kinds.ts";
import { GitHubApp, MirrorConfigError, MirrorSecrets, MirrorService } from "./git-mirror.ts";
import { githubWebhook, readWebhookSecret } from "./github-webhook.ts";
import { FileJournalStore, MemoryCheckpointStore, MemoryJournalStore, MemoryNameStore } from "./journal.ts";
import { CHECKPOINT_REPLAY_MS, DocSession, viaPlugin } from "./session.ts";
import { unzipSync, zipSync } from "fflate";
import { ImportError, type ImportInput, type ImportResult } from "./import.ts";
import { decodeSheets } from "./model.ts";
import { splitRules, withRules } from "./rules.ts";
import { convertedDesign, importFailure, summaryOf } from "../../app/src/convert-formats.ts";
import { ConversionFailed, Converter, importerModule } from "./convert.ts";
import { GitFetcher, GitFetchError } from "./git-fetch.ts";
import { copiedFiles } from "./copy-project.ts";
import { theirChanges } from "./merge.ts";
import { emptyProjectFiles, projectName } from "./new-project.ts";
import { Templates } from "./templates.ts";
import { Catalog, CatalogModels, catalogRoute, KICAD_CATALOG } from "./catalog.ts";
import { libraryDocId, libraryOf, ownedLibraryDocId, parseLibraryDoc, parseOwnedLibraryDoc, type OwnerKind } from "./library-docs.ts";
import { OwnedLibraries } from "./owned-libs.ts";
import { OwnedLibraryDocs, type OwnedLibraryDocsOptions } from "./owned-library-docs.ts";
import { chipFiles } from "./project-chips.ts";
import { PLUGINS_DIR, projectPlugins } from "./project-plugins.ts";
import type { JobsetAt } from "../../app/src/jobsets/jobset.ts";
import { JobsetJobs } from "./jobsets.ts";
import { cleanPath, isModelFile, isProjectPath, kindOf, MAX_MODEL_BYTES, SCH_DOC_PREFIX, selectProject, type ProjectMeta } from "./projects.ts";
import { AccountsDb, agentIdentity, type Repo } from "./accounts-db.ts";
import type { CopiedFrom } from "./db/schema.ts";
import { Access, atLeast, cachePurgerFromEnv, publicReposPolicy, type AccessScope, type CachePurger, type Level, type Viewer } from "./access.ts";
import { Auth, authSecret, oidcProviders, SetupCode, signInMethods, signupPolicy } from "./auth.ts";
import { accountsRoute, cookie } from "./accounts-http.ts";
import { FeedbackDb, feedbackRoute, FeedbackUpstream, peerReport, upstreamUrlFromEnv, type FeedbackHttp } from "./feedback.ts";
import { supportRoute } from "./support.ts";
import { bad, cacheHeaders, isolation, json, readBytes, readJson, sendFile, sendPage, sendPluginBox, types } from "./http.ts";
import { folderAt, repoHeaders, repoRoute, repoUrls, type RepoHttp } from "./repo-http.ts";
import { slugProblem } from "./slugs.ts";
import { describeLimits, FsStorageMeter, Quotas, quotasPolicy } from "./quotas.ts";
import { Assistant, type AiSubject } from "./ai/agent.ts";
import { AnthropicBackend } from "./ai/anthropic.ts";
import { aiConfig } from "./ai/config.ts";
import { aiRoute, askForAgent, type AiHttp } from "./ai/http.ts";
import { AiKeys } from "./ai/keys.ts";
import { AiMeter } from "./ai/meter.ts";
import { formatMicros } from "./ai/pricing.ts";
import { aiFeatures } from "./ai/prompts.ts";
import { assistantHost, assistantTools, REVIEW_TOOLS } from "./ai/tools.ts";
import { loadLegal, Terms } from "./terms.ts";
import type { DocGate } from "./doc-host.ts";
import type { TrashEntry } from "./trash.ts";
import { mcadApi, mcadPeerCall } from "./mcad/api.ts";
import { docHostDocs, McadExchange } from "./mcad/exchange.ts";
import { copyInto, MAX_PART_KB, newLibrary, nicknameOf, readPartCopy, sizeOf } from "./library-parts.ts";
import "./mcad/idx.ts"; // registers the IDX formats (format.ts)

const { values } = parseArgs({
  options: {
    core: { type: "string" },
    fonts: { type: "string" },
    app: { type: "string" },
    fplib: { type: "string" },
    symlib: { type: "string" },
    templates: { type: "string" },
    catalog: { type: "string" },
    port: { type: "string" },
    host: { type: "string" },
    data: { type: "string" },
    "allowed-hosts": { type: "string" },
    "public-repos": { type: "string" },
    quotas: { type: "string" },
    ai: { type: "string" },
    journal: { type: "string" },
    resume: { type: "boolean", default: false },
    doc: { type: "string", multiple: true, default: [] },
  },
});
const env = process.env;
const cfg = {
  port: Number(values.port ?? env.PORT ?? 8080),
  host: values.host ?? env.HOST ?? "127.0.0.1",
  coreDir: values.core ?? env.CORE_DIR,
  fontsDir: values.fonts ?? env.FONTS_DIR,
  appDir: values.app ?? env.APP_DIR,
  fplibDir: values.fplib ?? env.FPLIB_DIR,
  symlibDir: values.symlib ?? env.SYMLIB_DIR,
  templatesDir: values.templates ?? env.TEMPLATES_DIR,
  catalog: values.catalog ?? env.KICAD_CATALOG ?? KICAD_CATALOG,
  dataDir: values.data ?? env.DATA_DIR,
  allowedHosts: (values["allowed-hosts"] ?? env.ALLOWED_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
  snapshotEvery: Number(env.SNAPSHOT_EVERY ?? 50),
  snapshotIntervalMs: Number(env.SNAPSHOT_INTERVAL_S ?? 60) * 1000,
  checkpointEvery: Number(env.CHECKPOINT_EVERY ?? 200),
  checkpointReplayMs: Number(env.CHECKPOINT_REPLAY_MS ?? CHECKPOINT_REPLAY_MS),
  docIdleS: Number(env.DOC_IDLE_S ?? 600),
  maxUploadBytes: Number(env.MAX_UPLOAD_MB ?? 100) * 1024 * 1024,
  threads: Number(env.CORE_THREADS ?? 8),
  mirrorEveryH: Number(env.GIT_MIRROR_EVERY_H ?? 24),
  thumbnailQuietS: Number(env.THUMBNAIL_QUIET_S ?? 60),
  githubAppId: env.GITHUB_APP_ID || null,
  githubAppKeyFile: env.GITHUB_APP_PRIVATE_KEY_FILE || null,
  githubWebhookSecretFile: env.GITHUB_WEBHOOK_SECRET_FILE || null,
  gitPrivateHosts: (env.GIT_PRIVATE_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean),
  githubApiUrl: env.GITHUB_API_URL || "https://api.github.com",
  githubUrl: env.GITHUB_URL || "https://github.com",
  mirrorKeyFile: env.MIRROR_KEY_FILE || null,
  revision: env.SHAREDCOPPER_REVISION || null,
  source: env.SHAREDCOPPER_SOURCE?.replace(/\/+$/, "") || null,
  publicUrl: env.PUBLIC_URL?.replace(/\/+$/, "") || null,
  sample: env.SAMPLE_PROJECT || null,
};

const metricsPort = metricsPortFromEnv(env, cfg.port);
if (!cfg.coreDir) throw new Error("CORE_DIR / --core <dir with kicad-web-core.mjs> is required");
// --doc documents have no repo, so no access control: only on a server without accounts
if (cfg.dataDir && values.doc.length) throw new Error("--doc documents can't be used with a data dir (--data / DATA_DIR): they belong to no repo, so nobody's access would apply to them");
if (!Number.isInteger(cfg.checkpointEvery) || cfg.checkpointEvery < 1)
  throw new Error(`CHECKPOINT_EVERY must be a whole number of op groups, at least 1 (got ${JSON.stringify(env.CHECKPOINT_EVERY)})`);
if (!Number.isFinite(cfg.checkpointReplayMs) || cfg.checkpointReplayMs < 0)
  throw new Error(`CHECKPOINT_REPLAY_MS must be a number of milliseconds, 0 or more (got ${JSON.stringify(env.CHECKPOINT_REPLAY_MS)})`);
if (!Number.isFinite(cfg.mirrorEveryH) || cfg.mirrorEveryH <= 0)
  throw new Error(`GIT_MIRROR_EVERY_H must be a number of hours, more than 0 (got ${JSON.stringify(env.GIT_MIRROR_EVERY_H)})`);
if (!Number.isFinite(cfg.thumbnailQuietS) || cfg.thumbnailQuietS < 0)
  throw new Error(`THUMBNAIL_QUIET_S must be a number of seconds, 0 or more (got ${JSON.stringify(env.THUMBNAIL_QUIET_S)})`);
if (!cfg.githubAppId !== !cfg.githubAppKeyFile)
  throw new Error("GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_FILE go together: set both (a GitHub App for mirrors) or neither");
if (cfg.githubWebhookSecretFile && !cfg.githubAppId) throw new Error("GITHUB_WEBHOOK_SECRET_FILE is the GitHub App's webhook secret: it needs GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY_FILE too");
for (const [k, v] of [["GITHUB_API_URL", cfg.githubApiUrl], ["GITHUB_URL", cfg.githubUrl]] as const)
  if (!/^https?:\/\/[^/]/.test(v)) throw new Error(`${k} must be an http(s) URL (got ${JSON.stringify(v)})`);
if (cfg.publicUrl && !/^https?:\/\/[^/]+$/.test(cfg.publicUrl))
  throw new Error(`PUBLIC_URL must be the server's http(s) origin, without a path (got ${JSON.stringify(env.PUBLIC_URL)})`);
if (cfg.sample && !/^[a-z0-9-]+(\/[^/\s]+)+$/.test(cfg.sample))
  throw new Error(`SAMPLE_PROJECT must be a repo's path, such as examples/blinky (got ${JSON.stringify(env.SAMPLE_PROJECT)})`);
if (!Number.isFinite(cfg.docIdleS) || cfg.docIdleS < 0)
  throw new Error(`DOC_IDLE_S must be a number of seconds, 0 or more (0: never close idle documents; got ${JSON.stringify(env.DOC_IDLE_S)})`);
const coreOptions = {
  coreDir: resolve(cfg.coreDir),
  fontsDir: cfg.fontsDir ? resolve(cfg.fontsDir) : undefined,
  threads: cfg.threads,
  fplibDir: cfg.fplibDir ? resolve(cfg.fplibDir) : undefined,
  symlibDir: cfg.symlibDir ? resolve(cfg.symlibDir) : undefined,
};
const templates = cfg.templatesDir ? new Templates(resolve(cfg.templatesDir)) : null;
if (cfg.catalog !== "off" && !/^https?:\/\/[^/]/.test(cfg.catalog)) throw new Error(`KICAD_CATALOG must be an http(s) URL, or "off" (got ${JSON.stringify(cfg.catalog)})`);
const catalog = cfg.dataDir && cfg.catalog !== "off" ? new Catalog(cfg.catalog, join(resolve(cfg.dataDir), "catalog")) : null;
const appDir = cfg.appDir ? resolve(cfg.appDir) : undefined;
// Pages link to /source; a server serving them without both values cannot say what it runs
const sourceUrl = cfg.source && cfg.revision ? `${cfg.source}/tree/${cfg.revision}` : null;
const sourceMissing = "this server was started without SHAREDCOPPER_SOURCE and SHAREDCOPPER_REVISION: its source commit is unknown";
if (appDir && !sourceUrl) console.warn(`warning: ${sourceMissing}; /source answers 503`);

const started = Date.now();
const t0 = performance.now();
const core = await loadCore(coreOptions);
// The pinned fonts' index (web/font/fontconfig_web.cpp): a page's core knows every face from it and
// fetches a font file only when a text first uses it
const fontIndex = coreOptions.fontsDir ? core.fontIndex() : "";
// Autorouting (plans/autoroute.md): the routers configured, the default first (ours, where its program is); runs share
// AUTOROUTE_SLOTS
const routers = new Routers([sharedCopperRouterFromEnv(env, availableParallelism()), freeroutingFromEnv(env, availableParallelism(), existsSync)]);
const autorouters = routers.infos;
const routeSlots = Number(env.AUTOROUTE_SLOTS ?? 1);
if (!Number.isInteger(routeSlots) || routeSlots < 1)
  throw new Error(`AUTOROUTE_SLOTS must be a whole number, at least 1 (got ${JSON.stringify(env.AUTOROUTE_SLOTS)})`);
console.log(
  autorouters.length
    ? `autorouting: ${autorouters.map((r) => r.name).join(", ")}, ${routeSlots} at a time`
    : "autorouting: off (neither SHAREDCOPPER_ROUTER nor FREEROUTING_JAR is set)",
);
const jobs = new JobRunner(coreOptions, routers, routeSlots);
// Converting other tools' boards (POST /api/convert), where the core's directory has the importer module
const importer = importerModule(coreOptions.coreDir);
const converter = importer ? new Converter({ ...coreOptions, module: importer }) : null;
jobs.warm();
// Repositories elsewhere, for a new project (POST /api/git-zip) and as mirrors. GIT_FETCH_LOOPBACK is the tests'
const gitNear = { loopback: process.env.GIT_FETCH_LOOPBACK === "1", hosts: cfg.gitPrivateHosts };
const gitFetcher = new GitFetcher({ maxBytes: cfg.maxUploadBytes, ...gitNear });

// The documents (each opened on first use, closed when idle: doc-host.ts) and the data dir (data.ts)
const { host, db, blobs, boards: store, projects, openOwnedLibraries } = await openData({
  dataDir: cfg.dataDir ?? null,
  core,
  jobs,
  revision: cfg.revision,
  snapshotEvery: cfg.snapshotEvery,
  snapshotIntervalMs: cfg.snapshotIntervalMs,
  checkpointEvery: cfg.checkpointEvery,
  checkpointReplayMs: cfg.checkpointReplayMs,
  idleMs: cfg.docIdleS * 1000,
});
// Accounts (auth.ts), with a data dir: sign-in, sessions, organizations, git tokens, at /api/auth/*;
// organizations and repos (accounts-db.ts)
let auth: Auth | null = null;
/** The first account's setup code (auth.ts SetupCode), with a data dir. */
let setup: SetupCode | null = null;
let accounts: AccountsDb | null = null;
// Who may do what with a repo (access.ts), and the edge cache's purger
let access: Access | null = null;
let purger: CachePurger | null = null;
// Usage quotas (quotas.ts), with accounts: per org, the server's limits (QUOTAS) and an admin's per org
let quotas: Quotas | null = null;
// Each user's own libraries, and each organization's (owned-libs.ts), with accounts; they open in the editor as documents
let ownedLibraries: Record<OwnerKind, { files: OwnedLibraries; docs: OwnedLibraryDocs }> | null = null;
// The operator's terms (terms.ts; TERMS_DIR), with accounts
let terms: Terms | null = null;
if (env.TERMS_DIR && !db) throw new Error("TERMS_DIR needs a data dir: terms are accepted by accounts");
// The AI assistant (ai/; ANTHROPIC_API_KEY, AI), with accounts: its meter (each user's allowance, the server's pool) and the assistant
let aiMeter: AiMeter | null = null;
let assistant: Assistant | null = null;
let aiKeys: AiKeys | null = null;
const aiPromptsDir = env.AI_PROMPTS_DIR?.trim() || null;
if (aiPromptsDir && !env.ANTHROPIC_API_KEY?.trim()) throw new Error("AI_PROMPTS_DIR is set, but there is no assistant to use it: set ANTHROPIC_API_KEY and AI too");
const features = aiFeatures(aiPromptsDir);
const aiSetting = values.ai ?? env.AI;
if (!db && aiSetting?.trim()) throw new Error("AI needs a data dir: the assistant is for signed-in users");
if (db) {
  const oauth = (prefix: string) => {
    const id = env[`${prefix}_CLIENT_ID`] || null;
    const secret = env[`${prefix}_CLIENT_SECRET`] || null;
    if (!id !== !secret) throw new Error(`${prefix}_CLIENT_ID and ${prefix}_CLIENT_SECRET go together: set both or neither`);
    return id && secret ? { clientId: id, clientSecret: secret } : null;
  };
  const settings = {
    secret: authSecret(resolve(cfg.dataDir!), env.BETTER_AUTH_SECRET),
    publicUrl: cfg.publicUrl,
    github: oauth("GITHUB"),
    google: oauth("GOOGLE"),
    oidc: oidcProviders(env),
    signup: signupPolicy(env.SIGNUP),
  };
  accounts = new AccountsDb(db);
  const publicRepos = publicReposPolicy(values["public-repos"] ?? env.PUBLIC_REPOS);
  access = new Access(accounts, { publicRepos });
  const ai = aiConfig({ ...env, AI: aiSetting });
  const q = (quotas = new Quotas({
    limits: quotasPolicy(values.quotas ?? env.QUOTAS),
    ai: ai !== null,
    accounts,
    db,
    meter: new FsStorageMeter(resolve(cfg.dataDir!)),
    inUse: () => host.inUse(),
    docRepo: docRepoId,
  }));
  console.log(`quotas: ${describeLimits(q.server)} per org (QUOTAS)`);
  if (ai) {
    aiMeter = new AiMeter({ accounts, quotas: q, poolMicros: ai.poolMicros, creditMicros: ai.creditMicros });
    assistant = new Assistant({ backend: new AnthropicBackend({ apiKey: ai.apiKey, model: ai.model }), meter: aiMeter });
    const withKey = (apiKey: string) => new AnthropicBackend({ apiKey, model: ai.model });
    aiKeys = new AiKeys({ accounts, secret: settings.secret, backend: withKey, check: (apiKey) => withKey(apiKey).check() });
    console.log(`ai: the assistant is on (${ai.provider}, ${ai.model}); pool ${formatMicros(ai.poolMicros)} a month, a credit covers ${formatMicros(ai.creditMicros)} (AI); each user's allowance is the ai-credits quota; instructions: ${aiPromptsDir ?? "built in"}`);
  } else console.log("ai: off (no ANTHROPIC_API_KEY)");
  // Each document's jobs count for its repo's org; its edits change the repo's size
  const metered = (doc: string) => jobs.metered(q.docMeter(doc));
  if (store) store.jobsFor = metered;
  if (projects) projects.jobsFor = metered;
  const owned = (kind: OwnerKind, o: Pick<OwnedLibraryDocsOptions, "nameOf" | "onSaved">) => {
    const files = new OwnedLibraries({ kind, accounts: accounts!, blobs: blobs! });
    const docs = new OwnedLibraryDocs({
      ...o,
      libraries: files,
      dataDir: resolve(cfg.dataDir!),
      core,
      db,
      host,
      jobsFor: metered,
      checkpointEvery: cfg.checkpointEvery,
      checkpointReplayMs: cfg.checkpointReplayMs,
      log: (msg) => console.log(msg),
    });
    return { files, docs };
  };
  const { user, org } = (ownedLibraries = {
    user: owned("user", { nameOf: async (id) => (await accounts!.userInfo(id))?.name ?? "someone" }),
    org: owned("org", {
      nameOf: async (id) => (await accounts!.orgById(id))?.name ?? "someone",
      onSaved: (id) => void orgLibrariesChanged(id).catch((e) => console.error(`the libraries of org ${id}:`, e)),
    }),
  });
  openOwnedLibraries({ user: user.docs, org: org.docs });
  /** The files that @a want takes of the libraries of the organization that a document is in. */
  const orgFiles = (want: RegExp) => async (doc: string) => {
    const at = await sharedOrgOf(doc);
    if (!at) return {};
    const files = (await org.files.files(at)).filter((f) => want.test(f.path));
    return Object.fromEntries(await Promise.all(files.map(async (f) => [f.path, await org.files.data(at, f)] as const)));
  };
  if (store) store.orgFootprints = orgFiles(/^fp-lib-table$|\.kicad_mod$/);
  if (projects) projects.orgLibraries = orgFiles(/^(fp|sym)-lib-table$|\.kicad_(mod|sym)$/);
  host.onChange((doc) => {
    const repo = docRepoId(doc);
    if (repo) q.storageChanged(repo);
  });
  const edge = cachePurgerFromEnv(env, publicRepos);
  purger = edge;
  console.log(`access: public repos ${publicRepos ? `allowed (PUBLIC_REPOS); edge cache purge: ${edge.name} (CACHE_PURGE)` : "denied (PUBLIC_REPOS): every repo needs a sign-in"}`);
  // No users yet: the first account (the server's admin) needs the one-time setup code, printed here until it's used
  setup = new SetupCode(resolve(cfg.dataDir!));
  if ((await accounts.userCount()) === 0) {
    const code = setup.ensure();
    console.log(
      `accounts: no users yet; the first account needs the setup code ${code}: ${cfg.publicUrl ?? "http://<this server>"}/setup/${code} ` +
        `(then sign up; it is used once. Or make the admin with admin.ts user add --admin)`,
    );
  } else setup.remove();
  auth = new Auth(accounts, settings, {
    setup,
    orgChanged,
    accessChanged,
  });
  const methods = signInMethods(settings);
  console.log(`accounts: sign-in with ${methods.on.join(", ") || "nothing"}; sign-up ${settings.signup === "open" ? "open to anyone" : "by invite"} (SIGNUP)`);
  for (const m of methods.off) console.warn(`warning: accounts: no sign-in with ${m}`);
  if (env.TERMS_DIR) {
    terms = new Terms({ db, accounts, viewer: viewerOf, publicUrl: cfg.publicUrl }, loadLegal(resolve(env.TERMS_DIR)));
    console.log(`terms: every user accepts "${terms.terms.title}" (${terms.terms.effective}) and "${terms.privacy.title}" (${terms.privacy.effective}) (TERMS_DIR)`);
  } else console.log("terms: none (TERMS_DIR is unset)");
}
// The projects as git repositories (B3b): git's own http-backend, so git must be installed
let gitBridge: FileGitBridge | null = null;
/** Reads a project as it was at any version. */
let pastProjects: ProjectGitSource | null = null;
let pinMaps: PinMaps | null = null;
// The projects' thumbnails in the lists (thumbnails.ts)
let thumbnails: Thumbnails | null = null;
// The browser's 3D view's models (model-glb.ts)
let modelGlbs: ModelGlbs | null = null;
// The jobs of the projects' jobsets (jobsets.ts)
let jobsetJobs: JobsetJobs | null = null;
if (projects && db) {
  console.log(`git remote: ${await checkGit()}; README.md links to ${cfg.publicUrl ? `${cfg.publicUrl}/<org>/<repo>` : "nothing (PUBLIC_URL not set)"}`);
  // The renders' 3D views (models.ts), where the core's directory has the models module
  let renderer: BoardRenderer | null = null;
  if (existsSync(join(coreOptions.coreDir, "kicad-web-models.wasm"))) {
    const lock = readModelsLock(env.MODELS_LOCK ? resolve(env.MODELS_LOCK) : fileURLToPath(new URL("../../models.lock", import.meta.url)));
    const models3d = join(resolve(cfg.dataDir!), "models3d");
    const packages3d = new Packages3D(lock, join(models3d, "packages3D"));
    const library = catalog ? new CatalogModels(packages3d, catalog) : packages3d;
    const build = modelsBuildId(coreOptions.coreDir);
    const scenes = new SceneCache(join(models3d, "scenes", build));
    renderer = new BoardRenderer(jobs, library, scenes);
    modelGlbs = new ModelGlbs({ coreDir: coreOptions.coreDir, dir: join(models3d, "glb", build), library, scenes });
    console.log(`git renders: 3D views with ${library.name}`);
  } else console.log("git renders: no 3D views (no kicad-web-models in CORE_DIR)");
  const meta = db;
  const acc = accounts!;
  const publicUrl = cfg.publicUrl;
  const source = new ProjectGitSource({ projects, host, jobs, core, renderer });
  pastProjects = source;
  pinMaps = new PinMaps(host, source, chipModules);
  gitBridge = new FileGitBridge({
    source,
    commits: new DbGitCommitStore(db),
    maxBytes: cfg.maxUploadBytes,
    // Render files too large for git (B3d-3) go to the blob store
    blobs,
    // README.md links to the renders served from here (/api/projects/<id>/renders/...)
    publicUrl,
    // README.md links to the project's page
    projectUrl: publicUrl
      ? async (id) => {
          const repo = meta.projectRepo(id);
          const page = repo ? (await repoUrls({ accounts: acc, db: meta }, [repo])).get(repo)?.projects.get(id) : undefined;
          return page ? `${publicUrl}${page.url}` : null;
        }
      : null,
    // The repo's branches and tags, for its URLs' refs (repo-http.ts)
    onRefs: async (id, refs) => {
      const repo = meta.projectRepo(id);
      if (repo) await acc.setRefs(repo, refs);
    },
  });
  const git = gitBridge;
  thumbnails = new Thumbnails({
    db,
    blobs,
    projects,
    source,
    jobs,
    renderer,
    // The project's own 3D models outside its KiCad files, as its repository has them
    repoFile: async (id, path) => (isProjectPath(path) ? null : ((await git.file(id, `refs/heads/${GIT_BRANCH}`, path))?.bytes ?? null)),
    quietMs: cfg.thumbnailQuietS * 1000,
  });
  jobsetJobs = new JobsetJobs({
    projects,
    host,
    source,
    renderer,
    others: {
      list: async (id) => (await git.otherFiles(id)).filter((f) => !f.special).map((f) => f.path),
      read: async (id, path) => (await git.file(id, `refs/heads/${GIT_BRANCH}`, path))?.bytes ?? null,
    },
  });
  const thumbs = thumbnails;
  host.onChange((doc) => thumbs.changed(doc));
}
// What nobody waits for has a job worker of its own: DRC and ERC of what people work on (checks.ts), and the fabrication
// files of named versions (fabrication.ts)
const quietJobs = new JobRunner({ ...coreOptions, background: true });
const fabrication = blobs && new FabricationFiles(blobs, quietJobs);
const ordering = orderingOf(env.BOARD_HOUSES);
const checks = new ContinuousChecks({
  peek: (doc) => host.peek(doc),
  jobs: quietJobs,
  enabled: async (doc) => {
    const repo = accounts && docRepoId(doc);
    return !repo || (await accounts!.repoSettings(repo)).checks !== "off";
  },
});
checks.measure(jobs.metrics.registry);
host.onChange((doc) => {
  checks.changed(doc);
  // (A board's DRC compares it with its schematic)
  const board = doc.startsWith(SCH_DOC_PREFIX) && db?.project(doc.slice(SCH_DOC_PREFIX.length))?.board;
  if (board) checks.changed(board);
});
host.onJoin((doc) => checks.changed(doc));
host.onClose((doc) => checks.forget(doc));
// Their mirrors (B3c): the GitHub App and the tokens' key when configured; a mirror that needs one the
// server lacks stops it here
let mirrors: MirrorService | null = null;
let githubApp: GitHubApp | null = null;
if (gitBridge && db && projects) {
  const app = (githubApp =
    cfg.githubAppId && cfg.githubAppKeyFile
      ? new GitHubApp({ appId: cfg.githubAppId, privateKey: readFileSync(cfg.githubAppKeyFile, "utf8"), apiUrl: cfg.githubApiUrl, webUrl: cfg.githubUrl })
      : null);
  const secrets = cfg.mirrorKeyFile ? MirrorSecrets.fromFile(cfg.mirrorKeyFile) : null;
  const known = projects;
  mirrors = new MirrorService({ db, bridge: gitBridge, has: (id) => known.has(id), app, secrets, near: gitNear, everyMs: cfg.mirrorEveryH * 3600_000 });
  console.log(`mirrors: ${db.mirrors().length}, every ${cfg.mirrorEveryH} h; GitHub App ${app ? `${cfg.githubAppId} at ${cfg.githubUrl}` : "not set"}; token key ${secrets ? "set" : "not set"}`);
}
// The App's webhook (github-webhook.ts): a push to a GitHub mirror syncs it at once; a renamed, transferred or deleted
// repository updates its mirrors
const webhookSecret = cfg.githubWebhookSecretFile ? readWebhookSecret(cfg.githubWebhookSecretFile) : null;
if (webhookSecret && !mirrors) throw new Error("GITHUB_WEBHOOK_SECRET_FILE is set, but this server has no mirrors (they need a data dir and its git remote)");
console.log(`GitHub webhook: ${webhookSecret ? "POST /api/github/webhook" : "off (no GITHUB_WEBHOOK_SECRET_FILE)"}`);

// MCAD peers of the boards (plans/mcad-sync.md): their state is in the data dir
// pages of a board hear of its proposals and answers (the MCAD panel); a board nobody has open is not opened for it
const mcad = db && blobs ? new McadExchange(db, blobs, docHostDocs(host), jobs.mcad, (board, n) => host.peek(board)?.mcadNotice(n)) : null;
// An MCAD tool listening live (GET .../mcad/<peer>/events) hears each change of its board
if (mcad) host.onChange((board, seq) => mcad.boardChanged(board, seq));

// Documents named on the command line (the M2 tests): in memory, optionally journaled to --journal
const fileDocs = new Map<string, DocSession>();
for (const spec of values.doc) {
  const eq = spec.indexOf("=");
  const id = eq > 0 ? spec.slice(0, eq) : spec.replace(/^.*\//, "").replace(/\.kicad_pcb$/, "");
  const path = resolve(eq > 0 ? spec.slice(eq + 1) : spec);
  const proPath = path.replace(/\.kicad_pcb$/, ".kicad_pro");
  const pro = existsSync(proPath) ? readFileSync(proPath) : null;
  const name = path.replace(/^.*[\\/]/, "").replace(/\.kicad_pcb$/, "");
  if (values.journal) mkdirSync(values.journal, { recursive: true });
  // A run without --resume starts a new history (a restart marker tells a later --resume so)
  const journal = values.journal
    ? new FileJournalStore(join(values.journal, `${id}.jsonl`), { restart: values.resume ? undefined : { restart: Date.now(), from: path } })
    : new MemoryJournalStore();
  const base = DocSession.baseOf(core, readFileSync(path), pro, name);
  const storage = { journal, checkpoints: new MemoryCheckpointStore(base), names: new MemoryNameStore() };
  const doc = new DocSession({ core, id, name, pro, jobs, storage, checkpointEvery: cfg.checkpointEvery, checkpointReplayMs: cfg.checkpointReplayMs });
  fileDocs.set(id, doc);
  host.pin(id, doc);
}

const deletedBody = (e: TrashEntry) => ({ deleted: e.deleted, trash: e.folder });

// ---- Access (access.ts)

/** Who sent @a req: a token's owner (Authorization: Bearer, or basic auth as git sends it) or the session's user;
 *  null signed out, and on a server without accounts. A token that isn't valid is a 401. */
async function viewerOf(req: IncomingMessage): Promise<Viewer | null> {
  return auth ? auth.requestViewer(req) : null;
}

/** Before repo @a repoId stores @a bytes more (an import): its org's storage quota (quotas.ts) has room, or this
 *  throws a QuotaError (a 403). */
async function checkRepoStorage(repoId: string | undefined, bytes: number) {
  if (!quotas || !accounts || !repoId) return;
  const repo = await accounts.repo(repoId);
  if (repo) await quotas.checkStorage(repo.orgId, bytes);
}

/** The repo document @a docId is in (a board's; a project's schematic, sch:<project>, or library,
 *  lib:<project>/<path>), in the trash or not; null
 *  for none (a --doc document, or no such document). */
function docRepoId(docId: string): string | null {
  if (!db) return null;
  if (docId.startsWith(SCH_DOC_PREFIX)) return db.project(docId.slice(SCH_DOC_PREFIX.length), true)?.repo ?? null;
  const library = parseLibraryDoc(docId);
  if (library) return db.project(library.project, true)?.repo ?? null;
  return db.board(docId, true)?.repo ?? null;
}

/**
 * The viewer of @a req and repo @a repoId, if they may @a need there. Otherwise this throws: a 404 when they
 * can't read it (as for no such @a what: names don't leak), a 401 signed out, a 403 signed in. A server without
 * accounts (no data dir) has only --doc documents, which anyone may edit: viewer and repo are null.
 */
async function allowed(req: IncomingMessage, repoId: string | null, need: Level, what: string): Promise<{ viewer: Viewer | null; repo: Repo | null }> {
  if (!access || !accounts) return { viewer: null, repo: null };
  const viewer = await viewerOf(req);
  const repo = repoId ? await accounts.repo(repoId) : null;
  const level = repo ? await access.level(viewer, repo) : null;
  if (!repo || !level) throw bad(404, `no such ${what}`);
  if (!atLeast(level, need)) {
    if (!viewer) throw bad(401, `sign in to change this ${what}`);
    throw bad(403, need === "admin" ? `only an owner of this ${what}'s organization can do that` : `you can view this ${what} but not change it (an editor or owner of its organization can)`);
  }
  return { viewer, repo };
}

/** The items of @a list (each in a repo) that @a req's viewer can read. */
async function readable<T extends { repo: string }>(req: IncomingMessage, list: T[]): Promise<T[]> {
  if (!access || !accounts) return list;
  const repos = await accounts.repos(list.map((x) => x.repo));
  const levels = await access.levels(await viewerOf(req), repos.values());
  return list.filter((x) => levels.get(x.repo));
}

/**
 * Access may have changed for @a scope (a role, a membership, a session, a repo's visibility or org): the open
 * documents' connections it covers are checked again, and made watch-only or closed (DocHost.recheck). Every
 * change to who may read or edit a repo calls this, from better-auth's hooks (auth.ts) and the repo routes.
 */
/** An org's settings changed (allowPublicRepos among them), or its folders moved (its repos' paths and inherited
 *  roles): who may read its repos signed out, and where, may have too. Purge them from the edge (throws when that
 *  fails) and check their open documents' connections again. */
async function orgChanged(orgId: string): Promise<void> {
  await purger!.purge([`org-${orgId}`]);
  await accessChanged({ orgId });
}

/** The organization that document @a docId's repo is in, if it is a shared one: a personal one has its user's libraries. */
async function sharedOrgOf(docId: string): Promise<string | null> {
  const repoId = docRepoId(docId);
  const repo = repoId && accounts ? await accounts.repo(repoId) : null;
  const org = repo && (await accounts!.orgById(repo.orgId));
  return org && !org.personalOf ? org.id : null;
}

/** Org @a orgId's libraries changed: the pages open on its projects read them again. */
async function orgLibrariesChanged(orgId: string): Promise<void> {
  for (const id of host.openIds()) if ((await sharedOrgOf(id)) === orgId) host.peek(id)?.librariesChanged();
}

async function accessChanged(scope: AccessScope): Promise<void> {
  await host.recheck(async (docId, user) => {
    if ("all" in scope) return true;
    if ("userId" in scope) return user?.userId === scope.userId;
    const library = parseOwnedLibraryDoc(docId);
    if (library) return library.kind === "org" && "orgId" in scope && library.owner === scope.orgId;
    const repoId = docRepoId(docId);
    if ("repoId" in scope) return repoId === scope.repoId;
    // (A repo that's gone: checked too, which closes it)
    const repo = repoId && accounts ? await accounts.repo(repoId) : null;
    return !repo || repo.orgId === scope.orgId;
  });
}

/** What @a req's viewer may do with document @a docId (DocGate.level). */
async function docLevel(viewer: Viewer | null, docId: string): Promise<"read" | "write" | null> {
  // No accounts: the --doc documents (and nothing else exists)
  if (!access || !accounts) return fileDocs.has(docId) ? "write" : null;
  // A user's own library is theirs alone; an organization's, its members'
  const own = parseOwnedLibraryDoc(docId);
  if (own?.kind === "user") return viewer?.userId === own.owner ? "write" : null;
  if (own) {
    const level = await access.librariesLevel(viewer, own.owner);
    return level && (atLeast(level, "write") ? "write" : "read");
  }
  const repoId = docRepoId(docId);
  const repo = repoId ? await accounts.repo(repoId) : null;
  const level = repo ? await access.level(viewer, repo) : null;
  return level ? (atLeast(level, "write") ? "write" : "read") : null;
}

// Feedback (feedback.ts), with accounts: kept here, read by the admins; copies for the developers when asked
let feedbackHttp: FeedbackHttp | null = null;
if (db && blobs && auth) {
  const feedback = new FeedbackDb(db);
  const url = upstreamUrlFromEnv(env.FEEDBACK_UPSTREAM_URL, cfg.publicUrl);
  const upstream = url
    ? new FeedbackUpstream({ url, instance: cfg.publicUrl!, revision: cfg.revision, feedback, blobs, log: (line) => console.log(line) })
    : null;
  console.log(
    upstream
      ? `feedback: copies to the developers, when asked, go to ${url} (FEEDBACK_UPSTREAM_URL)`
      : `feedback: no copies to the developers (${env.FEEDBACK_UPSTREAM_URL?.trim() === "off" ? "FEEDBACK_UPSTREAM_URL=off" : "PUBLIC_URL is not set"})`,
  );
  feedbackHttp = { feedback, blobs, viewer: (req) => auth!.viewer(req), upstream };
}

/** A repo's thumbnail in the lists (thumbnails.ts): its first project's; null: none. */
function thumbnailOf(repo: string) {
  const p = thumbnails && db ? db.repoContent(repo).projects[0] : undefined;
  return p ? `/api/projects/${encodeURIComponent(p.id)}/thumbnail` : null;
}

// Repos' routes and pages (repo-http.ts), with a data dir
const repoHttp: RepoHttp | null =
  accounts && db && access && purger && auth
    ? {
        accounts,
        access,
        purger,
        db,
        git: gitBridge,
        thumbnailOf,
        // (A token or the session: scripts read repos with a token, as they read the rest of the API)
        viewer: viewerOf,
        tokenViewer: (req) => auth!.tokenViewer(req),
        shell: (req, res, cache, page = "index.html") => !!appDir && sendPage(req, res, appDir, page, cache, cfg.publicUrl),
        accessChanged,
        quotas,
        trashRepo: async (repo) => {
          // Each document as DELETE /api/projects|boards/<id> deletes it (open pages are told), then the repo
          const content = db!.repoContent(repo.id);
          const entries = [...content.projects.map((p) => projects!.remove(p.id)), ...content.boards.map((b) => store!.remove(b.id))];
          // (An empty repo holds nothing to keep: it goes for good)
          if (entries.length) await accounts!.trashRepo(repo.id, entries[0].folder);
          else await accounts!.deleteRepo(repo.id);
          console.log(`repo ${repo.id} (${repo.slug}) deleted${entries.length ? `: trash/${entries.map((e) => e.folder).join(", trash/")}` : " (empty)"}`);
          return { deleted: entries.flatMap((e) => e.deleted), trash: entries.map((e) => e.folder) };
        },
      }
    : null;

// Agents over MCP (mcp.ts): an API token or an app's OAuth token, reading what its account can
const mcpHost: McpHost | null =
  auth && store && projects
    ? {
        viewer: (req) => auth!.mcpViewer(req),
        boards: async (req) => boardsWithUrls(await readable(req, store!.list())),
        projects: async (req) => projectsWithUrls(await readable(req, projects!.list())),
        docLevel,
        agentReview: async (viewer, docId) => {
          const repoId = docRepoId(docId);
          return repoId && accounts ? accounts.agentReview(repoId, agentIdentity(viewer)) : [];
        },
        host,
        ask: assistant ? (req, viewer, o) => askForAgent(aiHttp!, req, viewer, o) : null,
        publicUrl: cfg.publicUrl,
        revision: cfg.revision,
      }
    : null;

// The AI assistant's routes (ai/http.ts): with accounts, using agents' tools (mcp.ts) in-process
const aiHttp: AiHttp | null =
  accounts && mcpHost
    ? {
        assistant,
        meter: aiMeter,
        keys: aiKeys,
        features,
        creditTerms: terms?.creditTerms ?? null,
        accounts,
        viewer: viewerOf,
        docLevel,
        orgAllows: orgAllowsAssistant,
        subject: aiSubject,
        tools: (req, viewer) => assistantTools(assistantHost(mcpHost, orgAllowsAssistant), req, viewer, REVIEW_TOOLS),
      }
    : null;

/** Whether the org document @a docId belongs to lets the assistant be used on its designs. */
async function orgAllowsAssistant(docId: string): Promise<boolean> {
  const repoId = docRepoId(docId);
  const repo = repoId && accounts ? await accounts.repo(repoId) : null;
  return !!repo && !!(await accounts!.orgSettings(repo.orgId))?.aiAssistant;
}

/** The design document @a docId is part of, for the assistant: its project (a schematic's, or a board's project) and
 *  its board; null for no such document, or one in the trash. */
function aiSubject(docId: string): AiSubject | null {
  if (!db) return null;
  const named = (x: { id: string; name: string; title?: string }) => ({ id: x.id, name: x.title || x.name });
  if (docId.startsWith(SCH_DOC_PREFIX)) {
    const p = db.project(docId.slice(SCH_DOC_PREFIX.length));
    if (!p) return null;
    const b = p.board ? db.board(p.board) : undefined;
    return { doc: docId, project: named(p), board: b ? named(b) : null };
  }
  const b = db.board(docId);
  if (!b) return null;
  const p = b.project ? db.project(b.project) : undefined;
  return { doc: docId, project: p ? named(p) : null, board: named(b) };
}

/** Projects with their page's URL, their board's alone, and their git remote (repo-urls.ts). */
async function projectsWithUrls<T extends { id: string; repo: string }>(list: T[]) {
  const urls = repoHttp ? await repoUrls(repoHttp, list.map((p) => p.repo)) : new Map<string, never>();
  return list.map((p) => {
    const repo = urls.get(p.repo);
    const page = repo?.projects.get(p.id);
    if (!repo || !page) throw new Error(`project ${p.id} has no page: its repo ${p.repo} is gone`);
    return { ...p, url: page.url, boardUrl: page.boardUrl, gitUrl: repo.gitUrl };
  });
}

/** Boards with their page's URL (a project's board: its page alone). */
async function boardsWithUrls<T extends { id: string; repo: string; project?: string }>(list: T[]) {
  const urls = repoHttp ? await repoUrls(repoHttp, list.map((b) => b.repo)) : new Map<string, never>();
  return list.map((b) => {
    const repo = urls.get(b.repo);
    const url = b.project ? repo?.projects.get(b.project)?.boardUrl : repo?.boards.get(b.id);
    if (!url) throw new Error(`board ${b.id} has no page: its repo ${b.repo} is gone`);
    return { ...b, url };
  });
}

/** The caching headers of @a repo's data (repo-http.ts repoHeaders): class `public` (or `immutable`) when it can be
 *  read signed out, so the response must be the same for every viewer; `private` otherwise. */
/** A 3D model for the browser's 3D view (model-glb.ts), or why there is none. */
async function sendModel(req: IncomingMessage, res: ServerResponse, get: () => Promise<ModelGlb | null>, cache: Record<string, string>, { type = "model/gltf-binary", post = false } = {}) {
  if (req.method !== "GET" && req.method !== "HEAD" && !(post && req.method === "POST")) return json(res, 405, { error: "method not allowed" });
  let glb: ModelGlb | null;
  try {
    glb = await get();
  } catch (e) {
    if (e instanceof ModelError) return json(res, 422, { error: `This model can't be read: ${e.message}` });
    console.warn(`3D model ${req.url}: ${(e as Error).message}`);
    return json(res, 503, { error: "The 3D model library can't be reached right now." }, { "Retry-After": "60", "Cache-Control": "no-store" });
  }
  if (!glb) return json(res, 404, { error: "no such model" });
  const headers = { ...isolation, ...cache, ETag: `"${glb.tag}"`, Vary: "Accept-Encoding", "X-Content-Type-Options": "nosniff" };
  if (req.headers["if-none-match"] === headers.ETag) {
    res.writeHead(304, headers);
    return res.end();
  }
  const gzip = /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
  const body = gzip ? glb.gz : gunzipSync(glb.gz);
  res.writeHead(200, { ...headers, "Content-Type": type, ...(gzip ? { "Content-Encoding": "gzip" } : {}), "Content-Length": String(body.length) });
  res.end(req.method === "HEAD" ? undefined : body);
}

const gzipped = promisify(gzip);

/** A 3D model's own file (model-glb.ts, ?file=1), or why there is none. */
async function sendModelFile(req: IncomingMessage, res: ServerResponse, get: () => Promise<ModelFile | null>, cache: Record<string, string>) {
  if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
  let file: ModelFile | null;
  try {
    file = await get();
  } catch (e) {
    console.warn(`3D model ${req.url}: ${(e as Error).message}`);
    return json(res, 503, { error: "The 3D model library can't be reached right now." }, { "Retry-After": "60", "Cache-Control": "no-store" });
  }
  if (!file) return json(res, 404, { error: "no such model" });
  const headers = {
    ...isolation,
    ...cache,
    ETag: `"${sha256(file.data)}-file"`,
    Vary: "Accept-Encoding",
    "X-Content-Type-Options": "nosniff",
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(posix.basename(file.name))}`,
  };
  if (req.headers["if-none-match"] === headers.ETag) {
    res.writeHead(304, headers);
    return res.end();
  }
  const zip = /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
  const body = zip ? await gzipped(file.data) : file.data;
  res.writeHead(200, { ...headers, ...(zip ? { "Content-Encoding": "gzip" } : {}), "Content-Length": String(body.length) });
  res.end(req.method === "HEAD" ? undefined : body);
}

async function dataHeaders(repo: Repo | null, immutable = false) {
  return repo && access ? repoHeaders(access, repo, immutable) : cacheHeaders("private");
}
console.log(
  `core ${core.version()} ready in ${(performance.now() - t0).toFixed(0)} ms; ` +
    (store ? `data ${resolve(cfg.dataDir!)}` : "no data dir") +
    (fileDocs.size ? `; docs: ${[...fileDocs.keys()].join(", ")}` : ""),
);

// ---- HTTP



/** Loopback names always pass the Host check (health checks, local tests). */
const loopback = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
function hostAllowed(hostHeader: string | undefined) {
  if (!cfg.allowedHosts.length) return true;
  if (!hostHeader) return false;
  const host = hostHeader.toLowerCase().replace(/:\d+$/, "");
  return loopback.has(host) || cfg.allowedHosts.includes(host);
}



/** The cookie of what this browser downloaded to change in KiCad: `<project>:<schematic>.<board>.<imports>.<time>`, the
 *  newest first. Update Files… starts from it: what the files were made from. */
const DOWNLOADS_COOKIE = "sc_downloads";
const DOWNLOADS_KEPT = 12;

function downloaded(req: IncomingMessage): { project: string; state: GitState; at: number }[] {
  return (cookie(req, DOWNLOADS_COOKIE) ?? "").split("~").flatMap((entry) => {
    const m = /^([\w-]+):(\d+)\.(\d*)\.(\d+)\.(\d+)$/.exec(entry);
    return m ? [{ project: m[1], state: { schematic: Number(m[2]), board: m[3] ? Number(m[3]) : null, imports: Number(m[4]) }, at: Number(m[5]) }] : [];
  });
}

/** The header that adds @a project as it is now to those, for a download that asks for it (`save=1`). To be called
 *  before its files are read: an edit in between is then in the files too, not missing from them. */
async function rememberDownload(req: IncomingMessage, query: URLSearchParams, project: string): Promise<Record<string, string>> {
  if (query.get("save") !== "1" || !pastProjects) return {};
  const state = await pastProjects.state(project);
  const list = [{ project, state, at: Date.now() }, ...downloaded(req).filter((d) => d.project !== project || !sameState(d.state, state))].slice(0, DOWNLOADS_KEPT);
  const value = list.map((d) => `${d.project}:${d.state.schematic}.${d.state.board ?? ""}.${d.state.imports}.${d.at}`).join("~");
  const secure = process.env.PUBLIC_URL?.startsWith("https:") ? "; Secure" : "";
  return { "Set-Cookie": `${DOWNLOADS_COOKIE}=${encodeURIComponent(value)}; Path=/api/; Max-Age=34560000; HttpOnly; SameSite=Lax${secure}` };
}

function attachment(res: ServerResponse, name: string, data: Uint8Array, headers: Record<string, string> = {}) {
  const ascii = name.replace(/[^A-Za-z0-9._ -]/g, "_");
  res.writeHead(200, {
    ...isolation,
    "Content-Type": "application/octet-stream",
    "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    "Content-Length": String(data.length),
    ...cacheHeaders("private"),
    ...headers,
  });
  res.end(data);
}

async function readForm(req: IncomingMessage) {
  const length = Number(req.headers["content-length"] ?? 0);
  if (length > cfg.maxUploadBytes) throw bad(413, `upload larger than ${cfg.maxUploadBytes >> 20} MB`);
  const request = new Request("http://upload/", {
    method: "POST",
    headers: { "content-type": String(req.headers["content-type"] ?? "") },
    body: Readable.toWeb(req) as ReadableStream,
    duplex: "half",
  } as RequestInit);
  return request.formData();
}

async function readUpload(req: IncomingMessage) {
  return uploadFrom(await readForm(req));
}

async function uploadFrom(form: FormData) {
  const pcb = form.get("pcb");
  if (!(pcb instanceof File)) throw Object.assign(new Error("missing the pcb file field"), { status: 400 });
  if (pcb.size > cfg.maxUploadBytes) throw Object.assign(new Error("upload too large"), { status: 413 });
  const pro = form.get("pro");
  const dru = form.get("dru");
  const text = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : undefined;
  };
  return {
    pcb: new Uint8Array(await pcb.arrayBuffer()),
    pro: pro instanceof File && pro.size ? new Uint8Array(await pro.arrayBuffer()) : null,
    rules: dru instanceof File && dru.size ? await dru.text() : null,
    fileName: pcb.name || "board.kicad_pcb",
    title: text("title"),
    uploadedBy: text("by"),
    org: text("org"),
    folder: text("folder"),
  };
}

/** An upload's size, as its request says (what it adds to its org's storage, roughly: quotas.ts). */
const uploadBytes = (req: IncomingMessage) => Number(req.headers["content-length"]) || 0;

/**
 * Make a repo named @a name where the upload says (its `org` field: an org's slug, without it the uploader's own; its
 * `folder` field: a folder's path in that org, without it the org's top level) and run @a create in it; an upload
 * KiCad refuses removes the repo again. The uploader must be an editor or owner there (of the org, or of that folder
 * or one above it); an org or folder they can't see is a 404, as one that doesn't exist. The org's quotas must have
 * room for it: a private repo (its default visibility), and @a bytes more storage.
 */
async function inNewRepo<T>(viewer: Viewer | null, where: { org?: string; folder?: string; visibility?: "private"; description?: string | null; copiedFrom?: CopiedFrom }, name: string, bytes: number, create: (repo: string) => Promise<T>): Promise<T> {
  if (!accounts || !access) throw bad(400, "this server has no data dir; uploads are off");
  if (!viewer) throw bad(401, "sign in to upload");
  const { org, folder } = where;
  const o = org ? await accounts.orgBySlug(org) : await accounts.personalOrg(viewer.userId);
  if (!o) throw bad(404, org ? `no organization "${org}"` : "you have no organization of your own: name one in the org field");
  const shown = [o.slug, folder].filter(Boolean).join("/");
  const unseen = () => bad(404, folder ? `no folder "${shown}"` : `no organization "${shown}"`);
  let folderId: string | null;
  try {
    folderId = await folderAt(accounts, o.id, folder ?? "", shown);
  } catch {
    throw unseen();
  }
  if (!(await access.canCreateIn(viewer, o.id, folderId))) {
    const tree = await accounts.folderTree(o.id);
    const sees = (await accounts.roleIn(viewer.userId, o.id, folderId, tree)) !== null || (folderId !== null && (await access.canSeeFolder(viewer, o.id, tree, folderId)));
    if (!sees) throw unseen();
    throw bad(403, `you can't add repos to "${shown}" (its editors and owners can)`);
  }
  const visibility = where.visibility ?? (await accounts.orgSettings(o.id))?.defaultVisibility ?? "private";
  if (quotas) {
    if (visibility === "private") await quotas.checkPrivateRepos(o.id);
    await quotas.checkStorage(o.id, bytes);
  }
  const repo = await accounts.createRepo({ orgId: o.id, folderId, name, description: where.description, visibility, createdBy: viewer.userId, copiedFrom: where.copiedFrom });
  try {
    return await create(repo.id);
  } catch (e) {
    await accounts.deleteRepo(repo.id);
    throw e;
  }
}

/** A board file's stem, for its repo's name. */
const stemOf = (fileName: string) => fileName.replace(/^.*[\\/]/, "").replace(/\.kicad_pcb$/i, "");

/** An upload's failure: its status (400 unless it set one) and message. */
const uploadError = (res: ServerResponse, e: unknown) => json(res, (e as { status?: number }).status ?? 400, { error: String((e as Error).message ?? e) });


/**
 * What a copy of @a doc's project, or the project it is a copy of (@a plan's `repo`), has to bring into it. @a source: the
 * id of the project it's of, or its own as a board alone.
 */
async function planMerge(doc: DocSession, source: string, plan: PlanRequest, viewer: Viewer | null) {
  const found = accounts && typeof plan.repo === "string" ? await accounts.resolve(plan.repo.split("/").filter(Boolean)) : null;
  const from = found?.kind === "repo" && !found.rest.length && (await access!.can(viewer, found.repo, "read")) ? found.repo : null;
  if (!from) throw bad(404, "The repository to merge from wasn't found, or you can't view it.");
  const kind = doc.id.startsWith(SCH_DOC_PREFIX) ? ("schematic" as const) : ("board" as const);
  const { projects: held, boards } = db!.repoContent(from.id);
  const other = held[0]?.id ?? boards[0]?.id;
  const own = projects?.has(source) ? projects.meta(source) : store!.meta(source);
  const mine = (await accounts!.repo(own.repo))?.copiedFrom;
  // Where they parted: a copy's documents begin at 0
  const [here, there] = from.copiedFrom?.id === source ? [from.copiedFrom[kind], 0] : mine && mine.id === other ? [0, mine[kind]] : [];
  if (here === undefined || there === undefined) throw bad(400, `Can't merge: neither "${from.name}" nor this project is a copy of the other.`);
  if (here === null || there === null || (kind === "board" && held.length && !projects!.meta(other).board)) throw bad(409, "The copy was made without a board, so board changes can't be merged.");
  const stem = (id: string) => (projects?.has(id) ? projects.meta(id).name : store!.meta(id).name);
  const theirs = kind === "schematic" ? `${SCH_DOC_PREFIX}${other}` : held.length ? projects!.meta(other).board! : other;
  const [mineAt, theirsAt] = [{ parted: here, project: stem(source) }, { parted: there, project: stem(other) }];
  const merged = await withDoc(host, theirs, async (d) => doc.planHistory(plan, await theirChanges({ doc, ...mineAt }, { doc: d, ...theirsAt }, from.name)));
  if (!merged) throw bad(404, "The repository to merge from was deleted.");
  return { ...merged, from: from.copiedFrom?.id === source ? "copy" : "original" } satisfies HistoryPlan;
}

/** Items whose history can be asked for at once (GET .../history?item=...&item=...). */
const MAX_HISTORY_ITEMS = 50;

/**
 * A document's history (B1): @a rest is the path after `.../history`. @a origin: seq 0 as the list
 * shows it (when and by whom the document was uploaded).
 */
async function historyApi(
  req: IncomingMessage,
  res: ServerResponse,
  doc: DocSession,
  rest: string[],
  query: URLSearchParams,
  origin: { at: number; by: string | null; what: string },
  /** Who asks, and whether they may name versions (write; reading the history needs read only). */
  who: { viewer: Viewer | null; write: boolean },
  /** A version was named (its project's mirror syncs). */
  onNamed?: () => void,
  /** A board's: its named versions have these (GET .../history/<seq>/fabrication). */
  fabrication?: FabricationFiles | null,
  /** The project the document is of. */
  project?: string | null,
) {
  const mayWrite = () => {
    if (!who.write) throw who.viewer ? bad(403, "you can view this document's history but not name its versions") : bad(401, "sign in to name versions");
  };
  const seqArg = (s: string | undefined) => {
    const n = Number(s);
    if (s === undefined || s === "" || !Number.isInteger(n) || n < 0) throw bad(400, `bad seq ${JSON.stringify(s)}`);
    return n;
  };
  if (rest.length === 0) {
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    const before = query.get("before");
    const from = before === null ? undefined : seqArg(before);
    const limit = Number(query.get("limit") ?? 50);
    // (One item's, or a few': what changed them)
    const items = query.getAll("item");
    if (items.length > MAX_HISTORY_ITEMS) throw bad(400, `the history of at most ${MAX_HISTORY_ITEMS} items at once`);
    const { uploaded, ...page } = items.length ? await doc.itemHistory(items, from, limit) : { uploaded: true, ...doc.history(from, limit) };
    // Seq 0 (the upload) closes the list
    if (page.next === null && uploaded && from !== 0) {
      const name = page.names.find((n) => n.seq === 0)?.name;
      page.versions.push({ seq: 0, at: origin.at, author: origin.by, clientId: "", ops: 0, summary: origin.what, ...(name ? { name } : {}) });
    }
    return json(res, 200, page);
  }
  if (rest[0] === "names" && rest.length === 2) {
    const seq = seqArg(rest[1]);
    if (req.method === "PUT") {
      mayWrite();
      const body = await readJson(req);
      if (typeof body.name !== "string") throw bad(400, "send {name, by}");
      // (Signed in: by the account, whatever the body says)
      const named = doc.nameVersion(seq, body.name, who.viewer?.name ?? (typeof body.by === "string" ? body.by : ""));
      onNamed?.();
      fabrication?.named(doc, seq);
      return json(res, 200, { named, names: doc.names() });
    }
    if (req.method === "DELETE") {
      mayWrite();
      if (!doc.unnameVersion(seq)) return json(res, 404, { error: `version ${seq} has no name` });
      await fabrication?.unnamed(doc, seq);
      return json(res, 200, { names: doc.names() });
    }
    return json(res, 405, { error: "method not allowed" });
  }
  if (rest.length === 2 && rest[1] === "fabrication" && fabrication) {
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    const seq = seqArg(rest[0]);
    const name = doc.names().find((n) => n.seq === seq)?.name;
    if (!name) return json(res, 404, { error: `version ${seq} has no name, and only named versions have fabrication files` });
    // (Its Gerbers and drill files alone: what the Gerber viewer opens)
    const folder = query.get("folder");
    const zip = await (folder ? fabrication.folder(doc, seq, folder) : fabrication.of(doc, seq));
    return attachment(res, `${doc.name} ${name.replace(/[\\/:*?"<>|]/g, "-")}${folder ? ` ${folder}` : ""}.zip`, zip, { "Content-Type": "application/zip" });
  }
  // The document as it was at a version, as this server keeps it (a schematic: its sheet files, {path: text})
  if (rest.length === 2 && rest[1] === "document") {
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    const seq = seqArg(rest[0]);
    if (seq > doc.seq) throw bad(400, `no seq ${seq} (the document is at ${doc.seq})`);
    const { data } = doc.save(seq);
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": data.length, ...cacheHeaders("private") });
    return void res.end(data);
  }
  // The whole project when a version was made (what a copy from it has): each document's version, and when that was
  if (rest.length === 2 && rest[1] === "project") {
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    const seq = seqArg(rest[0]);
    const kind = doc.id.startsWith(SCH_DOC_PREFIX) ? ("schematic" as const) : ("board" as const);
    const then = project
      ? await pastProjects?.stateAt(project, kind, seq)
      : seq <= doc.seq && { state: { schematic: null, board: seq }, at: doc.versions(seq - 1, seq)[0]?.at ?? origin.at };
    if (!then) return json(res, 404, { error: `there is no version ${seq}` });
    const name = doc.names().find((n) => n.seq === seq)?.name;
    return json(res, 200, { doc: kind, seq, at: then.at, ...(name ? { name } : {}), schematic: then.state.schematic, board: then.state.board });
  }
  if (rest.length === 2 && rest[1] === "restore") {
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    return json(res, 200, doc.restoreOps(seqArg(rest[0])));
  }
  // B1b: restore an area or items, revert, replay, compare (a selection's KIIDs fit in 1 MB)
  if (rest.length === 1 && rest[0] === "plan") {
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    const plan = (await readJson(req, 1024)) as unknown as PlanRequest;
    if (plan.mode !== "merge") return json(res, 200, doc.planHistory(plan));
    return json(res, 200, await planMerge(doc, project ?? doc.id, plan, who.viewer));
  }
  // Files someone has against the document as it is: multipart, `files` (their names are their paths) or a `zip`
  if (rest.length === 1 && rest[0] === "compare") {
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (accounts && !who.viewer) throw bad(401, "Sign in to compare with a file.");
    const form = await readForm(req);
    const zip = form.get("zip");
    const files = new Map<string, Uint8Array>();
    for (const [raw, data] of await readFormFiles(form, true)) {
      const path = cleanPath(raw);
      if (path) files.set(path, data);
    }
    const name = zip instanceof File ? zip.name : files.size === 1 ? [...files.keys()][0].split("/").pop()! : `${files.size} files`;
    return json(res, 200, doc.compareFile(files, name));
  }
  if (rest.length === 3 && rest[0] === "plans" && rest[2] === "board") {
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    const data = doc.planBoard(rest[1]);
    if (!data) return json(res, 404, { error: "no such plan (plans are kept a few minutes): plan again" });
    res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": data.length, ...cacheHeaders("private") });
    return void res.end(data);
  }
  return json(res, 404, { error: "unknown endpoint" });
}

/**
 * POST /api/autoroute (multipart: pcb, pro?, options? (JSON AutorouteOptions)): route a board file once,
 * outside any document (the headless path: scripts/autoroute/route.ts). Answers NDJSON as it goes: a
 * {"progress": {...}} line per step, then {"done": {added, removed, kept, skipped, unconnected, router,
 * warnings, ms, last}, "pcb": "<base64 of the routed .kicad_pcb>"} or {"error": "..."}. Closing the request
 * cancels the run.
 */
async function autorouteApi(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
  if (!autorouters.length) return json(res, 503, { error: "autorouting is not set up on this server" });
  // (The router's time is the server's: an account's, where there are accounts, counted for its own org: quotas.ts)
  const viewer = auth ? await viewerOf(req) : null;
  if (auth && !viewer) return json(res, 401, { error: "sign in to autoroute" });
  const own = viewer && accounts && quotas ? await accounts.personalOrg(viewer.userId) : null;
  const runs = own && quotas ? jobs.metered(quotas.orgMeter(own.id)) : jobs;
  let upload: Awaited<ReturnType<typeof readUpload>>;
  let options: AutorouteOptions = {};
  let router: Router;
  try {
    const form = await readForm(req);
    upload = await uploadFrom(form);
    const o = form.get("options");
    if (typeof o === "string" && o.trim()) options = JSON.parse(o) as AutorouteOptions;
    if (!options || typeof options !== "object" || Array.isArray(options)) throw bad(400, "options: expected a JSON object");
    router = routers.pick(options);
    // (nothing here would make a schematic follow)
    if (options.swaps?.length) throw bad(400, "swaps: a board file alone has no schematic to follow them; autoroute on the project's page");
  } catch (e) {
    return json(res, (e as { status?: number }).status ?? 400, { error: String((e as Error).message ?? e) });
  }
  const abort = new AbortController();
  res.on("close", () => {
    if (!res.writableFinished) abort.abort();
  });
  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", ...cacheHeaders("private"), "X-Accel-Buffering": "no" });
  const line = (o: unknown) => res.write(`${JSON.stringify(o)}\n`);
  const stem = upload.fileName.replace(/\.kicad_pcb$/i, "") || "board";
  const board = { pcb: upload.pcb, pro: upload.pro, stem, seq: 0 };
  let last: AutorouteProgress = { stage: "queued", message: "Waiting for the router" };
  const progress = (p: AutorouteProgress) => line({ progress: (last = p) });
  // (Proxies drop an answer that says nothing for a minute or two, and a run may wait or be paused for longer)
  const still = setInterval(() => progress(last), 30_000);
  try {
    progress(last);
    const r = await runs.autoroute(router, () => board, options, progress, abort.signal, { save: true });
    const { added, removed, kept, skipped, unconnected } = r.imported;
    line({ done: { added, removed, kept, skipped, unconnected, router: router.name, warnings: r.warnings, ms: r.route.ms, last: r.route.last }, pcb: Buffer.from(r.imported.pcb!).toString("base64") });
  } catch (e) {
    if (!abort.signal.aborted) line({ error: String((e as Error)?.message ?? e) });
  } finally {
    clearInterval(still);
  }
  res.end();
}

/** An upload's project file holding its custom rules (rules.ts), if it came with any. */
function withUploadedRules<T extends { pro: Uint8Array | null; rules: string | null }>(upload: T): T {
  if (upload.rules === null) return upload;
  return { ...upload, pro: withRules(core, upload.pro ?? new TextEncoder().encode("{}"), upload.rules) };
}

/** POST /api/convert: another tool's design, converted with KiCad's importers and added as a project or a board. */
async function convertApi(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
  if (!store) return json(res, 400, { error: "this server has no data dir; uploads are off" });
  if (!converter) return json(res, 503, { error: 'not available on this server; choose "In this browser" instead' });
  const viewer = await viewerOf(req);
  if (!viewer) return json(res, 401, { error: "sign in to upload" });
  const form = await readForm(req);
  const text = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : undefined;
  };
  // (as they came: the converter opens a zip itself, since an EasyEDA Pro project is one)
  const files = [...(await readFormFiles(form, true))].flatMap(([raw, data]) => {
    const path = cleanPath(raw);
    return path ? [{ path, data }] : [];
  });
  if (!files.length) return json(res, 400, { error: "the upload has no files" });
  const what = files.length === 1 ? files[0].path : `${files.length} files`;
  const t0 = performance.now();
  let reply;
  try {
    reply = await converter.convert(files, text("choice"));
  } catch (e) {
    console.warn(`convert ${what} (${uploadBytes(req)} bytes): ${(e as Error).message}`);
    return json(res, e instanceof ConversionFailed ? e.status : 500, { error: (e as Error).message });
  }
  console.log(`converted ${what} (${uploadBytes(req)} bytes) in ${Math.round(performance.now() - t0)} ms: ${reply.ok ? "ok" : reply.choices ? `${reply.choices.length} designs` : "failed"}`);
  // Several designs: the sender picks one, and sends the files again with it
  if (reply.choices) return json(res, 200, { choices: reply.choices });
  const converted = summaryOf(reply);
  if (!reply.ok) return json(res, 422, { error: importFailure(reply), converted, messages: reply.messages });
  const where = { org: text("org"), folder: text("folder") };
  const title = text("title");
  const bytes = async (f: File) => new Uint8Array(await f.arrayBuffer());
  try {
    const out = convertedDesign(reply);
    if (out.kind === "project") {
      const made = new Map<string, Uint8Array>();
      for (const f of out.files) made.set(f.path, await bytes(f.file));
      const size = [...made.values()].reduce((n, f) => n + f.length, 0);
      const meta = await inNewRepo(viewer, where, selectProject(made).name, size, (repo) => projects!.create({ files: made, title, uploadedBy: viewer.name, repo }));
      return json(res, 201, { ...(await projectsWithUrls([meta]))[0], converted });
    }
    const board = withUploadedRules({
      pcb: await bytes(out.pcb),
      pro: out.pro ? await bytes(out.pro) : null,
      rules: out.dru ? await out.dru.text() : null,
      fileName: out.pcb.name,
      title,
      uploadedBy: viewer.name,
    });
    const meta = await inNewRepo(viewer, where, stemOf(out.pcb.name), board.pcb.length, (repo) => store!.create({ ...board, repo }));
    return json(res, 201, { ...(await boardsWithUrls([meta]))[0], converted });
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status) return json(res, status, { error: (e as Error).message, converted });
    return json(res, 422, { error: `KiCad's output could not be loaded (${(e as Error).message ?? e})`, converted });
  }
}

/** POST /api/git-zip: the files of a repository on another git host. */
async function gitZipApi(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
  if (!(await viewerOf(req))) return json(res, 401, { error: "sign in to add a repository" });
  const { url, branch, token } = await readJson(req);
  if (typeof url !== "string" || !url.trim()) return json(res, 400, { error: "Enter the repository's address." });
  try {
    const got = await gitFetcher.zip({ url, branch: typeof branch === "string" ? branch : undefined, token: typeof token === "string" ? token : undefined });
    return attachment(res, `${got.name}.zip`, got.zip, { "Content-Type": "application/zip", "X-Git-Branch": encodeURIComponent(got.branch), "X-Git-Commit": got.commit });
  } catch (e) {
    if (e instanceof GitFetchError) return json(res, e.status, { error: e.message });
    throw e;
  }
}

async function boardsApi(req: IncomingMessage, res: ServerResponse, parts: string[], query: URLSearchParams) {
  if (parts.length === 2) {
    if (req.method === "GET") {
      const boards = store ? await boardsWithUrls(await readable(req, store.list())) : [];
      const docs = [...fileDocs.values()].map((d) => ({ ...d.info(), open: true, url: `/?doc=${encodeURIComponent(d.id)}` }));
      return json(res, 200, [...docs, ...boards]);
    }
    if (req.method === "POST") {
      if (!store) return json(res, 400, { error: "this server has no data dir; uploads are off" });
      const viewer = await viewerOf(req);
      if (!viewer) return json(res, 401, { error: "sign in to upload" });
      const { org, folder, uploadedBy: _by, ...upload } = await readUpload(req);
      try {
        const meta = await inNewRepo(viewer, { org, folder }, stemOf(upload.fileName), uploadBytes(req), (repo) => store!.create(withUploadedRules({ ...upload, uploadedBy: viewer.name, repo })));
        return json(res, 201, (await boardsWithUrls([meta]))[0]);
      } catch (e) {
        return uploadError(res, e);
      }
    }
    return json(res, 405, { error: "method not allowed" });
  }

  const id = parts[2] ?? "";
  if (fileDocs.has(id) && req.method === "DELETE" && parts[3] !== "history")
    return json(res, 400, { error: "a document from the command line (--doc) cannot be deleted" });
  // Its repo's access: deleting needs admin, MCAD's changes write, changing the board write (boardApi), the rest read
  // An MCAD tool's own call (baseline, pull, answer, proposals, reports, reading its messages and events) on an "api" peer: its link code
  // is its credential, checked by the exchange (mcadPeerCall); it has no account, and its Bearer code is not an API key
  if (parts[3] === "mcad" && mcad && mcadPeerCall(mcad, req, id, parts.slice(4)))
    return mcadApi(mcad, json, req, res, id, parts.slice(4), query, null, feedbackHttp && ((peer, rq, rs) => peerReport(feedbackHttp!, peer, rq, rs)));
  const deleting = req.method === "DELETE" && parts[3] !== "history" && parts[3] !== "mcad";
  const mutating = req.method !== "GET" && req.method !== "HEAD";
  const need: Level = deleting ? "admin" : (parts[3] === "mcad" || parts[3] === "schematic") && mutating ? "write" : "read";
  const { viewer, repo } = await allowed(req, fileDocs.has(id) ? null : (store?.has(id) ? store.meta(id).repo : null), need, "board");
  if (parts[3] === "mcad") {
    // Outside withDoc: an exchange holds the board only while it takes a snapshot or applies a group
    if (!mcad) return json(res, 400, { error: "this server has no data dir; MCAD sync is off" });
    return mcadApi(mcad, json, req, res, id, parts.slice(4), query, viewer?.name ?? null);
  }
  if (deleting) {
    if (parts.length !== 3) return json(res, 405, { error: "method not allowed" });
    if (!store?.has(id)) return json(res, 404, { error: "no such board" });
    const project = store.meta(id).project;
    if (project && projects?.has(project)) {
      const p = projects.meta(project);
      return json(res, 409, {
        error: `board ${id} belongs to project "${p.title || p.name}" (${p.id}): delete the project instead`,
        project: { id: p.id, name: p.name, title: p.title ?? null },
      });
    }
    return json(res, 200, deletedBody(store.remove(id)));
  }
  if (parts[3] === "schematic" && parts.length === 4) {
    // An empty schematic for a board alone, which makes it a project
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (!projects || !repo || !store?.has(id)) return json(res, 404, { error: "no such board" });
    await checkRepoStorage(repo.id, 0);
    try {
      const meta = await projects.addSchematic(id, viewer?.name ?? "someone");
      quotas?.storageChanged(repo.id);
      return json(res, 201, (await projectsWithUrls([meta]))[0]);
    } catch (e) {
      if (e instanceof ImportError) return json(res, e.status, e.body);
      throw e;
    }
  }
  const write = !repo || (await access!.can(viewer, repo, "write"));
  const found = await withDoc(host, id, (doc) => boardApi(req, res, id, doc, parts, query, { viewer, write }));
  if (found === null) return json(res, 404, { error: "no such board" });
}

/** /api/boards/<id>/... on the open document (@a who: the viewer, who can read it, and whether they can write). */
async function boardApi(req: IncomingMessage, res: ServerResponse, id: string, doc: DocSession, parts: string[], query: URLSearchParams, who: { viewer: Viewer | null; write: boolean }) {
  const what = parts[3] ?? "";

  if (what === "") {
    const meta = store?.has(id) ? (await boardsWithUrls([store.meta(id)]))[0] : { url: `/?doc=${encodeURIComponent(id)}` };
    // (An open document only knows its changes since it was opened; its journal, the ones before)
    const info = doc.info();
    return json(res, 200, { ...meta, ...info, lastChange: store?.has(id) ? store.lastChange(id) : info.lastChange, projectFile: doc.pro !== null });
  }

  if (what === "compat") return json(res, 200, doc.compatibility(query.get("target") ?? "10.0"));

  // A 3D model embedded in a footprint or the board (?v= names its content, so an answer never goes stale)
  if (what === "models3d" && parts.length === 4) {
    if (!modelGlbs) return json(res, 404, { error: "this server has no 3D models" });
    const name = query.get("name") ?? "";
    const data = isModelFile(name) ? doc.embeddedModel(query.get("footprint") ?? "", name) : null;
    const cache = { "Cache-Control": "private, max-age=31536000, immutable" };
    if (query.get("file")) return sendModelFile(req, res, async () => data && { name, data }, cache);
    return sendModel(req, res, async () => data && modelGlbs!.glb(name, data), cache);
  }

  // Agents' proposals (B5 review; mcp.ts): GET lists them; POST .../<pid>/plan previews one (a History plan),
  // POST .../<pid>/answer {accept, reason?} accepts (one group) or rejects it. POST {via, ops, note?} proposes what a
  // plugin made for this person (app/src/plugins/design.ts)
  if (what === "proposals") {
    if (parts.length === 4 && req.method === "POST") {
      if (!who.write) throw who.viewer ? bad(403, "you can view this board but not change it") : bad(401, "sign in to change this board");
      const { via, ops, note } = (await readJson(req, MAX_PART_KB)) as { via?: unknown; ops?: unknown; note?: unknown };
      if (typeof via !== "string" || !via.trim() || !Array.isArray(ops) || !ops.length) return json(res, 400, { error: "expected {via, ops, note?}" });
      const r = doc.agentEdit([(core, board) => core.collabApply(board, JSON.stringify(ops), true)], viaPlugin(via, who.viewer?.name ?? "Guest"), "propose", {
        userId: who.viewer?.userId ?? "",
        note: typeof note === "string" && note.trim() ? note.trim().slice(0, 2000) : null,
      });
      return r.ok ? json(res, 200, { proposal: r.proposal ?? null, summary: r.summary }) : json(res, 409, { error: r.error });
    }
    if (parts.length === 4) {
      if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
      return json(res, 200, doc.proposals());
    }
    const pid = parts[4] ?? "";
    const action = parts[5] ?? "";
    if (parts.length !== 6 || (action !== "plan" && action !== "answer")) return json(res, 404, { error: "unknown endpoint" });
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (!who.write) throw who.viewer ? bad(403, "you can view this board but not answer its proposals") : bad(401, "sign in to answer proposals");
    if (action === "plan") return json(res, 200, doc.planProposal(pid));
    const body = (await readJson(req, 64)) as { accept?: unknown; reason?: unknown };
    if (typeof body.accept !== "boolean") return json(res, 400, { error: "expected {accept: true|false, reason?}" });
    const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 2000) : undefined;
    return json(res, 200, doc.answerProposal(pid, body.accept, who.viewer?.name ?? "Guest", reason));
  }

  // Ordering the board (ordering.ts): GET lists the board houses; POST {house, variant} has a house's files made; GET
  // .../<oid>/files[/<name>] has them as a zip, or one of them; POST .../<oid>/send uploads them: {url}, the house's page
  if (what === "order") {
    if (!ordering) return json(res, 404, { error: "Ordering boards is turned off on this server." });
    const [oid, action, name] = parts.slice(4);
    if (oid === undefined && req.method === "GET") return json(res, 200, { houses: ordering.houses(), send: who.write });
    if (oid === undefined && req.method === "POST") {
      const { house, variant } = (await readJson(req, 4)) as { house?: unknown; variant?: unknown };
      if (typeof house !== "string" || (variant !== undefined && typeof variant !== "string")) return json(res, 400, { error: "expected {house, variant?}" });
      return json(res, 200, await ordering.prepare(doc, house, variant ?? ""));
    }
    if (action === "files" && req.method === "GET" && parts.length <= 7) {
      if (name === undefined) {
        const all = ordering.download(id, oid);
        return attachment(res, all.name, all.zip, { "Content-Type": "application/zip" });
      }
      return attachment(res, name, ordering.file(id, oid, name), { "Content-Type": EXPORT_TYPES[name.slice(name.lastIndexOf(".") + 1)] ?? "application/octet-stream" });
    }
    if (action === "send" && req.method === "POST" && parts.length === 6) {
      if (!who.write) throw who.viewer ? bad(403, "You can view this board, but only people who can change it can send it to a board house.") : bad(401, "Sign in to send this board to a board house.");
      return json(res, 200, { url: await ordering.send(id, oid) });
    }
    return json(res, 404, { error: "unknown endpoint" });
  }

  if (what === "history") {
    const meta = store?.has(id) ? store.meta(id) : null;
    const project = meta?.project ?? null;
    return historyApi(
      req,
      res,
      doc,
      parts.slice(4),
      query,
      { at: meta?.createdAt ?? started, by: meta?.uploadedBy ?? null, what: "Uploaded board" },
      who,
      project ? () => mirrors?.soon(project) : undefined,
      fabrication,
      project,
    );
  }

  if (what === "export") {
    if (parts.length !== 5) return json(res, 404, { error: "unknown export" });
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    return boardExport(res, doc, parts[4], await withThemeColors(req, "pcb", pcbExportOptions(query)));
  }

  if (what === "project-file") {
    // The board's .kicad_pro (Board Setup's settings; a board alone has no project download)
    return boardProjectFile(res, doc, query);
  }

  if (what === "download" || what === "save") {
    const at = query.get("seq");
    const format = what === "save" ? "native" : (query.get("format") ?? "kicad10");
    const project = store?.has(id) && at === null ? store.meta(id).project : null;
    const remember = project ? await rememberDownload(req, query, project) : {};
    const r = await boardFile(doc, format, query.get("force") === "1", at === null ? undefined : Number(at));
    if (!r.ok) return json(res, r.status, r.body);
    return attachment(res, `${doc.name}.kicad_pcb`, r.data, { ...r.headers, ...remember });
  }
  return json(res, 404, { error: "unknown endpoint" });
}

/** GET /api/boards/<id>/project-file?format=kicad10|kicad9|native|held[&force=1][&seq=N]: `<board>.kicad_pro` ("held": as
 *  the board's document has it, custom rules inside, for the page to read its settings). */
function boardProjectFile(res: ServerResponse, doc: DocSession, query: URLSearchParams) {
  const at = query.get("seq");
  if (at !== null && !(Number.isInteger(Number(at)) && Number(at) >= 0 && Number(at) <= doc.seq))
    return json(res, 400, { error: `no seq ${at} (the board is at ${doc.seq})` });
  const held = at === null ? doc.pro : doc.projectFileAt(Number(at));
  if (!held) return json(res, 404, { error: "this board was uploaded without a project file" });
  if (query.get("format") === "held") return attachment(res, `${doc.name}.kicad_pro`, held, { "Content-Type": "application/json; charset=utf-8", "X-SharedCopper-Seq": String(at ?? doc.seq) });
  // Custom rules come as KiCad keeps them: <board>.kicad_dru next to the .kicad_pro, both in a zip
  const { pro, rules } = splitRules(core, held);
  const headers: Record<string, string> = { "X-SharedCopper-Seq": String(at ?? doc.seq) };
  const send = (data: Uint8Array, extra: Record<string, string> = {}) => {
    if (!rules) return attachment(res, `${doc.name}.kicad_pro`, data, { ...headers, "Content-Type": "application/json; charset=utf-8", ...extra });
    const zip = zipSync({ [`${doc.name}.kicad_pro`]: data, [`${doc.name}.kicad_dru`]: new TextEncoder().encode(rules) });
    return attachment(res, `${doc.name}-project.zip`, zip, { ...headers, "Content-Type": "application/zip", ...extra });
  };
  const format = query.get("format") ?? "kicad10";
  if (format === "native") return send(pro);
  if (format !== "kicad10" && format !== "kicad9") return json(res, 400, { error: `unknown format ${format}` });
  const target = format === "kicad10" ? "10.0" : "9.0";
  const r = JSON.parse(core.projectFileDowngrade(Buffer.from(pro).toString("utf8"), target)) as {
    ok: boolean;
    text: string;
    targetName: string;
    lossy: boolean;
    blocked: boolean;
    error?: string;
  };
  if (!r.ok || (r.lossy && query.get("force") !== "1"))
    return json(res, 409, { error: r.error ?? "export would lose data; force it to export anyway", report: r });
  return send(new TextEncoder().encode(r.text), { "X-SharedCopper-Format": `KiCad ${target}` });
}

/** The `kicad-cli pcb export` commands the core runs (core-harness/src/pcb_exports.h). */
const PCB_EXPORTS = new Set(["gerbers", "drill", "pos", "ipc2581", "odb", "ipcd356", "gencad", "hyperlynx", "svg", "dxf", "pdf", "ps", "png", "stats", "stackup", "bom", "hpgl", "specctra", "footprint-report", "footprint-associations"]);

/** BOARD_HOUSES: "off", or unset. A test sends to stand-ins: "pcbway=http://127.0.0.1:1234,...". */
function orderingOf(setting: string | undefined): Ordering | null {
  if (setting === "off") return null;
  const origins: Partial<Record<HouseId, string>> = {};
  for (const pair of setting?.split(",") ?? []) {
    const [house, origin] = [pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1)];
    if ((house !== "pcbway" && house !== "aisler") || !URL.canParse(origin)) throw new Error(`BOARD_HOUSES: expected off, or <house>=<origin>,...: ${pair}`);
    origins[house] = new URL(origin).origin;
  }
  return new Ordering(origins);
}

/** Its commands for 3D models, which pages run themselves, and jobsets. */
const EXPORTS_3D = new Set(["step", "stpz", "glb", "stl", "ply", "u3d", "3dpdf", "brep", "xao", "vrml", "idf"]);

/** A file's type by its extension (the fabrication formats are text). */
const EXPORT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  svg: "image/svg+xml",
  dxf: "image/vnd.dxf",
  ps: "application/postscript",
  png: "image/png",
  zip: "application/zip",
  tgz: "application/gzip",
  json: "application/json; charset=utf-8",
  gbrjob: "application/json; charset=utf-8",
  xml: "application/xml; charset=utf-8",
  csv: "text/csv; charset=utf-8",
};

/** The options of a board export from its query: name=true is a switch (false leaves it off), a repeated name a
 *  repeated option, define-var=NAME=value each a variable; the rest are values as given. */
function pcbExportOptions(query: URLSearchParams): PcbExportOptions {
  const options: PcbExportOptions = {};
  for (const key of new Set(query.keys())) {
    const values = query.getAll(key);
    if (key === "define-var") {
      const vars: Record<string, string> = {};
      for (const v of values) {
        const at = v.indexOf("=");
        if (at > 0) vars[v.slice(0, at)] = v.slice(at + 1);
      }
      options[key] = vars;
    } else if (values.length > 1) options[key] = values;
    else if (values[0] === "true") options[key] = true;
    else if (values[0] !== "false") options[key] = values[0];
  }
  return options;
}

/** The schematic's exports, by their names in the API. */
const SCH_EXPORTS: Record<string, SchExportKind> = { bom: "bom", "bom-xml": "bomXml", plot: "plot", netlist: "netlist" };

/** The options of a schematic export from its query. */
function schExportOptions(kind: string, query: URLSearchParams) {
  const options: Record<string, string | boolean | number> = {};
  const flag = (v: string) => v === "" || v === "1" || v === "true";
  if (kind === "bom") for (const [k, v] of query) options[k] = BOM_FLAGS.has(k) ? flag(v) : v;
  if (kind === "plot") for (const [k, v] of query) options[k] = PLOT_FLAGS.has(k) ? flag(v) : k === "dpi" ? Number(v) : v;
  if (kind === "netlist") for (const [k, v] of query) options[k] = v;
  return options;
}

/** A plot's @a options with the colors of one of the viewer's own color themes: theme=own:<id>, which their pages keep in
 *  their account (app/src/theme.ts). */
async function withThemeColors<T extends PcbExportOptions>(req: IncomingMessage, kind: "pcb" | "schematic", options: T): Promise<T> {
  if (typeof options.theme !== "string" || !options.theme.startsWith("own:")) return options;
  const id = options.theme.slice("own:".length);
  const viewer = accounts && (await viewerOf(req));
  if (!viewer) throw bad(401, "Sign in to plot with your own color themes.");
  const saved = (await accounts!.viewState(viewer.userId, THEMES_VIEW_KEY)) as { colorThemes?: ColorTheme[] } | null;
  const theme = Array.isArray(saved?.colorThemes) ? saved.colorThemes.find((t) => t?.id === id && t[kind]) : null;
  if (!theme) throw bad(404, "This color theme isn't in your account anymore.");
  return { ...options, theme: "", "theme-colors": JSON.stringify(theme.colors) };
}

/** Says that a zip is of an export's files, and not one that the export wrote (as ODB++'s). */
const SEVERAL = { "X-SharedCopper-Files": "zip" };

/** `kicad-cli pcb export <command>` on the board at the current seq, as a download. */
async function boardExport(res: ServerResponse, doc: DocSession, command: string, options: PcbExportOptions) {
  if (!PCB_EXPORTS.has(command)) return json(res, 404, { error: `unknown export (${[...PCB_EXPORTS].join(", ")})` });
  const r = await doc.pcbExport(command, options);
  const failed = { exitCode: r.exitCode, report: r.report, seq: r.seq };
  if (!r.ok) return json(res, 422, { error: r.error ?? "the export failed", ...failed });
  if (!r.files.length) return json(res, 422, { error: "the export wrote no file", ...failed });
  const seqHeader = { "X-SharedCopper-Seq": String(r.seq) };
  const bytes = (f: { data: string }) => new Uint8Array(Buffer.from(f.data, "base64"));
  if (r.files.length === 1 && !r.files[0].name.includes("/")) {
    const f = r.files[0];
    const type = EXPORT_TYPES[f.name.slice(f.name.lastIndexOf(".") + 1).toLowerCase()] ?? "text/plain; charset=utf-8";
    return attachment(res, f.name, bytes(f), { "Content-Type": type, ...seqHeader });
  }
  // Several files (Gerbers, a plot per layer, drill files and maps, ODB++ as a folder): a zip, as kicad-cli writes a folder
  const zip = zipSync(Object.fromEntries(r.files.map((f) => [f.name, bytes(f)])));
  return attachment(res, `${doc.name}-${command}.zip`, zip, { "Content-Type": "application/zip", ...SEVERAL, ...seqHeader });
}

/**
 * A board document's file at a seq (default: now), in KiCad's format ("native") or exported for an
 * older KiCad ("kicad10", "kicad9": KiCad's Export for Older KiCad Version, refused when it would
 * lose something unless @a force).
 */
type BoardFile =
  | { ok: true; data: Uint8Array; headers: Record<string, string> }
  | { ok: false; status: number; body: { error: string; report?: unknown } };

async function boardFile(doc: DocSession, format: string, force: boolean, seq?: number): Promise<BoardFile> {
  let saved: { seq: number; data: Uint8Array };
  try {
    saved = seq === undefined ? doc.save() : doc.save(seq);
  } catch (e) {
    return { ok: false, status: 400, body: { error: String(e) } };
  }
  const headers: Record<string, string> = { "X-SharedCopper-Seq": String(saved.seq) };
  if (format === "native") return { ok: true, data: saved.data, headers };
  if (format !== "kicad10" && format !== "kicad9") return { ok: false, status: 400, body: { error: `unknown format ${format}` } };
  const target = format === "kicad10" ? "10.0" : "9.0";
  const r = await jobs.exportOlder({ pcb: saved.data, pro: doc.pro, stem: doc.name, target, force });
  if (!r.report.ok || !r.data) return { ok: false, status: 409, body: { error: r.report.error ?? "export refused", report: r.report } };
  return { ok: true, data: r.data, headers: { ...headers, "X-SharedCopper-Format": `KiCad ${target} (${r.report.boardVersion})` } };
}

/** A project upload: a zip, or a dropped folder's files with their paths. */
async function readProjectUpload(req: IncomingMessage) {
  const form = await readForm(req);
  const text = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const files = await readFormFiles(form, false);
  if (!files.size) throw bad(400, "the upload has no files");
  return { files, title: text("title"), uploadedBy: text("by"), org: text("org"), folder: text("folder") };
}

/**
 * The files of a form: a `zip` field, or `files` fields with a `paths` field (JSON list of each
 * one's path, as a dropped folder gives them). @a namesArePaths: without `paths`, each file's own
 * name is its path (curl: `-F "files=@x.kicad_sym;filename=lib/x.kicad_sym"`).
 */
async function readFormFiles(form: FormData, namesArePaths: boolean) {
  const text = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const files = new Map<string, Uint8Array>();
  const zip = form.get("zip");
  if (zip instanceof File) {
    let entries: Record<string, Uint8Array>;
    try {
      entries = unzipSync(new Uint8Array(await zip.arrayBuffer()), {
        // Directories and whatever KiCad would not open stay compressed
        filter: (f) => !f.name.endsWith("/") && f.originalSize <= cfg.maxUploadBytes,
      });
    } catch (e) {
      throw bad(400, `not a readable zip file: ${(e as Error).message ?? e}`);
    }
    let total = 0;
    for (const [name, data] of Object.entries(entries)) {
      total += data.length;
      if (total > cfg.maxUploadBytes) throw bad(413, `the unpacked project is larger than ${cfg.maxUploadBytes >> 20} MB`);
      files.set(name, data);
    }
  } else {
    const list = form.getAll("files").filter((f) => typeof f !== "string") as Blob[];
    let paths: unknown = null;
    try {
      paths = JSON.parse(text("paths") ?? "null");
    } catch {
      // checked below
    }
    if (paths === null && namesArePaths) paths = list.map((f) => (f instanceof File ? f.name : ""));
    if (!Array.isArray(paths) || paths.length !== list.length || paths.some((p) => typeof p !== "string" || !p))
      throw bad(400, "send a zip, or files with a paths field listing each one's path");
    for (let i = 0; i < list.length; i++) {
      const p = paths[i] as string;
      if (files.has(p)) throw bad(400, `${p} is in the request twice`);
      files.set(p, new Uint8Array(await list[i].arrayBuffer()));
    }
  }
  return files;
}

/** A multipart field of @a form that holds JSON (undefined: not sent). */
function formJson(form: FormData, k: string): unknown {
  const v = form.get(k);
  if (typeof v !== "string" || v === "") return undefined;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    throw bad(400, `${k} is not JSON: ${v.slice(0, 80)}`);
  }
}

/** The fields of @a form that go with the files it changes: `remove` (JSON list of paths) and `expect` (JSON {path:
 *  SHA-256 or null}, the files as the sender last saw them). */
function readFileChange(form: FormData) {
  const remove = formJson(form, "remove");
  if (remove !== undefined && (!Array.isArray(remove) || remove.some((r) => typeof r !== "string"))) throw bad(400, "remove is a JSON list of paths");
  const expect = formJson(form, "expect");
  if (expect !== undefined && (typeof expect !== "object" || expect === null || Array.isArray(expect) || Object.values(expect).some((v) => v !== null && typeof v !== "string")))
    throw bad(400, 'expect is {"<path>": "<SHA-256>" or null}');
  return { remove: remove as string[] | undefined, expect: expect as Record<string, string | null> | undefined };
}

/**
 * An import's request (B3a, POST /api/projects/<id>/files): multipart with the files (readFormFiles)
 * and `base` (JSON {"schematic": seq, "board": seq}), `source`, `author` (or `by`), `force`, `dryRun`
 * (also ?dryRun=1), `remove` (JSON list of paths), `expect` (JSON {path: SHA-256 or null}), `exact` (changeFiles()).
 */
async function readImport(req: IncomingMessage, query: URLSearchParams): Promise<ImportInput> {
  const form = await readForm(req);
  const text = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const flag = (k: string) => /^(1|true|yes)$/i.test(text(k) ?? query.get(k) ?? "");
  const base = formJson(form, "base");
  if (base !== undefined && (typeof base !== "object" || base === null || Array.isArray(base)))
    throw bad(400, 'base is {"schematic": <seq>, "board": <seq>, "imports": <n>} (any may be left out)');
  for (const [k, v] of Object.entries(base ?? {}))
    if (!["schematic", "board", "imports"].includes(k) || !Number.isInteger(v)) throw bad(400, `bad base ${k}: ${JSON.stringify(v)}`);
  const { remove, expect } = readFileChange(form);
  const take = formJson(form, "take");
  if (take !== undefined && !(Array.isArray(take) && take.every((k) => typeof k === "string"))) throw bad(400, "take is a list of KIIDs and file paths");
  return {
    files: await readFormFiles(form, true),
    take,
    exact: flag("exact"),
    base: base as ImportInput["base"],
    source: text("source"),
    author: text("author") ?? text("by"),
    force: flag("force"),
    dryRun: flag("dryRun"),
    remove,
    expect,
  };
}

/** kicad-cli's `sch export bom` options that are switches (the rest are text). */
const BOM_FLAGS = new Set(["sort-asc", "exclude-dnp", "keep-tabs", "keep-line-breaks", "include-byte-order-mark"]);

/** kicad-cli's `sch export <plot format>` options that are switches (dpi is a number, the rest are text). */
const PLOT_FLAGS = new Set([
  "black-and-white",
  "exclude-drawing-sheet",
  "draw-hop-over",
  "exclude-pdf-property-popups",
  "exclude-pdf-hierarchical-links",
  "exclude-pdf-metadata",
  "no-background-color",
  "no-antialias",
]);

/** A single plotted file's type. */
const PLOT_TYPES: Record<string, string> = {
  pdf: "application/pdf",
  svg: "image/svg+xml",
  dxf: "image/vnd.dxf",
  ps: "application/postscript",
  png: "image/png",
};

/** @a meta's project as it is now, live edits included, in @a format ("native": this KiCad's; "kicad10", "kicad9"). */
async function projectNow(
  meta: ProjectMeta,
  format: string,
  force: boolean,
): Promise<{ ok: true; files: Map<string, Uint8Array>; sheets: Set<string>; headers: Record<string, string> } | { ok: false; status: number; body: object }> {
  await projects!.settleLibraries(meta.id);
  let board: Uint8Array | null = null;
  // The board's .kicad_pro (Board Setup's settings) as of the same moment as its save
  let boardPro: Uint8Array | null = null;
  const headers: Record<string, string> = {};
  if (meta.board) {
    const r = await withDoc(host, meta.board, (doc) => {
      boardPro = doc.pro;
      return boardFile(doc, format, force);
    });
    if (!r) return { ok: false, status: 500, body: { error: "the project's board is missing" } };
    if (!r.ok) return r;
    board = r.data;
    Object.assign(headers, r.headers);
  }
  const sch = await withDoc(host, `${SCH_DOC_PREFIX}${meta.id}`, (doc) => projects!.schematicFiles(doc, format, force, boardPro));
  if (!sch) return { ok: false, status: 404, body: { error: "no such project" } };
  if (!sch.ok) return sch;
  if (sch.format) headers["X-SharedCopper-Schematic-Format"] = sch.format;
  const rules = boardPro ? splitRules(core, boardPro).rules : null;
  const files = await projects!.filesNow(meta.id, board, sch.files, rules);
  return { ok: true, files, sheets: new Set(Object.keys(sch.files).filter((p) => p.endsWith(".kicad_sch"))), headers };
}

/** The chip modules that a project has of its own, as its repository has them (project-chips.ts). */
async function chipModules(id: string) {
  const git = gitBridge;
  return git ? chipFiles(await git.otherFiles(id), async (path) => (await git.file(id, `refs/heads/${GIT_BRANCH}`, path))?.bytes ?? null) : [];
}

/** The files of @a meta's repository as they are now, the project's and any others (account-types.ts ProjectFiles). */
async function listFiles(meta: ProjectMeta): Promise<ProjectFiles> {
  await projects!.settleLibraries(meta.id);
  const sch = await withDoc(host, `${SCH_DOC_PREFIX}${meta.id}`, (doc) => decodeSheets(doc.save().data));
  if (!sch) throw bad(404, "no such project");
  const files: ProjectFiles["files"] = [];
  // (The sheets as they are now: a file that no sheet shows anymore isn't one. The board's size takes a save to know)
  for (const [path, text] of Object.entries(sch)) files.push({ path, kind: path.endsWith(".kicad_pro") ? "project" : "schematic", bytes: Buffer.byteLength(text) });
  for (const f of db!.projectFiles(meta.id)) if (f.kind !== "schematic" && f.kind !== "project") files.push({ path: f.path, kind: f.kind, bytes: f.kind === "board" ? null : f.bytes });
  for (const f of gitBridge ? await gitBridge.otherFiles(meta.id) : []) files.push({ path: f.path, kind: "other", bytes: f.special ? null : f.bytes, ...(f.special ? { special: f.special } : {}) });
  files.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { files };
}

/**
 * Project Files' changes (POST /api/projects/<id>/files with `exact`): the files go where their paths say, KiCad's
 * through the import, any others into the git repository as a commit. Both are checked before either changes.
 */
async function changeFiles(meta: ProjectMeta, input: ImportInput): Promise<ImportResult> {
  const write = new Map<string, Uint8Array>();
  const kicad = new Map<string, Uint8Array>();
  const ours = new Set(db!.projectFiles(meta.id).map((f) => f.path));
  for (const [raw, data] of input.files) {
    const path = cleanPath(raw);
    if (path) (kindOf(path) || ours.has(path) ? kicad : write).set(path, data);
  }
  const remove = (input.remove ?? []).filter((p) => !ours.has(p));
  const others = write.size + remove.length > 0;
  if (others && !gitBridge) throw new ImportError(400, "This server has no git repositories, so a project can only have KiCad's files.");
  const project = { ...input, files: kicad, remove: (input.remove ?? []).filter((p) => ours.has(p)) };
  const author = input.author ?? null;
  if (others) await gitBridge!.changeOtherFiles(meta.id, { write, remove }, author, true);
  const result: ImportResult =
    kicad.size + project.remove.length || !others
      ? await projects!.importFiles(meta.id, project)
      : { dryRun: !!input.dryRun, import: null, source: null, author: author ?? "someone", documents: {}, files: [], versions: {}, warnings: [], conflicts: null };
  if (others) {
    const changed = await gitBridge!.changeOtherFiles(meta.id, { write, remove }, author, input.dryRun);
    result.files.push(...changed.map((c) => ({ ...c, kind: "other" })));
    if (!input.dryRun && changed.some((c) => c.action !== "unchanged")) {
      quotas?.storageChanged(meta.repo);
      mirrors?.soon(meta.id);
    }
  }
  return result;
}

/**
 * Make a Copy (POST /api/projects with a JSON body's `copy`, a repo's path): the project or the board alone there as it
 * is now, or (`at`: {doc: "schematic" | "board", seq}) as it was when that version was made, with the repository's other
 * files as they are, in a new repo. Anyone who can read it can. A private one's copy starts
 * private, whatever its organization's new repos are.
 */
async function copyApi(res: ServerResponse, viewer: Viewer, b: Record<string, unknown>) {
  const found = typeof b.copy === "string" ? await accounts!.resolve(b.copy.split("/").filter(Boolean)) : null;
  const from = found?.kind === "repo" && !found.rest.length && (await access!.can(viewer, found.repo, "read")) ? found.repo : null;
  if (!from) return json(res, 404, { error: "The repository to copy isn't there, or you can't view it." });
  const { projects: held, boards } = db!.repoContent(from.id);
  const source = held.length ? projects!.meta(held[0].id) : boards.length ? store!.meta(boards[0].id) : null;
  if (!source) return json(res, 400, { error: "This repository is empty, so there is nothing to copy." });
  // (Its own name stays good, whatever characters its upload had)
  const name = b.name === source.name ? source.name : projectName(b.name);
  if (name instanceof Error) return json(res, 400, { error: name.message });
  const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const at = b.at as { doc?: unknown; seq?: unknown } | undefined;
  if (at !== undefined && (!["schematic", "board"].includes(at?.doc as string) || !Number.isInteger(at.seq))) return json(res, 400, { error: 'at is {doc: "schematic" or "board", seq}' });
  const gone = () => json(res, 404, { error: "The version to copy isn't there." });
  const where = { org: text(b.org), folder: text(b.folder), visibility: (await access!.isPublic(from)) ? undefined : ("private" as const), description: from.description };
  const copiedFrom = (state: { schematic: number | null; board: number | null }) => ({ ...where, copiedFrom: { repo: from.id, id: source.id, schematic: state.schematic, board: state.board } });
  const as = { title: text(b.title), uploadedBy: viewer.name };
  try {
    if (!held.length) {
      const then = await withDoc(host, source.id, (doc) => {
        const seq = at ? (at.seq as number) : doc.seq;
        return at?.doc === "schematic" || seq < 0 || seq > doc.seq ? null : { seq, pcb: doc.save(seq).data, pro: doc.projectFileAt(seq) };
      });
      if (!then) return gone();
      const { seq, ...board } = then;
      const meta = await inNewRepo(viewer, copiedFrom({ schematic: null, board: seq }), name, board.pcb.length, (repo) => store!.create({ ...as, ...board, fileName: `${name}.kicad_pcb`, repo }));
      return json(res, 201, (await boardsWithUrls([meta]))[0]);
    }
    const state = at ? (await pastProjects!.stateAt(source.id, at.doc as "schematic" | "board", at.seq as number))?.state : await pastProjects!.state(source.id);
    if (!state) return gone();
    const then = await pastProjects!.files(source.id, state);
    const others = gitBridge ? await gitBridge.otherFiles(source.id) : [];
    const files = copiedFiles(then.files, then.sheets, others.map((f) => f.path), source.name, name);
    const bytes = [...files.values()].reduce((n, f) => n + f.length, 0) + others.reduce((n, f) => n + f.bytes, 0);
    const meta = await inNewRepo(viewer, copiedFrom(state), name, bytes, (repo) => projects!.create({ ...as, files, repo }));
    if (others.length) {
      try {
        await gitBridge!.copyOtherFiles(source.id, meta.id, viewer.name, "Add the copied project's other files");
      } catch (e) {
        // (Never a copy with files missing)
        await repoHttp!.trashRepo((await accounts!.repo(meta.repo))!);
        throw e;
      }
      quotas?.storageChanged(meta.repo);
    }
    return json(res, 201, (await projectsWithUrls([meta]))[0]);
  } catch (e) {
    return uploadError(res, e);
  }
}

async function projectsApi(req: IncomingMessage, res: ServerResponse, parts: string[], query: URLSearchParams) {
  if (!projects || !store) return json(res, 400, { error: "this server has no data dir; projects are off" });
  if (parts.length === 2) {
    if (req.method === "GET") return json(res, 200, await projectsWithUrls((await readable(req, projects.list())).map((p) => ({ ...p, mirror: mirrors?.info(p.id) ?? null }))));
    if (req.method === "POST") {
      const viewer = await viewerOf(req);
      if (!viewer) return json(res, 401, { error: "sign in to upload" });
      if (/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
        // A new project: empty (new-project.ts), from one of KiCad's templates (templates.ts), or a copy (copyApi)
        const b = await readJson(req);
        if (b.copy !== undefined) return copyApi(res, viewer, b);
        const name = projectName(b.name);
        if (name instanceof Error) return json(res, 400, { error: name.message });
        const template = b.template === undefined ? null : templates?.find(b.template);
        if (template === undefined) return json(res, 400, { error: "no such template" });
        const where = { org: typeof b.org === "string" ? b.org : undefined, folder: typeof b.folder === "string" && b.folder ? b.folder : undefined };
        const title = typeof b.title === "string" ? b.title : undefined;
        try {
          const files = template ? await templates!.files(template, name) : emptyProjectFiles(core, name);
          const bytes = [...files.values()].reduce((n, f) => n + f.length, 0);
          const meta = await inNewRepo(viewer, where, name, bytes, (repo) => projects!.create({ files, title, uploadedBy: viewer.name, repo }));
          return json(res, 201, (await projectsWithUrls([meta]))[0]);
        } catch (e) {
          return uploadError(res, e);
        }
      }
      const { org, folder, uploadedBy: _by, ...upload } = await readProjectUpload(req);
      try {
        // (selectProject throws for an upload that isn't one project, before a repo is made)
        const meta = await inNewRepo(viewer, { org, folder }, selectProject(upload.files).name, uploadBytes(req), (repo) => projects!.create({ ...upload, uploadedBy: viewer.name, repo }));
        return json(res, 201, (await projectsWithUrls([meta]))[0]);
      } catch (e) {
        return uploadError(res, e);
      }
    }
    return json(res, 405, { error: "method not allowed" });
  }

  const id = parts[2] ?? "";
  const what = parts[3] ?? "";
  // Its repo's access: read for what reads, write for what changes it, admin to delete it or set its mirror or
  // thumbnail (as its repo's other settings)
  const mutating = req.method !== "GET" && req.method !== "HEAD";
  // (Naming a version: historyApi() says who may)
  const history = (what === "schematic" || what === "library") && parts[4] === "history";
  const need: Level =
    mutating && (what === "" || (what === "mirror" && parts.length === 4) || what === "thumbnail")
      ? "admin"
      : mutating && !history && what !== "job"
        ? "write"
        : "read";
  const { viewer, repo } = await allowed(req, projects.has(id) ? projects.meta(id).repo : null, need, "project");
  if (req.method === "DELETE" && !history && what !== "mirror" && what !== "thumbnail") {
    if (parts.length !== 3) return json(res, 405, { error: "method not allowed" });
    return json(res, 200, deletedBody(projects.remove(id)));
  }
  const meta = projects.meta(id);
  const who = { viewer, write: !repo || (await access!.can(viewer, repo, "write")) };
  const schDoc = `${SCH_DOC_PREFIX}${id}`;
  /** @a f on the project's schematic, open; a project whose schematic is gone meanwhile is a 404. */
  const onSchematic = async (f: (doc: DocSession) => unknown) => {
    if ((await withDoc(host, schDoc, f)) === null) json(res, 404, { error: "no such project" });
  };

  if (what === "") {
    // The documents' seqs without opening them
    const board = meta.board ? host.peek(meta.board) : undefined;
    return json(res, 200, {
      ...(await projectsWithUrls([meta]))[0],
      seq: meta.board ? store.lastSeq(meta.board) : null,
      clients: board?.info().clients ?? [],
      schSeq: projects.schLastSeq(id) ?? null,
      lastChange: projects.lastChange(id),
      mirror: mirrors?.info(id) ?? null,
      /** Whoever asks may change it. */
      write: who.write,
    });
  }

  if (what === "job") {
    if (parts.length !== 4 && !(parts.length === 5 && parts[4] === "entry")) return json(res, 404, { error: "unknown endpoint" });
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (!jobsetJobs) return json(res, 400, { error: "this server runs no jobsets" });
    if (parts.length === 5) {
      // An export's query (boardExport(), or the schematic's `export` here) as a jobset has it: {type, settings}
      const { of, command, params } = await readJson(req);
      const board = of === "board";
      if (typeof command !== "string" || typeof params !== "string" || (!board && of !== "schematic")) return json(res, 400, { error: "of: board or schematic, command, params" });
      if (board ? !PCB_EXPORTS.has(command) && !EXPORTS_3D.has(command) && command !== "render" : !(command in SCH_EXPORTS)) return json(res, 404, { error: "unknown export" });
      const doc = board ? meta.board : schDoc;
      if (!doc) return json(res, 404, { error: "this project has no board" });
      const options = new URLSearchParams(params);
      return withDoc(host, doc, async (d) => json(res, 200, await d.jobsetEntry(command, board ? pcbExportOptions(options) : schExportOptions(command, options))));
    }
    // One job of a jobset: {type, settings, at?} -> JobsetReply (a job that failed is an answer like any other)
    const { type, settings, at } = await readJson(req, 256);
    const seq = (v: unknown) => Number.isInteger(v) && (v as number) >= 0;
    const when = at as JobsetAt | undefined;
    if (typeof type !== "string" || !settings || typeof settings !== "object" || Array.isArray(settings)) return json(res, 400, { error: "a job has a type and settings" });
    if (when !== undefined && !(when && seq(when.schematic) && (when.board === null || seq(when.board)))) return json(res, 400, { error: "at: {schematic, board}, each a version" });
    return json(res, 200, await jobsetJobs.run(meta, { type, settings: settings as Record<string, unknown> }, when));
  }

  if (what === "mirror") {
    // The project's mirror on GitHub or another git host (B3c)
    if (!mirrors) return json(res, 400, { error: "this server has no git remote; mirrors are off" });
    if (parts.length === 5 && parts[4] === "sync") {
      if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (!mirrors.info(id)) return json(res, 404, { error: "this project has no mirror" });
      return json(res, 200, await mirrors.sync(id, "api"));
    }
    if (parts.length !== 4) return json(res, 404, { error: "unknown endpoint" });
    if (req.method === "GET") {
      const info = mirrors.info(id);
      return info ? json(res, 200, info) : json(res, 404, { error: "this project has no mirror" });
    }
    if (req.method === "PUT") {
      try {
        const body = await readJson(req);
        // The App pushes for whoever points it at a repository: they must be able to push there themselves
        if (body.kind === "github-app" && githubApp && viewer) {
          const token = await auth!.githubToken(viewer.userId);
          if (!token) return json(res, 403, { error: "Sign in with GitHub first (link your GitHub account): a GitHub mirror needs your GitHub account to be able to push to the repository." });
          const [owner, name] = String(body.repo ?? "").trim().replace(/\.git$/, "").split("/");
          if (owner && name) await githubApp.checkUserCanPush(token, owner, name);
        }
        return json(res, 200, mirrors.set(id, { ...body, by: viewer?.name ?? body.by }));
      } catch (e) {
        if (e instanceof MirrorConfigError) return json(res, 400, { error: e.message });
        throw e;
      }
    }
    if (req.method === "DELETE") return mirrors.remove(id) ? json(res, 200, { removed: true }) : json(res, 404, { error: "this project has no mirror" });
    return json(res, 405, { error: "method not allowed" });
  }

  if (what === "schematic" && parts[4] === "history")
    return onSchematic((doc) =>
      historyApi(
        req,
        res,
        doc,
        parts.slice(5),
        query,
        { at: meta.createdAt, by: meta.uploadedBy ?? null, what: "Uploaded project" },
        who,
        () => mirrors?.soon(id),
        null,
        id,
      ),
    );

  if (what === "library" && history) {
    const at = libraryOf(query.get("path") ?? "");
    const found =
      at !== null &&
      (await withDoc(host, libraryDocId(id, at.path), (doc) =>
        historyApi(req, res, doc, parts.slice(5), query, { at: meta.createdAt, by: meta.uploadedBy ?? null, what: `${at.kind === "sheets" ? "Drawing sheet" : "Library"} as first opened` }, who),
      )) !== null;
    if (!found) json(res, 404, { error: "no such library in this project" });
    return;
  }

  if (what === "library" && parts[4] === "files" && parts.length === 5) {
    // One library's files with the last edits made in its editor (a design updates what it placed from it)
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    const path = query.get("path") ?? "";
    await projects.settleLibraries(id);
    const files = db!.projectFiles(id).filter((f) => libraryOf(f.path)?.path === path);
    if (!files.length) return json(res, 404, { error: "This project doesn't have that library anymore." });
    const text = async (p: string) => new TextDecoder().decode((await projects!.file(id, p)) ?? undefined);
    return json(res, 200, { files: await Promise.all(files.map(async (f) => ({ path: f.path, sha256: f.sha256, text: await text(f.path) }))) });
  }

  if (what === "library" && parts[4] === "parts" && parts.length === 5) {
    // Save a Copy and Save to Library (library-parts.ts): parts into one of the project's libraries, or a new one
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    const body = await readJson(req, MAX_PART_KB);
    try {
      const copy = readPartCopy(body);
      const author = viewer?.name ?? (typeof body.author === "string" ? body.author : "someone");
      await checkRepoStorage(db!.projectRepo(id), sizeOf(copy));
      const has = { paths: db!.projectFiles(id).map((f) => f.path), read: (p: string) => projects!.file(id, p) };
      if (copy.path) {
        const copied = await withDoc(host, libraryDocId(id, copy.path), (doc) => copyInto(doc, copy, author));
        if (!copied) return json(res, 404, { error: "This project doesn't have that library anymore." });
        return json(res, 200, { ...copied, nickname: await nicknameOf(core, "project", copy.kind, copy.path, has) });
      }
      const { copied, files, expect } = await newLibrary(core, "project", copy, has);
      const done = await projects.importFiles(id, { files, expect, author, source: copy.what });
      return json(res, 200, { ...copied, import: done.import, files: [...files.keys()] });
    } catch (e) {
      if (e instanceof ImportError) return json(res, e.status, e.body);
      throw e;
    }
  }

  if (what === "schematic")
    // The schematic document's sheet files now, or rebuilt at an earlier ?seq= (as a board's save)
    return onSchematic((doc) => {
      const at = query.get("seq");
      const { seq, data } = doc.save(at === null ? doc.seq : Number(at));
      return json(res, 200, { seq, files: decodeSheets(data) });
    });

  if (what === "bases" && parts.length === 4) {
    // What files may have been made from (Update Files…): the project now, at its named versions, and as this browser
    // downloaded it
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    if (!pastProjects) return json(res, 404, { error: "this server keeps no project history" });
    const bases = await pastProjects.bases(id);
    const { now } = bases;
    const past = (s: GitState) => s.schematic <= now.schematic && (s.board === null || (now.board !== null && s.board <= now.board)) && s.imports <= now.imports;
    return json(res, 200, { ...bases, downloads: downloaded(req).flatMap(({ project, state, at }) => (project === id && past(state) ? [{ state, at }] : [])) });
  }

  if ((what === "pin-map.json" || what === "pin-map.h") && parts.length === 4) {
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    if (!pinMaps) return json(res, 404, { error: "this server keeps no project history" });
    const map = await pinMaps.of(meta, query.get("version"));
    const c = what.endsWith(".h");
    if (c && !map.chips.length) return json(res, 404, { error: "The Pin Planner doesn't know any chip on this schematic." });
    const text = c ? header(map) : `${JSON.stringify(map, null, 2)}\n`;
    return attachment(res, what, new TextEncoder().encode(text), {
      "Content-Type": c ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
      ...(await dataHeaders(repo)),
    });
  }

  if (what === "files" && parts.length === 4 && req.method === "GET") return json(res, 200, await listFiles(meta));

  if (what === "files" && parts.length === 4) {
    // Import changed files (B3a): POST them; a dry run says what would change
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed (GET a file at /files/<path>)" });
    const input = await readImport(req, query);
    // (Its org's storage quota: an import adds to it, so none while it's full; a dry run may still look)
    if (!input.dryRun) await checkRepoStorage(db!.projectRepo(id), uploadBytes(req));
    try {
      if (input.exact) return json(res, 200, await changeFiles(meta, { ...input, author: viewer?.name ?? input.author }));
      return json(res, 200, await projects.importFiles(id, input));
    } catch (e) {
      if (e instanceof ImportError) return json(res, e.status, e.body);
      if (e instanceof OtherFilesError) return json(res, e.status, { error: e.message });
      throw e;
    }
  }

  if (what === "board" && parts.length === 4) {
    // An empty board for a project that has none. (One with something on it: import its .kicad_pcb)
    if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
    await checkRepoStorage(db!.projectRepo(id), 0);
    try {
      const result = await projects.newBoard(id, viewer?.name ?? "someone");
      quotas?.storageChanged(meta.repo);
      mirrors?.soon(id);
      return json(res, 201, { board: projects.meta(id).board, import: result.import });
    } catch (e) {
      if (e instanceof ImportError) return json(res, e.status, e.body);
      throw e;
    }
  }

  if (what === "imports") {
    // The import log (B3a), and a file version an import recorded
    if (parts.length === 4) return json(res, 200, projects.imports(id));
    if (parts.length === 6 && parts[4] === "blobs") {
      const data = await projects.blob(id, parts[5]);
      if (!data) return json(res, 404, { error: "no such file version" });
      // (By its hash: `immutable` when the repo can be read signed out)
      res.writeHead(200, { ...isolation, "Content-Type": "application/octet-stream", "Content-Length": String(data.length), ...(await dataHeaders(repo, true)) });
      return res.end(data);
    }
    return json(res, 404, { error: "unknown endpoint" });
  }

  if (what === "thumbnail") {
    if (!thumbnails) return json(res, 404, { error: "thumbnails are turned off on this server" });
    const by = viewer?.name ?? null;
    if (parts.length === 4) {
      // The picture: the viewer's own kind (?kind=), else the project's choice
      if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
      const kind = query.get("kind");
      if (kind !== null && !isPersonalKind(kind)) return json(res, 400, { error: `bad kind ${JSON.stringify(kind)}` });
      const img = await thumbnails.image(id, kind ?? undefined);
      // (Being drawn: asked for again; couldn't be: the log says why, and it's tried again a while later)
      if (img === "drawing") return json(res, 503, { error: "generating the thumbnail" }, { "Retry-After": "5", "Cache-Control": "no-store" });
      if (img === "failed") return json(res, 500, { error: "couldn't generate this thumbnail" }, { "Cache-Control": "no-store" });
      const etag = `"${img.sha256}"`;
      // (The latest changes: revalidated each time, a 304 while it's the same; caching per the repo's visibility)
      const headers = { ...isolation, ...(await dataHeaders(repo)), "Cache-Control": `${repo?.visibility === "public" ? "public" : "private"}, no-cache`, ETag: etag, "X-Content-Type-Options": "nosniff" };
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, headers);
        return res.end();
      }
      res.writeHead(200, { ...headers, "Content-Type": img.type, "Content-Length": String(img.data.length), "Content-Security-Policy": "default-src 'none'; sandbox" });
      return res.end(req.method === "HEAD" ? undefined : img.data);
    }
    try {
      if (parts.length === 5 && parts[4] === "settings") {
        if (req.method === "GET") return json(res, 200, thumbnails.settings(id));
        if (req.method !== "PUT") return json(res, 405, { error: "method not allowed" });
        const body = await readJson(req);
        if (!isThumbnailKind(body.kind)) return json(res, 400, { error: `bad kind ${JSON.stringify(body.kind)}` });
        return json(res, 200, thumbnails.choose(id, body.kind, by));
      }
      if (parts.length === 5 && parts[4] === "image") {
        if (req.method === "PUT") return json(res, 200, await thumbnails.upload(id, await readBytes(req, THUMBNAIL_IMAGE_MAX_BYTES, `${THUMBNAIL_IMAGE_MAX_BYTES / 1e6} MB`), by));
        if (req.method === "DELETE") return json(res, 200, await thumbnails.removeImage(id, by));
        return json(res, 405, { error: "method not allowed" });
      }
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status) return json(res, status, { error: (e as Error).message });
      throw e;
    }
    return json(res, 404, { error: "unknown endpoint" });
  }

  if ((what === "renders" && parts.length === 5) || (what === "releases" && parts.length >= 6)) {
    if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
    const name = parts[parts.length - 1];
    const data = gitBridge ? await gitBridge.renderFile(id, what === "releases" ? parts.slice(4, -1).join("/") : null, name) : null;
    if (!data) return json(res, 404, { error: what === "renders" ? "no such render" : "no such release render" });
    const ext = name.slice(name.lastIndexOf("."));
    res.writeHead(200, {
      ...isolation,
      // (an SVG plot as an image, not a page: no script runs from it)
      "Content-Type": types[ext] ?? "application/octet-stream",
      ...(ext === ".svg" ? { "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox" } : {}),
      ...(types[ext] ? {} : { "Content-Disposition": `attachment; filename="${name.replace(/[^\w.-]/g, "_")}"` }),
      "Content-Length": String(data.length),
      // (By name: the latest changes; caching per the repo's visibility, as the rest of its data)
      ...(await dataHeaders(repo)),
    });
    return res.end(req.method === "HEAD" ? undefined : data);
  }

  if (what === "models3d" && parts.length === 4) {
    if (!modelGlbs) return json(res, 404, { error: "this server has no 3D models" });
    const path = query.get("path") ?? "";
    // The project's own, else one that came to its repository with a push
    const data = isModelFile(path) ? ((await projects.file(id, path)) ?? (await gitBridge?.file(id, `refs/heads/${GIT_BRANCH}`, path))?.bytes ?? null) : null;
    // (Asked for again each time, a 304 while it's the same: the file can change)
    const cache = { ...(await dataHeaders(repo)), "Cache-Control": `${repo?.visibility === "public" ? "public" : "private"}, no-cache` };
    if (query.get("file")) return sendModelFile(req, res, async () => data && { name: path, data }, cache);
    return sendModel(req, res, async () => data && modelGlbs!.glb(path, data), cache);
  }

  if (what === "files") {
    const path = parts.slice(4).join("/");
    const remember = await rememberDownload(req, query, id);
    // The project's own, else one that came to its repository with a push
    const data = (await projects.file(id, path)) ?? (await gitBridge?.file(id, `refs/heads/${GIT_BRANCH}`, path))?.bytes ?? null;
    if (!data) return json(res, 404, { error: "no such file in the project" });
    // (One to change in KiCad: this browser's own answer, which remembers what it was made from)
    if (query.get("save") === "1") return attachment(res, posix.basename(path), data, remember);
    res.writeHead(200, {
      ...isolation,
      "Content-Type": "application/octet-stream",
      "Content-Length": String(data.length),
      // A repo's data: class `public` when the repo can be read signed out (the same bytes for everyone)
      ...(await dataHeaders(repo)),
    });
    return res.end(data);
  }

  // The chip modules that the project has of its own (never cached: who adds one plans with it at once)
  if (what === "chips" && parts.length === 4) {
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    return json(res, 200, { files: await chipModules(id) });
  }

  if (what === "plugins") {
    // The plugins that the project offers (project-plugins.ts), and their files
    const read = async (path: string) => (await gitBridge?.file(id, `refs/heads/${GIT_BRANCH}`, path))?.bytes ?? null;
    const headers = { ...isolation, ...(await dataHeaders(repo)) };
    if (parts.length === 4) {
      const found = await projectPlugins(gitBridge ? await gitBridge.otherFiles(id) : [], read);
      res.writeHead(200, { ...headers, "Content-Type": "application/json" });
      return res.end(JSON.stringify(found));
    }
    const data = await read(`${PLUGINS_DIR}${parts.slice(4).join("/")}`);
    if (!data) return json(res, 404, { error: "no such file in the project's plugins" });
    res.writeHead(200, { ...headers, "Content-Type": "application/octet-stream", "Content-Length": String(data.length) });
    return res.end(data);
  }

  if (what === "download" && query.has("path")) {
    // A sheet or the project file alone, as in the zip (the board: its own download)
    const path = query.get("path")!;
    const format = query.get("format") ?? "kicad10";
    const force = query.get("force") === "1";
    const remember = await rememberDownload(req, query, id);
    let data: string | Uint8Array | undefined;
    if (path === `${meta.name}.kicad_pro`) {
      const r = await projectNow(meta, format, force);
      if (!r.ok) return json(res, r.status, r.body);
      data = r.files.get(path);
    } else {
      const sch = await withDoc(host, schDoc, (doc) => projects!.schematicFiles(doc, format, force, null));
      if (sch && !sch.ok) return json(res, sch.status, sch.body);
      data = path.endsWith(".kicad_sch") ? sch?.files[path] : undefined;
    }
    if (data === undefined) return json(res, 404, { error: "no such sheet in the project" });
    return attachment(res, posix.basename(path), typeof data === "string" ? new TextEncoder().encode(data) : data, remember);
  }

  if (what === "download") {
    const remember = await rememberDownload(req, query, id);
    const r = await projectNow(meta, query.get("format") ?? "kicad10", query.get("force") === "1");
    if (!r.ok) return json(res, r.status, r.body);
    const mtime = new Date();
    const zip = zipSync(Object.fromEntries([...r.files].map(([path, data]) => [`${meta.name}/${path}`, [data, { mtime }]])), { level: 6 });
    return attachment(res, `${meta.name}.zip`, zip, { ...r.headers, ...remember });
  }

  if (what === "export") {
    // kicad-cli's schematic exports as jobs on the schematic at the current seq: export/bom (`sch export
    // bom`, its options as query parameters), export/bom-xml (`sch export python-bom`), export/plot (`sch export
    // pdf|svg|dxf|ps|png`: format=, and the command's options) and export/netlist (`sch export netlist`: format=)
    const kind = parts.length === 5 ? SCH_EXPORTS[parts[4]] : undefined;
    if (!kind) return json(res, 404, { error: "unknown export (bom, bom-xml, plot, netlist)" });
    if (req.method !== "GET") return json(res, 405, { error: "method not allowed" });
    const options = await withThemeColors(req, "schematic", schExportOptions(kind, query));
    return onSchematic(async (doc) => {
      const r = await doc.schExport(kind, options);
      if (!r.ok) return json(res, 422, { error: r.error ?? "the export failed", exitCode: r.exitCode, report: r.report, seq: r.seq });
      const seqHeader = { "X-SharedCopper-Seq": String(r.seq) };
      if (kind === "plot") {
        // One file (a PDF, or one sheet) as itself; a file per sheet as a zip, as kicad-cli writes a folder
        const files = r.files ?? [];
        if (!files.length) return json(res, 422, { error: "the plot wrote no file", exitCode: r.exitCode, report: r.report, seq: r.seq });
        const bytes = (f: { data: string }) => new Uint8Array(Buffer.from(f.data, "base64"));
        if (files.length === 1) return attachment(res, files[0].name, bytes(files[0]), { "Content-Type": PLOT_TYPES[String(options.format ?? "pdf")] ?? "application/octet-stream", ...seqHeader });
        const zip = zipSync(Object.fromEntries(files.map((f) => [f.name, bytes(f)])));
        return attachment(res, `${meta.name}-${String(options.format ?? "pdf")}.zip`, zip, { "Content-Type": "application/zip", ...SEVERAL, ...seqHeader });
      }
      if (kind === "netlist") {
        // (Allegro's netlist comes with a folder of device files: then a zip of them all)
        const files = r.files ?? [];
        if (files.length > 1) {
          const zip = zipSync(Object.fromEntries(files.map((f) => [f.name, new Uint8Array(Buffer.from(f.data, "base64"))])));
          return attachment(res, `${meta.name}-${String(options.format ?? "kicadsexpr")}.zip`, zip, { "Content-Type": "application/zip", ...SEVERAL, ...seqHeader });
        }
        return attachment(res, r.name || `${meta.name}.net`, new TextEncoder().encode(r.text), { "Content-Type": "text/plain; charset=utf-8", ...seqHeader });
      }
      return attachment(res, kind === "bom" ? `${meta.name}.csv` : `${meta.name}-bom.xml`, new TextEncoder().encode(r.text), {
        "Content-Type": kind === "bom" ? "text/csv; charset=utf-8" : "application/xml; charset=utf-8",
        "X-SharedCopper-Seq": String(r.seq),
      });
    });
  }
  return json(res, 404, { error: "unknown endpoint" });
}

/**
 * GET/PUT /api/viewstate/<key>: the signed-in user's own view of a board (<key>: its id) or a project
 * ("project:<id>"), or of every list ("lists": their thumbnails' kind): app/src/viewstate.ts, which keeps it in the
 * browser when signed out. JSON, at most 64 KB (viewStateKB()); a document they can't read is a 404.
 */
async function viewStateApi(req: IncomingMessage, res: ServerResponse, parts: string[]) {
  if (!accounts || !db) return json(res, 400, { error: "this server has no data dir; accounts are off" });
  if (parts.length !== 3) return json(res, 404, { error: "unknown endpoint" });
  const key = parts[2];
  const docId = key.startsWith("project:") ? `${SCH_DOC_PREFIX}${key.slice("project:".length)}` : key;
  const viewer = await viewerOf(req);
  if (!viewer) return json(res, 401, { error: "sign in to keep your view on the server" });
  if (!USER_VIEW_KEYS.has(key)) await allowed(req, docRepoId(docId), "read", key.startsWith("project:") ? "project" : "board");
  if (req.method === "GET") return json(res, 200, { state: (await accounts.viewState(viewer.userId, key)) ?? null });
  if (req.method === "PUT") {
    const body = await readJson(req, viewStateKB(key));
    if (!body.state || typeof body.state !== "object" || Array.isArray(body.state)) throw bad(400, "send {state: {...}}");
    await accounts.setViewState(viewer.userId, key, body.state);
    res.writeHead(204, { ...isolation, ...cacheHeaders("private") });
    return res.end();
  }
  return json(res, 405, { error: "method not allowed" });
}

/** Whose libraries a request is about, and what its viewer may do with them. */
interface LibrariesOwner {
  kind: OwnerKind;
  id: string;
  name: string;
  write: boolean;
  /** The org whose storage they count in. */
  storage: string | null;
}

/** The libraries of the viewer themselves (@a org null), or of the organization named so. Throws who may not. */
async function librariesOwner(viewer: Viewer | null, org: string | null): Promise<LibrariesOwner> {
  if (!viewer) throw bad(401, org === null ? "sign in to keep your own libraries" : "sign in to use an organization's libraries");
  if (org === null) return { kind: "user", id: viewer.userId, name: viewer.name, write: true, storage: (await accounts!.personalOrg(viewer.userId))?.id ?? null };
  const o = await accounts!.orgBySlug(org);
  const level = o && !o.personalOf ? await access!.librariesLevel(viewer, o.id) : null;
  if (!o || !level) throw bad(404, `no organization ${org}`);
  return { kind: "org", id: o.id, name: o.name, write: atLeast(level, "write"), storage: o.id };
}

/**
 * Library tables and libraries that aren't a project's (owned-libs.ts): the signed-in user's own, /api/me/libraries, and
 * an organization's, /api/orgs/<org>/libraries (@a org: its slug). GET: {kind, id, name, write, files: [{path, bytes,
 * sha256}]}; with ?contents each has its `text`, or with ?contents&path=<path>... only those files, or the ones in those folders. POST (multipart as an
 * import's: files + paths, remove, expect): the files after it, or a 409 when one isn't as `expect` says. An open
 * library's edits are in its file by then. .../history[/...]?path=<library>: a library document's history (historyApi()).
 * POST .../parts: Save a Copy or Save to Library, into one of them or a new one (library-parts.ts).
 */
async function ownedLibrariesApi(req: IncomingMessage, res: ServerResponse, org: string | null, parts: string[], query: URLSearchParams) {
  if (!ownedLibraries || !accounts || !access) return json(res, 400, { error: "this server has no data dir; accounts are off" });
  const viewer = await viewerOf(req);
  const { kind, id, name, write, storage } = await librariesOwner(viewer, org);
  const by = viewer!.name;
  const { files: libraries, docs } = ownedLibraries[kind];
  if (parts[0] === "history") {
    const at = libraryOf(query.get("path") ?? "");
    const docId = at && ownedLibraryDocId(kind, id, at.path);
    const origin = () => ({ at: docs.madeAt(docId!), by: name, what: "Library as first opened" });
    const found = docId !== null && (await withDoc(host, docId, (doc) => historyApi(req, res, doc, parts.slice(1), query, origin(), { viewer, write }))) !== null;
    if (!found) json(res, 404, { error: "there is no such library" });
    return;
  }
  if (parts.length > (parts[0] === "parts" ? 1 : 0)) return json(res, 404, { error: "unknown endpoint" });
  if (req.method === "GET" && !parts.length) {
    await docs.settle(id);
    const wanted = query.getAll("path");
    const files = query.has("contents") ? await libraries.contents(id, (p) => !wanted.length || wanted.some((w) => p === w || p.startsWith(`${w}/`))) : await libraries.files(id);
    return json(res, 200, { kind, id, name, write, files });
  }
  if (req.method !== "POST") return json(res, 405, { error: "method not allowed" });
  if (!write) return json(res, 403, { error: `you can use ${name}'s libraries but not change them (an editor or owner of it can)` });
  try {
    if (parts[0] === "parts") {
      const copy = readPartCopy(await readJson(req, MAX_PART_KB));
      if (storage) await quotas?.checkStorage(storage, sizeOf(copy));
      const there = new Map((await libraries.files(id)).map((f) => [f.path, f]));
      const has = { paths: [...there.keys()], read: (p: string) => libraries.data(id, there.get(p)!) };
      if (copy.path) {
        const copied = await withDoc(host, ownedLibraryDocId(kind, id, copy.path), (doc) => copyInto(doc, copy, by));
        if (!copied) return json(res, 404, { error: "That library isn't there anymore." });
        return json(res, 200, { ...copied, nickname: await nicknameOf(core, kind, copy.kind, copy.path, has) });
      }
      const { copied, files, expect } = await newLibrary(core, kind, copy, has);
      await docs.save(id, { files, expect }, by);
      return json(res, 200, copied);
    }
    const form = await readForm(req);
    const change = { files: form.has("files") ? await readFormFiles(form, true) : new Map<string, Uint8Array>(), ...readFileChange(form) };
    if (storage && change.files.size) await quotas?.checkStorage(storage, [...change.files.values()].reduce((n, d) => n + d.length, 0));
    return json(res, 200, { files: await docs.save(id, change, by) });
  } catch (e) {
    if (e instanceof ImportError) return json(res, e.status, e.body);
    throw e;
  }
}

async function route(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://x");
  const path = decodeURIComponent(url.pathname);
  const parts = path.split("/").filter(Boolean);

  if (path === "/health") {
    return json(res, 200, {
      status: "ok",
      core: core.version(),
      revision: cfg.revision,
      source: sourceUrl,
      uptimeS: Math.round((Date.now() - started) / 1000),
      boards: store ? store.count() : fileDocs.size,
      projects: projects ? projects.count() : 0,
      open: host.openIds().length,
      autoroute: autorouters[0]?.name ?? null,
      autorouters,
      convert: converter !== null,
    });
  }
  if (!hostAllowed(req.headers.host)) return json(res, 421, { error: "unknown host" });

  // The source offer (AGPL-3.0 §13; GPLv3 §6 for KiCad's code in the core browsers download): the
  // exact commit this server and its core were built from
  if (path === "/source") {
    if (!sourceUrl) return json(res, 503, { error: sourceMissing });
    res.writeHead(302, { ...isolation, Location: sourceUrl });
    return res.end();
  }
  // The operator's terms: a user who hasn't accepted them reaches only them (and sign-in) until they do
  if (terms && (await terms.gate(req, res, parts, url))) return;
  if (terms && (await terms.route(req, res, parts))) return;

  // OAuth discovery for agents (plans/mcp-agents.md step 8): /api/mcp's protected resource metadata (RFC 9728) and
  // the authorization server's (RFC 8414, for the issuer /api/auth), served by better-auth's MCP plugin
  if (parts[0] === ".well-known" && (parts[1] === "oauth-protected-resource" || parts[1] === "oauth-authorization-server")) {
    if (!auth?.settings.publicUrl) return json(res, 404, { error: "OAuth for agents is off here (it needs PUBLIC_URL)" });
    return auth.handler(req, res);
  }
  // Accounts: better-auth's endpoints (sign-in, callbacks, session, organizations, passkeys, API keys, OAuth for
  // agents)
  if (parts[0] === "api" && parts[1] === "auth") {
    if (!auth) return json(res, 400, { error: "this server has no data dir; accounts are off" });
    return auth.handler(req, res);
  }
  // Agents over MCP (mcp.ts): an API token, or an app's OAuth access token
  if (parts[0] === "api" && parts[1] === "mcp" && parts.length === 2) {
    if (!mcpHost) return json(res, 400, { error: "this server has no data dir; accounts (and agents) are off" });
    return mcpRoute(mcpHost, req, res);
  }
  // Invites and the first account's setup link (/join/<code>, /setup/<code>, /api/invites: accounts-http.ts)
  if (auth && accounts && access && setup && quotas && (await accountsRoute({ auth, accounts, access, thumbnailOf, publicUrl: cfg.publicUrl, setup, orgChanged, accessChanged, quotas, terms, sample: cfg.sample }, req, res, parts))) return;
  if (parts[0] === "api" && parts[1] === "me" && parts[2] === "libraries") return ownedLibrariesApi(req, res, null, parts.slice(3), url.searchParams);
  if (parts[0] === "api" && parts[1] === "orgs" && parts[3] === "libraries") return ownedLibrariesApi(req, res, parts[2], parts.slice(4), url.searchParams);
  if (parts[0] === "api" && parts[1] === "viewstate") return viewStateApi(req, res, parts);
  if (parts[0] === "api" && parts[1] === "github" && parts[2] === "webhook" && parts.length === 3) {
    if (!webhookSecret || !mirrors) return json(res, 404, { error: "this server has no GitHub webhook (GITHUB_WEBHOOK_SECRET_FILE)" });
    return githubWebhook(req, res, webhookSecret, mirrors);
  }
  if (feedbackHttp && (await feedbackRoute(feedbackHttp, req, res, parts, url.searchParams))) return;
  // The AI assistant (ai/http.ts): its status for a document, and answers
  if (parts[0] === "api" && parts[1] === "ai") {
    if (!aiHttp) return json(res, 404, { error: "this server has no data dir; accounts (and the AI assistant) are off" });
    if (await aiRoute(aiHttp, req, res, parts, url.searchParams)) return;
  }
  // A support tool (the SharedCopper CRM) with a support key: accounts and feedback, read only (support.ts)
  if (auth && accounts && (await supportRoute({ auth, accounts, feedback: feedbackHttp?.feedback ?? null, publicUrl: cfg.publicUrl }, req, res, parts, url.searchParams))) return;
  if (parts[0] === "api" && parts[1] === "templates") {
    if (!templates) return json(res, 404, { error: "this server has no project templates" });
    if (req.method === "GET" && parts.length === 2) return json(res, 200, templates.index);
    if (req.method === "GET" && (parts[2] === "images" || parts[2] === "sheets") && parts.length === 4 && sendFile(req, res, join(templates.dir, parts[2]), parts[3], "shared")) return;
    return json(res, 404, { error: "not found" });
  }
  if (parts[0] === "api" && parts[1] === "catalog") {
    if (!catalog) return json(res, 404, { error: "this server doesn't use KiCad's catalog" });
    return catalogRoute(catalog, req, res, parts.slice(2), async () => !auth || !!(await viewerOf(req)));
  }
  if (parts[0] === "api" && parts[1] === "projects") return projectsApi(req, res, parts, url.searchParams);
  // A 3D model that a dialog has, to look at (one that is being embedded, or a library's footprint has)
  if (parts[0] === "api" && parts[1] === "models3d" && parts.length === 2 && req.method === "POST") {
    if (!modelGlbs) return json(res, 404, { error: "this server has no 3D models" });
    if (auth && !(await viewerOf(req))) return json(res, 401, { error: "Sign in to see this model" });
    const name = url.searchParams.get("name") ?? "";
    if (!isModelFile(name)) return json(res, 422, { error: "This kind of file isn't a 3D model that can be shown" });
    const data = await readBytes(req, MAX_MODEL_BYTES, `${MAX_MODEL_BYTES / 1e6} MB`);
    return sendModel(req, res, () => modelGlbs!.glb(name, data), { "Cache-Control": "no-store" }, { post: true });
  }
  // KiCad's library's 3D models, and its catalog's: the same for everyone, and they seldom change
  if (parts[0] === "api" && parts[1] === "models3d" && parts.length === 2) {
    if (!modelGlbs) return json(res, 404, { error: "this server has no 3D models" });
    return sendModel(req, res, () => modelGlbs!.list(), { "Cache-Control": "public, max-age=3600" }, { type: "application/json; charset=utf-8" });
  }
  if (parts[0] === "api" && parts[1] === "models3d" && parts.length >= 4) {
    if (!modelGlbs) return json(res, 404, { error: "this server has no 3D models" });
    const path = parts.slice(2).join("/");
    const cache = { "Cache-Control": "public, max-age=86400" };
    if (url.searchParams.get("file")) return sendModelFile(req, res, () => modelGlbs!.libraryFile(path, true), cache);
    return sendModel(req, res, () => modelGlbs!.library(path), cache);
  }
  if (parts[0] === "api" && parts[1] === "autoroute" && parts.length === 2) return autorouteApi(req, res);
  if (parts[0] === "api" && parts[1] === "convert" && parts.length === 2) return convertApi(req, res);
  if (parts[0] === "api" && parts[1] === "git-zip" && parts.length === 2) return gitZipApi(req, res);

  // The M2 endpoints (/api/doc/<id>/save|info) are the same as /api/boards/<id>/...
  if (parts[0] === "api" && (parts[1] === "boards" || parts[1] === "doc" || parts[1] === "docs")) {
    if (parts[1] === "docs") return boardsApi(req, res, ["api", "boards"], url.searchParams);
    if (parts[1] === "doc" && parts[3] === "info") return boardsApi(req, res, ["api", "boards", parts[2] ?? ""], url.searchParams);
    return boardsApi(req, res, ["api", "boards", ...parts.slice(2)], url.searchParams);
  }
  // An organization's library in its editor: /<org>/-/symbols/<name> (the page asks /api/orgs/<org>/libraries, so the
  // shell says nothing of it)
  if (appDir && accounts && parts.length === 4 && parts[1] === "-" && (parts[2] === "symbols" || parts[2] === "footprints") && !slugProblem(parts[0]) && sendPage(req, res, appDir, "library.html", "shell", cfg.publicUrl)) return;
  // A link to a tool, panel, dialog, or setting (the app's places.ts), before the repos, whose paths look the same
  if (appDir && accounts && parts.length >= 2 && parts[0] === "go" && (req.method === "GET" || req.method === "HEAD"))
    if (sendPage(req, res, appDir, "account.html", "shell", cfg.publicUrl, placeOf(parts.slice(1).join("/")) ? 200 : 404)) return;
  // Repos (repo-http.ts): /api/repos/<repo path>, /<repo path>/..., /<repo path>.git/..., /<org>/<folder path>
  if (repoHttp && (await repoRoute(repoHttp, req, res, parts, url))) return;
  if (parts[0] === "api") return json(res, 404, { error: "unknown endpoint" });

  if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "method not allowed" });
  if (parts[0] === "core" && sendFile(req, res, coreOptions.coreDir, parts.slice(1).join("/"), "shared")) return;
  if (parts[0] === "fplib" && cfg.fplibDir && sendFile(req, res, resolve(cfg.fplibDir), parts.slice(1).join("/"), "shared")) return;
  if (parts[0] === "symlib" && cfg.symlibDir && sendFile(req, res, resolve(cfg.symlibDir), parts.slice(1).join("/"), "shared")) return;
  // (empty without a font set: the pages' cores then have no fonts, as the server's)
  if (parts[0] === "fonts" && parts[1] === "index.tsv" && parts.length === 2) {
    res.writeHead(200, { ...isolation, "Content-Type": "text/tab-separated-values; charset=utf-8", ...cacheHeaders("shared") });
    res.end(req.method === "HEAD" ? undefined : fontIndex);
    return;
  }
  if (parts[0] === "fonts" && coreOptions.fontsDir && sendFile(req, res, coreOptions.fontsDir, parts.slice(1).join("/"), "shared")) return;
  if (appDir) {
    // Pages: the board and project list at /, a board by id at /?doc=<id>, the local viewer at /view (a
    // repo's pages: repoRoute)
    if (parts.length === 0) {
      const page = store && !url.searchParams.has("doc") && !url.searchParams.has("board") ? "boards.html" : "index.html";
      if (sendPage(req, res, appDir, page, "shell", cfg.publicUrl)) return;
    }
    if (parts[0] === "view" && parts.length === 1 && sendPage(req, res, appDir, "index.html", "shell", cfg.publicUrl)) return;
    // The user guide: /docs and /docs/<page> (the app's docs.html; plans/app-docs.md)
    // The Gerber viewer: files opened in the browser, none sent here
    if (parts[0] === "gerbers" && parts.length === 1 && sendPage(req, res, appDir, "gerbers.html", "shell", cfg.publicUrl)) return;
    if (parts[0] === "docs" && parts.length <= 2 && sendPage(req, res, appDir, "docs.html", "shell", cfg.publicUrl)) return;
    if (parts[0] === "assets" && sendFile(req, res, appDir, parts.join("/"), "immutable")) return;
    if (parts.length === 1 && parts[0] === "plugin-box.html") return sendPluginBox(req, res, appDir);
    if (sendFile(req, res, appDir, parts.join("/"), "shared")) return;
    if (accounts) {
      // The account pages (app/src/pages/): sign in, settings, an org's page (/<org>: the page asks
      // /api/orgs/<org>, so the shell says nothing of whether it exists), and a new repo (the home page's upload)
      if (parts.length === 1 && (parts[0] === "login" || parts[0] === "settings" || !slugProblem(parts[0])) && sendPage(req, res, appDir, "account.html", "shell", cfg.publicUrl)) return;
      // The operator's terms (terms.ts), where the server has them
      if (terms && parts.length === 1 && (parts[0] === "terms" || parts[0] === "privacy") && sendPage(req, res, appDir, "account.html", "shell", cfg.publicUrl)) return;
      // A user's own library in its editor (the page asks /api/me/libraries, so the shell says nothing of it)
      if (parts.length === 3 && parts[0] === "settings" && (parts[1] === "symbols" || parts[1] === "footprints") && sendPage(req, res, appDir, "library.html", "shell", cfg.publicUrl)) return;
      if (parts.length === 1 && parts[0] === "new" && sendPage(req, res, appDir, "boards.html", "shell", cfg.publicUrl)) return;
      // A share link's page (it asks /api/join/<code>, so the shell says nothing of the repo)
      if (parts.length === 2 && parts[0] === "join" && sendPage(req, res, appDir, "account.html", "private", cfg.publicUrl)) return;
      // The server admins' pages: feedback, and orgs' name requests (each asks its /api/admin/... API, which says
      // who may read it)
      if (parts.length === 2 && parts[0] === "admin" && (parts[1] === "feedback" || parts[1] === "names") && sendPage(req, res, appDir, "account.html", "shell", cfg.publicUrl)) return;
      // An app asking to act for the signed-in person (OAuth for agents: auth.ts mcp(), app/src/pages/oauth-consent.ts)
      if (parts.length === 2 && parts[0] === "oauth" && parts[1] === "consent" && sendPage(req, res, appDir, "account.html", "shell", cfg.publicUrl)) return;
    }
  }
  res.writeHead(404, isolation);
  res.end();
}

const http = createServer((req, res) => {
  route(req, res).catch((e) => {
    const status = (e as { status?: number }).status ?? 500;
    if (status === 500) console.error(`${req.method} ${req.url}:`, e);
    if (!res.headersSent) json(res, status, { error: String((e as Error).message ?? e) });
    else res.destroy();
  });
});

// ---- WebSocket

// Who each upgrade is (its session cookie, or a token): the hello's document is checked against it (DocGate)
const socketViewers = new WeakMap<IncomingMessage, Viewer | null>();

const wss = new WebSocketServer({
  server: http,
  path: "/collab",
  maxPayload: 256 * 1024 * 1024,
  verifyClient: (
    { req, origin }: { req: IncomingMessage; origin?: string },
    done: (ok: boolean, code?: number, message?: string) => void,
  ) => {
    if (!hostAllowed(req.headers.host)) return done(false, 421, "unknown host");
    // A browser page from another site must not join (cross-site WebSocket hijacking)
    if (origin && origin !== "null") {
      let host = "";
      try {
        host = new URL(origin).host.toLowerCase();
      } catch {
        // checked below
      }
      if (host !== String(req.headers.host).toLowerCase()) return done(false, 403, "cross-site WebSocket");
    }
    (async () => {
      const v = await viewerOf(req);
      // (A user who hasn't accepted the terms: the page is sent to /terms before it connects)
      if (v && terms && !(await terms.accepted(v.userId))) return done(false, 403, terms.refusal());
      socketViewers.set(req, v);
      done(true);
    })().catch((e) => done(false, (e as { status?: number }).status ?? 500, String((e as Error).message ?? e)));
  },
});

// Keepalive: a protocol ping to every socket every 30 s. Proxies drop idle WebSockets (Cloudflare
// after 100 s), and browsers answer pings themselves, even in a throttled background tab. A socket
// that did not answer the previous ping is dead (sleep, network change): terminate it, so its
// client leaves and the peers stop showing it.
const alive = new WeakMap<WebSocket, boolean>();
const keepalive = setInterval(() => {
  for (const ws of wss.clients) {
    if (alive.get(ws) === false) {
      ws.terminate();
      continue;
    }
    alive.set(ws, false);
    ws.ping();
  }
}, 30_000);

wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
  alive.set(ws, true);
  ws.on("pong", () => alive.set(ws, true));
  const viewer = socketViewers.get(req) ?? null;
  const gate: DocGate = {
    // Signed in: the account's name; signed out (a public repo's watcher): a guest; no accounts: the hello's
    user: !auth ? null : viewer ? { userId: viewer.userId, name: viewer.name } : { name: "Guest" },
    level: (id) => docLevel(viewer, id),
    admit: (id) => quotas?.admitDoc(id) ?? Promise.resolve(null),
    recheck: async (id) => {
      // Who the upgrade's cookie or token is now: a session signed out or revoked, or a token revoked, is no one
      let now: Viewer | null;
      try {
        now = await viewerOf(req);
      } catch (e) {
        if ((e as { status?: number }).status !== 401) throw e;
        now = null;
      }
      if (viewer && now?.userId !== viewer.userId) return { level: null, reason: "You were signed out. Sign in again to keep working on this document." };
      const level = await docLevel(now, id);
      if (level) return { level };
      return { level: null, reason: viewer ? "You no longer have access to this repository." : "This repository is no longer public: sign in to see it, if you have access." };
    },
  };
  host.accept(ws, gate);
});

http.listen(cfg.port, cfg.host, () => console.log(`listening on http://${cfg.host}:${cfg.port}`));
// Prometheus's metrics (metrics.ts), on a port of their own: whatever fronts the public one never reaches them
const metricsHttp = metricsPort === null ? null : metricsServer(jobs.metrics.registry);
metricsHttp?.listen(metricsPort!, cfg.host, () => console.log(`metrics on http://${cfg.host}:${metricsPort}/metrics`));
mirrors?.start();
projects?.resumeLibraries();
for (const { docs } of Object.values(ownedLibraries ?? {})) void docs.resume().catch((e) => console.error("libraries:", e));
feedbackHttp?.upstream?.start();

let stopping = false;
const stop = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: writing snapshots and stopping`);
  projects?.close();
  for (const { docs } of Object.values(ownedLibraries ?? {})) docs.close();
  checks.close();
  await quietJobs.close();
  host.close();
  clearInterval(keepalive);
  for (const c of wss.clients) c.close(1001, "server restarting");
  wss.close();
  http.close();
  metricsHttp?.close();
  await mirrors?.stop();
  feedbackHttp?.upstream?.stop();
  thumbnails?.close();
  mcad?.close();
  await modelGlbs?.close();
  await gitBridge?.close();
  await jobs.close();
  db?.close();
  process.exit(0);
};
process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));
// An end the server didn't ask for says so, whatever the parent (a test, a supervisor) keeps of its exit code.
// Written synchronously: nothing asynchronous runs after an exit handler.
process.on("exit", (code) => {
  if (!stopping) writeSync(2, `server: exiting with code ${code}, not stopped by a signal\n`);
});
