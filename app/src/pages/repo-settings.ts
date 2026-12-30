// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /<repo path>/-/settings: a repo's settings in a two-column layout with sticky sidebar navigation:
// General (name, description), Sharing & access (share link, git clone URL, visibility, org/folder access &
// member links), Thumbnail, Git mirror, AI agents, Move & transfer (rename slug, move folder with quick-pick
// chips, transfer org), and Danger zone (delete to trash).

import type { Me, OrgPage } from "../account-types";
import type { RepoInfo } from "../repo-urls";
import { forgetThumbnail, thumbnailTile } from "../thumbnail";
import { THUMBNAIL_HINTS, THUMBNAIL_IMAGE_MAX_BYTES, THUMBNAIL_IMAGE_TYPES, THUMBNAIL_KINDS, THUMBNAIL_LABELS, type ThumbnailKind, type ThumbnailSettings } from "../thumbnail-kinds";
import { agentReviewControl } from "./agent-review";
import { icon } from "../icons";
import {
  api,
  card,
  confirmInline,
  copyAction,
  copyPill,
  crumbs,
  field,
  h,
  sectionCard,
  segmented,
  settingsShell,
  statusLine,
  time,
  toggle,
  type SettingsNavGroup,
} from "./ui";

interface Access {
  signedIn: boolean;
  admin: boolean;
}

