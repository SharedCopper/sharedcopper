// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /<repo path>/-/settings: a repo's settings, for its owners (of its org or a folder it's in; GET
// /api/repos/<repo path>/-/access says who may change them; everyone else sees why not). Its name and
// description; its visibility, within what the server and its org allow; its URL name (a rename), its folder (a
// move) and its org (a transfer): the old URLs redirect; its git
// mirror and its thumbnail in the lists (the repo's one KiCad project's: /api/projects/<id>/mirror and
// /api/projects/<id>/thumbnail/...); and deleting it to the server's trash.

import type { Me, OrgPage } from "../account-types";
import type { RepoInfo } from "../repo-urls";
import { forgetThumbnail, thumbnailTile } from "../thumbnail";
import { THUMBNAIL_HINTS, THUMBNAIL_IMAGE_MAX_BYTES, THUMBNAIL_IMAGE_TYPES, THUMBNAIL_KINDS, THUMBNAIL_LABELS, type ThumbnailKind, type ThumbnailSettings } from "../thumbnail-kinds";
import { agentReviewControl } from "./agent-review";
import { api, card, confirmInline, crumbs, field, h, segmented, statusLine, time } from "./ui";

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
  main.append(
    crumbs([
      { text: repo.org, href: `/${encodeURIComponent(repo.org)}` },
      ...(repo.folder ? repo.folder.split("/") : []).map((f, i, all) => ({ text: f, href: `/${encodePath([repo.org, ...all.slice(0, i + 1)].join("/"))}` })),
      { text: repo.slug, href: repo.url },
      { text: "Settings" },
    ]),
    h("header", { className: "page-head" }, h("h1", { text: "Repository settings" }), h("div", { className: "page-head-actions" }, h("a", { className: "btn", href: repo.url, text: "Open the repository" }))),
  );
  if (!access.admin) {
    main.append(card("Settings", h("p", { text: access.signedIn ? `Only owners of ${repo.org} (or of a folder it's in) can change this repository's settings.` : "Sign in as an owner of its organization or folder to change this repository's settings." })));
    return;
  }
  const orgPage = await api<OrgPage>(`/api/orgs/${encodeURIComponent(repo.org)}`);
  const patch = (body: Record<string, unknown>) => api<RepoInfo>(path, { method: "PATCH", body });

  // ---- General: name and description
  const name = field("Display name", { id: "repo-name", value: repo.name, maxlength: "200" });
  const description = field("Description", { id: "repo-description", value: repo.description ?? "", maxlength: "2000" });
  const general = statusLine();
  main.append(
    card(
      "General",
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

  // ---- Visibility: public needs the server and the org to allow it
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
        seen.set(v === "public" ? "Public: anyone can read it, signed in or not." : `Private: only ${repo.org}'s members can read it.`);
      } catch (err) {
        vis.set(repo.visibility);
        seen.set(`Not changed: ${(err as Error).message}`, true);
      }
    },
  );
  const review = agentReviewControl(
    repo.settings.agentReview === "review",
    repo.agentReviewInherited,
    async (on) => void (await patch({ settings: { agentReview: on ? "review" : null } })),
    "An agent's change (over MCP, with an API token) to this repository becomes a proposal that an editor accepts or rejects in the board editor.",
  );
  main.append(card("Agents", review.el));
  main.append(
    card(
      "Visibility",
      vis.el,
      whyNote,
      repo.visibility === "public" && why ? h("p", { className: "muted small", text: "It's set to public, but only members can read it until public repositories are allowed again." }) : null,
      seen.el,
    ),
  );

  // ---- Rename and transfer: the old URLs (pages and git) keep redirecting
  const slugField = field("URL name", { id: "repo-slug", value: repo.slug, maxlength: "39" });
  const renamed = statusLine();
  const folderField = field(`Folder in ${repo.org}`, { id: "repo-folder", value: repo.folder, maxlength: "400", placeholder: "(top level)" });
  const refiled = statusLine();
  const targets = me.orgs.filter((o) => o.slug !== repo.org && (o.role === "owner" || o.role === "editor"));
  // (No destination until one is picked: a transfer is never one click away from a default)
  let target = "";
  const moved = statusLine();
  const transfer = h("button", { type: "button", className: "danger-outline", id: "transfer", text: "Transfer…", disabled: true });
  // (It names the destination chosen beside the button, so it's built on each press)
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
  main.append(
    card(
      "Repository URL and organization",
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
      h("p", { className: "muted small", text: `A folder's path in ${repo.org}, like customer/rev-b (you need to be an editor or owner there), or empty for its top level. Old links and Git remotes keep working.` }),
      refiled.el,
      h("h3", { text: "Transfer" }),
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
        : h("p", { className: "muted", text: "You need to be an editor or owner of another organization to transfer this repository." }),
      moved.el,
    ),
  );

  // ---- Thumbnail and mirror: the repo's one project's
  if (repo.projects.length === 1) {
    await thumbnailCard(main, repo.projects[0].id);
    await mirrorCard(main, repo.projects[0].id);
  }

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
  main.append(h("section", { className: "card danger-zone" }, h("h2", { text: "Delete" }), h("p", { className: "muted", text: "Its projects and boards go to the server's trash, where an admin can restore them." }), del));
}

/** What the project's thumbnail shows in the lists (server/src/thumbnails.ts): a kind, or an image uploaded. */
async function thumbnailCard(main: HTMLElement, project: string) {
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
  // The image: a file picker behind a button, and a way to remove it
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
  main.append(
    card(
      "Thumbnail",
      h("p", { className: "muted", text: "Choose this project's thumbnail for project lists. Signed-in users can override it in their own Settings." }),
      h("div", { className: "thumb-setting" }, preview, h("div", { className: "stack-form" }, kinds.el, hint, h("div", { className: "inline-form thumb-image" }, upload, remove, picker))),
      status.el,
    ),
  );
}

/** A sync's results that need someone to act (server/src/git-mirror.ts). */
const PROBLEMS = new Set(["diverged", "blocked", "error"]);

/** The project's git mirror on GitHub (the server's GitHub App) or another host (a token): set, synced, removed. */
async function mirrorCard(main: HTMLElement, project: string) {
  const path = `/api/projects/${encodeURIComponent(project)}/mirror`;
  const body = h("div");
  const status = statusLine();
  main.append(card("Mirror", h("p", { className: "muted", text: "Keep a copy on GitHub or another Git host in sync: SharedCopper pushes its commits there and imports commits pushed there." }), body, status.el));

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
    // (A text field: an access token pasted once, not a password, and the pages have no password fields)
    const tokenField = field("Token", { id: "mirror-token", className: "secret" });
    const userField = field("Username (if required)", { id: "mirror-user" });
    const branch = field("Branch", { id: "mirror-branch", value: "master" });
    const app = h(
      "div",
      {},
      repoField.el,
      h("p", { className: "muted small" }, "Requires push access to that repository and a linked GitHub account in ", h("a", { href: "/settings", text: "Settings" }), "."),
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