interface MirrorInfo {
  label: string;
  webUrl: string;
  branch: string;
  lastOk: number | null;
  status: { at: number; result: string; message: string } | null;
}

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** The settings of the repo at @a repoPath (<org>[/<folder path>]/<repo>). */
export async function repoSettingsPage(main: HTMLElement, me: Me, repoPath: string) {
  const path = `/api/repos/${encodePath(repoPath)}`;
  let repo: RepoInfo;
  try {
    repo = await api<RepoInfo>(path);
  } catch (e) {
    if ((e as { status?: number }).status !== 404) throw e;
    main.append(h("h1", { text: "Not found" }), h("p", { text: `There's no repository ${repoPath}, or you can't see it.` }));
    return;
  }
  // (A renamed or moved repo found by its old path: its settings are at the new one)
  if (repo.path !== repoPath) {
    location.replace(`${repo.url}/-/settings`);
    return;
  }
  document.title = `Settings · ${repo.path} · SharedCopper`;
  const access = await api<Access>(`${path}/-/access`);
  const shareUrl = `${location.origin}${repo.url}`;
  const gitCloneUrl = `${location.origin}${repo.gitUrl}`;

  main.classList.remove("narrow");
  main.classList.add("wide");

  main.append(
    crumbs([
      { text: repo.org, href: `/${encodeURIComponent(repo.org)}` },
      ...(repo.folder ? repo.folder.split("/") : []).map((f, i, all) => ({ text: f, href: `/${encodePath([repo.org, ...all.slice(0, i + 1)].join("/"))}` })),
      { text: repo.slug, href: repo.url },
      { text: "Settings" },
    ]),
    h(
      "header",
      { className: "page-head" },
      h("h1", { text: "Repository settings" }),
      h(
        "div",
        { className: "page-head-actions" },
        copyAction(shareUrl, "Copy link", `Copy link to ${repo.name}`),
        repo.projects.length ? h("a", { className: "btn small", href: `${repo.url}/-/files`, text: "Files" }) : null,
        h("a", { className: "btn primary small", href: repo.url, text: "Open repository" }),
      ),
    ),
  );

  if (!access.admin) {
    main.append(
      card(
        "Settings",
        h("p", {
          text: access.signedIn
            ? `Only owners of ${repo.org} (or of a folder it's in) can change this repository's settings.`
            : "Sign in as an owner of its organization or folder to change this repository's settings.",
        }),
      ),
    );
    return;
  }

  const orgPage = await api<OrgPage>(`/api/orgs/${encodeURIComponent(repo.org)}`);
  const patch = (body: Record<string, unknown>) => api<RepoInfo>(path, { method: "PATCH", body });
  const hasSingleProject = repo.projects.length === 1;

  const navGroups: SettingsNavGroup[] = [
    {
      heading: "Repository",
      items: [
        { id: "general", label: "General", icon: "repo" },
        { id: "sharing", label: "Sharing & access", icon: "share" },
        ...(hasSingleProject
          ? [
              { id: "thumbnail", label: "Thumbnail", icon: "image" as const },
              { id: "mirror", label: "Git mirror", icon: "git" as const },
            ]
          : []),
        { id: "checks", label: "Automatic checks", icon: "rulesCheck" },
        { id: "agents", label: "AI agents", icon: "bot" },
      ],
    },
    {
      heading: "Lifecycle",
      items: [
        { id: "location", label: "Move & transfer", icon: "move" },
        { id: "danger", label: "Delete repository", icon: "trash", danger: true },
      ],
    },
  ];

  const shell = settingsShell(navGroups, { filterPlaceholder: "Filter repository settings…" });
  const content = shell.content;
  main.append(shell.el);

  // ---- General: name and description
  const name = field("Display name", { id: "repo-name", value: repo.name, maxlength: "200" });
  const description = field("Description", { id: "repo-description", value: repo.description ?? "", maxlength: "2000", placeholder: "Short summary of this hardware project" });
  const general = statusLine();
  content.append(
    sectionCard(
      {
        id: "general",
        title: "General",
        subtitle: "Display title and summary shown in repository lists and breadcrumbs.",
        icon: "repo",
        keywords: "name title description metadata",
      },
      h(
        "form",
        {
          className: "stack-form",
          onsubmit: async (e: Event) => {
            e.preventDefault();
            try {
              repo = await patch({ name: name.input.value.trim() || repo.slug, description: description.input.value.trim() || null });
              general.set("Saved.");
            } catch (err) {
              general.set(`Not saved: ${(err as Error).message}`, true);
            }
          },
        },
        name.el,
        description.el,
        h("button", { type: "submit", className: "primary", text: "Save" }),
      ),
      general.el,
    ),
  );

  // ---- Sharing & Access: share link, git URL, visibility, who has access
  const why = !orgPage.publicRepos
    ? "This server doesn't allow public repositories."
    : !orgPage.org.allowPublicRepos
      ? `${orgPage.org.name} doesn't allow public repositories.`
      : undefined;
  const whyNote = !why
    ? null
    : orgPage.publicRepos
      ? h("p", { className: "muted small" }, `${why} Its owners can change that in `, h("a", { href: `/${encodeURIComponent(repo.org)}#settings`, text: "its settings" }), ".")
      : h("p", { className: "muted small", text: why });
  const seen = statusLine();
  const effectivePublic = repo.visibility === "public" && !why;
  const visBadge = h("span", { className: `badge ${effectivePublic ? "public" : "private"}`, text: effectivePublic ? "Public" : "Private" });

  const vis = segmented<"private" | "public">(
    "Visibility",
    [
      { value: "private", label: "Private" },
      { value: "public", label: "Public", disabled: why },
    ],
    repo.visibility,
    async (v) => {
      seen.set("");
      try {
        repo = await patch({ visibility: v });
        const isPub = v === "public" && !why;
        visBadge.className = `badge ${isPub ? "public" : "private"}`;
        visBadge.textContent = isPub ? "Public" : "Private";
        seen.set(v === "public" ? "Public: anyone can read it, signed in or not." : `Private: only ${repo.org}'s members can read it.`);
      } catch (err) {
        vis.set(repo.visibility);
        seen.set(`Not changed: ${(err as Error).message}`, true);
      }
    },
  );

  const memberCount = orgPage.members?.length;
  const orgMembersHref = `/${encodeURIComponent(repo.org)}#members`;
  const folderHref = repo.folder ? `/${encodePath(`${repo.org}/${repo.folder}`)}#members` : null;

  content.append(
    sectionCard(
      {
        id: "sharing",
        title: "Sharing & access",
        subtitle: "Control who can open this repository, share direct links, or invite collaborators.",
        icon: "share",
        badge: visBadge,
        keywords: "share visibility public private access members invite link git clone url",
      },
      h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "Direct links" }),
        h(
          "div",
          { className: "share-links-grid" },
          h("div", { className: "share-link-row" }, h("span", { className: "share-link-label", text: "Project link" }), copyPill(shareUrl, "Copy project link")),
          h("div", { className: "share-link-row" }, h("span", { className: "share-link-label", text: "Git remote" }), copyPill(gitCloneUrl, "Copy Git clone URL")),
        ),
      ),
      h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "Visibility" }),
        vis.el,
        whyNote,
        repo.visibility === "public" && why ? h("p", { className: "muted small", text: "It's set to public, but only members can read it until public repositories are allowed again." }) : null,
        seen.el,
      ),
      h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "Collaborators" }),
        h(
          "div",
          { className: "access-summary" },
          h(
            "div",
            { className: "access-summary-text" },
            h(
              "div",
              { className: "access-summary-title" },
              icon(effectivePublic ? "globe" : "lock"),
              h("span", { text: repo.folder ? `Inherited from ${orgPage.org.name} and folder ${repo.folder}` : `Managed by ${orgPage.org.name}` }),
            ),
            h("span", {
              className: "muted small",
              text:
                memberCount !== undefined
                  ? `${memberCount} member${memberCount === 1 ? "" : "s"} in ${orgPage.org.name} have access according to their role (Viewer, Editor, or Owner).`
                  : `Members of ${orgPage.org.name} have access according to their role.`,
            }),
          ),
          h(
            "div",
            { className: "access-summary-actions" },
            h("a", { className: "btn small", href: orgMembersHref, text: "Manage members" }),
            folderHref ? h("a", { className: "btn quiet-btn small", href: folderHref, text: "Folder access" }) : null,
          ),
        ),
      ),
    ),
  );

  // ---- Thumbnail and mirror: the repo's one project's
  if (hasSingleProject) {
    await thumbnailCard(content, repo.projects[0].id);
    await mirrorCard(content, repo.projects[0].id);
  }

  // ---- Automatic checks
  const checked = statusLine();
  const checks = toggle("Check designs automatically", repo.settings.checks !== "off", async (on) => {
    checked.set("");
    try {
      await patch({ settings: { checks: on ? null : "off" } });
      checked.set("Saved.");
    } catch (e) {
      checks.set(!on);
      checked.set(`Not saved: ${(e as Error).message}`, true);
    }
  });
  content.append(
    sectionCard(
      {
        id: "checks",
        title: "Automatic checks",
        subtitle: "DRC and ERC on the server while people work.",
        icon: "rulesCheck",
        keywords: "drc erc rules check violations automatic",
      },
      checks.el,
      h("p", { className: "muted small", text: "Shortly after each change, the server runs DRC on the board and ERC on the schematic. Everyone who has the design open sees the results. Zones aren't refilled." }),
      checked.el,
    ),
  );

  // ---- AI Agents
  const review = agentReviewControl(
    repo.settings.agentReview === "review",
    repo.agentReviewInherited,
    async (on) => void (await patch({ settings: { agentReview: on ? "review" : null } })),
    "A change to this repository by an agent (over MCP, with an API token) or a plugin becomes a proposal that an editor accepts or rejects in the board editor.",
  );
  content.append(
    sectionCard(
      {
        id: "agents",
        title: "AI agents",
        subtitle: "Whether what agents and plugins change in this repository waits for review.",
        icon: "bot",
        badge: repo.settings.agentReview === "review" || repo.agentReviewInherited.length ? h("span", { className: "status-pill ok", text: "Review on" }) : null,
        keywords: "agent mcp proposal review ai automation",
      },
      review.el,
    ),
  );

  // ---- Move & transfer: rename slug, move folder, transfer org
  const slugField = field("URL name", { id: "repo-slug", value: repo.slug, maxlength: "39" });
  const renamed = statusLine();
  const folderField = field(`Folder in ${repo.org}`, { id: "repo-folder", value: repo.folder, maxlength: "400", placeholder: "(top level)" });
  const refiled = statusLine();
  const targets = me.orgs.filter((o) => o.slug !== repo.org && (o.role === "owner" || o.role === "editor"));
  let target = "";
  const moved = statusLine();
  const transfer = h("button", { type: "button", className: "danger-outline", id: "transfer", text: "Transfer…", disabled: true });
  const transferPrompt = () => {
    const to = targets.find((o) => o.slug === target);
    const editorThere = to?.role !== "owner";
    return (
      `Transfer ${repo.path} to ${target}? Members of ${target} will get access instead of ${repo.org}'s. Old links and Git remotes redirect to the new place.` +
      (editorThere ? ` You're an editor of ${target}, not an owner, so you won't be able to change these settings afterward.` : "")
    );
  };
  if (targets.length)
    confirmInline(transfer, {
      prompt: transferPrompt,
      confirm: "Transfer",
      run: async () => {
        const ownerThere = targets.find((o) => o.slug === target)?.role === "owner";
        repo = await patch({ org: target });
        location.href = ownerThere ? `${repo.url}/-/settings` : repo.url;
      },
    });

  // Quick-pick folder chips from the org's top-level folders (click fills #repo-folder)
  const folderPicks =
    orgPage.folders.length || repo.folder
      ? h(
          "div",
          { className: "quick-folder-picks" },
          h("span", { className: "muted small", text: "Quick pick:" }),
          h("button", { type: "button", className: "quick-pick-chip", text: "(top level)", onclick: () => (folderField.input.value = "") }),
          ...orgPage.folders.map((f) => h("button", { type: "button", className: "quick-pick-chip", text: f.path, onclick: () => (folderField.input.value = f.path) })),
        )
      : null;

  content.append(
    sectionCard(
      {
        id: "location",
        title: "Move & transfer",
        subtitle: "Rename this repository's URL, move it between folders, or transfer ownership to another organization.",
        icon: "move",
        keywords: "rename slug url folder move transfer organization redirect",
      },
      h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "URL name" }),
        h(
          "form",
          {
            className: "inline-form",
            onsubmit: async (e: Event) => {
              e.preventDefault();
              const to = slugField.input.value.trim();
              if (to === repo.slug) return;
              try {
                repo = await patch({ slug: to });
                location.href = `${repo.url}/-/settings`;
              } catch (err) {
                renamed.set(`Not renamed: ${(err as Error).message}`, true);
              }
            },
          },
          slugField.el,
          h("button", { type: "submit", id: "rename", text: "Rename" }),
        ),
        h("p", { className: "muted small", text: "Lowercase letters, digits, and hyphens. Old links and Git remotes keep working." }),
        renamed.el,
      ),
      h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "Folder" }),
        h(
          "form",
          {
            className: "inline-form",
            onsubmit: async (e: Event) => {
              e.preventDefault();
              const to = folderField.input.value.trim().replace(/^\/+|\/+$/g, "");
              if (to === repo.folder) return;
              try {
                repo = await patch({ folder: to });
                location.href = `${repo.url}/-/settings`;
              } catch (err) {
                refiled.set(`Not moved: ${(err as Error).message}`, true);
              }
            },
          },
          folderField.el,
          h("button", { type: "submit", id: "move-folder", text: "Move" }),
        ),
        folderPicks,
        h("p", { className: "muted small", text: `A folder's path in ${repo.org}, like customer/rev-b (you need to be an editor or owner there), or empty for its top level. Old links and Git remotes keep working.` }),
        refiled.el,
      ),
      h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "Transfer to another organization" }),
        targets.length ? h("p", { className: "muted small", text: "Move it to another organization you belong to. Its members get access instead of this one's." }) : null,
        targets.length
          ? h(
              "div",
              { className: "inline-form" },
              h(
                "div",
                { className: "field" },
                h("span", { text: "To" }),
                segmented(
                  "Transfer to",
                  targets.map((o) => ({ value: o.slug, label: o.personal ? `${o.slug} (you)` : o.slug })),
                  target,
                  (v) => {
                    target = v;
                    transfer.disabled = false;
                  },
                ).el,
              ),
              transfer,
            )
          : h("p", { className: "muted small", text: "You need to be an editor or owner of another organization to transfer this repository." }),
        moved.el,
      ),
    ),
  );

  // ---- Delete
  const del = h("button", { type: "button", className: "danger-outline", id: "delete-repo", text: "Delete this repository…" });
  confirmInline(del, {
    prompt: `Delete ${repo.path}? Its projects and boards go to the server's trash (an admin can restore them), and it's gone for everyone.`,
    confirm: `Delete ${repo.slug}`,
    run: async () => {
      await api(path, { method: "DELETE" });
      location.href = `/${encodePath(repo.folder ? `${repo.org}/${repo.folder}` : repo.org)}`;
    },
  });
  content.append(
    sectionCard(
      {
        id: "danger",
        title: "Delete repository",
        subtitle: "Move this repository, its projects, and its boards to the server's trash.",
        icon: "trash",
        danger: true,
        keywords: "delete remove trash danger",
      },
      h("p", { className: "muted", text: "Its projects and boards go to the server's trash, where a server admin can restore them if needed." }),
      del,
    ),
  );

  shell.observe();
}

/** What the project's thumbnail shows in the lists (server/src/thumbnails.ts): a kind, or an image uploaded. */
async function thumbnailCard(host: HTMLElement, project: string) {
  const base = `/api/projects/${encodeURIComponent(project)}/thumbnail`;
  let settings = await api<ThumbnailSettings>(`${base}/settings`);
  const status = statusLine();
  const preview = h("div", { className: "thumb-preview" });
  const hint = h("p", { className: "muted small" });
  const show = () => {
    forgetThumbnail(base);
    preview.replaceChildren(thumbnailTile(base, { projectChoice: true }));
    const needsBoard = /^(iso|pcb)-/.test(settings.kind);
    hint.textContent = THUMBNAIL_HINTS[settings.kind] + (needsBoard && !settings.board ? " This project has no PCB yet, so it shows Main part." : "");
  };
  const noImage = "Upload an image first.";
  const kinds = segmented<ThumbnailKind>(
    "Thumbnail",
    THUMBNAIL_KINDS.map((k) => ({ value: k, label: THUMBNAIL_LABELS[k], disabled: k === "image" && !settings.image ? noImage : undefined })),
    settings.kind,
    async (kind) => {
      try {
        settings = await api<ThumbnailSettings>(`${base}/settings`, { method: "PUT", body: { kind } });
        status.set(kind === "image" ? "Saved." : "Saved. Generating a new thumbnail can take a few seconds.");
        show();
      } catch (err) {
        kinds.set(settings.kind);
        status.set(`Not saved: ${(err as Error).message}`, true);
      }
    },
  );
  const picker = Object.assign(document.createElement("input"), { type: "file", hidden: true, accept: THUMBNAIL_IMAGE_TYPES.join(",") });
  const upload = h("button", { type: "button", text: "Upload image…", onclick: () => picker.click() });
  const remove = h("button", { type: "button", className: "link-btn danger", text: "Remove image" });
  const imageButtons = () => {
    upload.textContent = settings.image ? "Replace image…" : "Upload image…";
    remove.hidden = !settings.image;
    kinds.disable("image", settings.image ? undefined : noImage);
    kinds.set(settings.kind);
  };
  picker.addEventListener("change", async () => {
    const file = picker.files?.[0];
    picker.value = "";
    if (!file) return;
    if (file.size > THUMBNAIL_IMAGE_MAX_BYTES) return status.set(`Not uploaded: the image must be ${THUMBNAIL_IMAGE_MAX_BYTES / 1e6} MB or smaller.`, true);
    try {
      const r = await fetch(`${base}/image`, { method: "PUT", headers: { accept: "application/json", "content-type": file.type || "application/octet-stream" }, body: file });
      const body = (await r.json()) as ThumbnailSettings & { error?: string };
      if (!r.ok) throw new Error(body.error ?? `${r.status} ${r.statusText}`);
      settings = body;
      status.set("Image uploaded and selected.");
      imageButtons();
      show();
    } catch (err) {
      status.set(`Not uploaded: ${(err as Error).message}`, true);
    }
  });
  remove.addEventListener("click", async () => {
    try {
      const wasShown = settings.kind === "image";
      settings = await api<ThumbnailSettings>(`${base}/image`, { method: "DELETE" });
      status.set(wasShown ? "Image removed. Switched back to Automatic." : "Image removed.");
      imageButtons();
      show();
    } catch (err) {
      status.set(`Not removed: ${(err as Error).message}`, true);
    }
  });
  imageButtons();
  show();
  host.append(
    sectionCard(
      {
        id: "thumbnail",
        title: "Thumbnail",
        subtitle: "Preview shown for this project across repository lists. Signed-in users can override it in their own Settings.",
        icon: "image",
        keywords: "thumbnail preview image render isometric board",
      },
      h("div", { className: "thumb-setting" }, preview, h("div", { className: "stack-form" }, kinds.el, hint, h("div", { className: "inline-form thumb-image" }, upload, remove, picker))),
      status.el,
    ),
  );
}

/** A sync's results that need someone to act (server/src/git-mirror.ts). */
const PROBLEMS = new Set(["diverged", "blocked", "error"]);

/** The project's git mirror on GitHub (the server's GitHub App) or another host (a token): set, synced, removed. */
async function mirrorCard(host: HTMLElement, project: string) {
  const path = `/api/projects/${encodeURIComponent(project)}/mirror`;
  const body = h("div");
  const status = statusLine();
  host.append(
    sectionCard(
      {
        id: "mirror",
        title: "Git mirror",
        subtitle: "Keep a copy on GitHub or another Git host in sync: SharedCopper pushes commits there and imports commits pushed there.",
        icon: "git",
        keywords: "git mirror github sync remote branch",
      },
      body,
      status.el,
    ),
  );

  async function render() {
    let m: MirrorInfo | null = null;
    try {
      m = await api<MirrorInfo>(path);
    } catch (e) {
      if ((e as { status?: number }).status !== 404) throw e;
    }
    if (m) {
      const s = m.status;
      const sync = h("button", {
        type: "button",
        className: "quiet-btn",
        text: "Sync now",
        onclick: async () => {
          status.set("Syncing…");
          try {
            const r = await api<{ result: string; message: string }>(`${path}/sync`, { method: "POST" });
            status.set(r.message, PROBLEMS.has(r.result));
            await render();
          } catch (e) {
            status.set(`Didn't sync: ${(e as Error).message}`, true);
          }
        },
      });
      const remove = h("button", { type: "button", className: "link-btn danger", text: "Stop mirroring" });
      confirmInline(remove, {
        prompt: "Stop mirroring? Nothing is deleted on the other side.",
        confirm: "Stop mirroring",
        run: async () => {
          await api(path, { method: "DELETE" });
          await render();
        },
      });
      const bad = !!s && PROBLEMS.has(s.result);
      body.replaceChildren(
        h("p", {}, "Mirrored to ", h("a", { href: m.webUrl, target: "_blank", rel: "noopener", text: m.label }), ", branch ", h("code", { text: m.branch }), "."),
        h(
          "p",
          { className: `mirror-state small${bad ? " form-status error" : ""}` },
          h("span", { className: `state-dot${bad ? " bad" : s ? "" : " idle"}`, "aria-hidden": "true" }),
          s ? h("span", {}, `${s.message} `, time(s.at)) : "Not synced yet",
        ),
        h("div", { className: "inline-form" }, sync, remove),
      );
      return;
    }
    let kind: "github-app" | "token" = "github-app";
    const repoField = field("GitHub repository", { id: "mirror-repo", placeholder: "owner/name" });
    const urlField = field("Git URL", { id: "mirror-url", placeholder: "https://git.example.com/owner/name.git" });
    const tokenField = field("Token", { id: "mirror-token", className: "secret" });
    const userField = field("Username (if required)", { id: "mirror-user" });
    const branch = field("Branch", { id: "mirror-branch", value: "master" });
    const app = h(
      "div",
      {},
      repoField.el,
      h("p", { className: "muted small" }, "Requires push access to that repository and a linked GitHub account in ", h("a", { href: "/settings#security", text: "Settings" }), "."),
    );
    const tok = h("div", { hidden: true }, urlField.el, tokenField.el, userField.el, h("p", { className: "muted small", text: "The token is kept encrypted on the server and only used to push and fetch." }));
    const kinds = segmented<"github-app" | "token">(
      "Mirror with",
      [
        { value: "github-app", label: "GitHub" },
        { value: "token", label: "Another host (a token)" },
      ],
      kind,
      (v) => {
        kind = v;
        app.hidden = v !== "github-app";
        tok.hidden = v !== "token";
      },
    );
    body.replaceChildren(
      h(
        "form",
        {
          className: "stack-form",
          onsubmit: async (e: Event) => {
            e.preventDefault();
            const config =
              kind === "github-app"
                ? { kind, repo: repoField.input.value.trim(), branch: branch.input.value.trim() || undefined }
                : { kind, url: urlField.input.value.trim(), token: tokenField.input.value, username: userField.input.value.trim() || undefined, branch: branch.input.value.trim() || undefined };
            try {
              await api(path, { method: "PUT", body: config });
              status.set("Mirror saved. Starting the first sync…");
              await render();
            } catch (err) {
              status.set(`Not set: ${(err as Error).message}`, true);
            }
          },
        },
        kinds.el,
        app,
        tok,
        branch.el,
        h("button", { type: "submit", className: "primary", id: "set-mirror", text: "Set up mirror" }),
      ),
    );
  }
  await render();
}
