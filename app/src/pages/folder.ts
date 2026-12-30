// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /<org>/<folder path>: a folder (plans/orgs-and-folders.md). Rich header with breadcrumbs, folder icon, counts,
// and quick actions; sticky section jump tabs (Repositories, Subfolders, Shared access, Folder settings); folder
// members with avatars and role controls; rename/move/agent-review settings and danger zone.

import type { FolderEntry, FolderMember, FolderPage, Me, OrgRole } from "../account-types";
import { agentReviewControl } from "./agent-review";
import { icon } from "../icons";
import { canManageRepo, repoList } from "./repo-list";
import {
  api,
  avatarBadge,
  confirmInline,
  copyAction,
  crumbs,
  field,
  h,
  roleArticle,
  roleLabel,
  rowMain,
  sectionCard,
  sectionTabs,
  segmented,
  statusLine,
  time,
  toSlug,
  type SectionTabItem,
} from "./ui";

const ROLES: OrgRole[] = ["owner", "editor", "viewer"];
const roleOptions = () => ROLES.map((r) => ({ value: r, label: roleLabel[r] }));
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const canCreate = (role: OrgRole | null) => role === "owner" || role === "editor";
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** @a folders as a list of links to their pages. */
export function folderList(folders: FolderEntry[], empty: string | null) {
  const ul = h("ul", { className: "repo-list", "aria-label": "Folders" });
  for (const f of folders)
    ul.append(
      h(
        "li",
        { className: "repo folder-entry-row", "data-folder": f.path },
        icon("folder", "ic folder-entry-ic"),
        h("a", { className: "repo-name", href: f.url, text: `${f.slug}/` }),
        f.name !== f.slug ? h("span", { className: "muted", text: f.name }) : null,
      ),
    );
  if (!folders.length && empty) ul.append(h("li", { className: "empty", text: empty }));
  return ul;
}

/** A form that makes a folder in @a org (inside @a parent, a folder's path, or its top level), then opens it. */
export function newFolderForm(org: string, parent: string) {
  const name = field("Name", { id: "folder-name", maxlength: "100", placeholder: "e.g. Customer projects" });
  const slug = field("URL name", { id: "folder-slug", maxlength: "40", placeholder: "customer-projects" });
  const status = statusLine();
  let typed = false;
  name.input.addEventListener("input", () => {
    if (!typed) slug.input.value = toSlug(name.input.value);
  });
  slug.input.addEventListener("input", () => (typed = slug.input.value !== ""));
  const form = h(
    "form",
    {
      className: "inline-form",
      id: "new-folder",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        status.set("");
        if (!name.input.value.trim()) return status.set("Give the folder a name.", true);
        try {
          const made = await api<FolderEntry>(`/api/orgs/${encodeURIComponent(org)}/folders`, { body: { name: name.input.value, slug: slug.input.value || undefined, parent } });
          location.href = made.url;
        } catch (err) {
          status.set(`Not made: ${(err as Error).message}`, true);
        }
      },
    },
    name.el,
    slug.el,
    h("button", { type: "submit", className: "primary", text: "New folder" }),
  );
  return h("div", {}, form, status.el);
}

export async function folderPage(main: HTMLElement, me: Me, segs: string[]) {
  const apiPath = `/api/folders/${encodePath(segs.join("/"))}`;
  let page: FolderPage;
  try {
    page = await api<FolderPage>(apiPath);
  } catch (e) {
    if ((e as { status?: number }).status !== 404) throw e;
    document.title = "Not found · SharedCopper";
    const shown = segs.join("/");
    main.append(h("h1", { text: "Not found" }), h("p", { text: me.user ? `There's nothing at ${shown}, or you can't see it.` : `There's nothing at ${shown}, or you need to sign in to see it.` }));
    return;
  }
  const { org, folder, role } = page;
  const owner = role === "owner" || !!me.user?.admin;
  const here = `/api/folders/${encodePath(`${org.slug}/${folder.path}`)}`;
  const folderUrl = `${location.origin}${folder.url}`;
  const newRepoHref = `/new?org=${encodeURIComponent(org.slug)}&folder=${encodeURIComponent(folder.path)}`;
  document.title = `${folder.name} · ${org.name} · SharedCopper`;

  main.classList.remove("narrow");
  main.classList.add("wide");

  const metaLine = h(
    "div",
    { className: "entity-head-meta" },
    h("code", { text: `/${org.slug}/${folder.path}` }),
    h("span", { className: "sep", "aria-hidden": "true", text: "·" }),
    h("span", { text: plural(page.repos.length, "repository") }),
    page.folders.length ? h("span", { className: "sep", "aria-hidden": "true", text: "·" }) : null,
    page.folders.length ? h("span", { text: plural(page.folders.length, "subfolder") }) : null,
  );

  main.append(
    crumbs([{ text: org.slug, href: `/${encodeURIComponent(org.slug)}` }, ...page.crumbs.map((c) => ({ text: c.slug, href: c.url })), { text: folder.slug }]),
    h(
      "header",
      { className: "entity-head" },
      h(
        "div",
        { className: "entity-head-main" },
        h("span", { className: "folder-icon-lg", "aria-hidden": "true" }, icon("folder")),
        h(
          "div",
          { className: "entity-head-text" },
          h("div", { className: "entity-head-title" }, h("h1", { text: folder.name }), role ? h("span", { className: "badge public", text: roleLabel[role] }) : null),
          metaLine,
        ),
      ),
      h(
        "div",
        { className: "entity-head-actions" },
        copyAction(folderUrl, "Copy link", `Copy link to ${folder.name}`),
        canCreate(role) ? h("a", { className: "btn primary small", href: newRepoHref, text: "New repository" }) : null,
      ),
    ),
  );

  // ---- Sticky section jump tabs
  const tabsList: SectionTabItem[] = [
    { id: "repositories", label: "Repositories", icon: "repo", count: page.repos.length },
    { id: "subfolders", label: "Folders", icon: "folder", count: page.folders.length },
    ...(page.members ? [{ id: "members", label: "Shared access", icon: "share" as const, count: page.members.length }] : []),
    ...(owner ? [{ id: "folder-settings", label: "Settings", icon: "settings" as const }] : []),
  ];
  const tabs = sectionTabs(tabsList);
  main.append(tabs.el);

  // ---- Repositories
  main.append(
    sectionCard(
      {
        id: "repositories",
        title: "Repositories",
        icon: "repo",
        badge: h("span", { className: "badge", text: String(page.repos.length) }),
        action: canCreate(role) ? h("a", { className: "btn primary small", href: newRepoHref, text: "New repository" }) : null,
      },
      repoList(page.repos, role ? "No repositories in this folder yet." : "No repositories here you can see.", {
        showOrg: false,
        canManage: (r) => owner || canManageRepo(me, r),
      }),
    ),
  );

  // ---- Subfolders
  main.append(
    sectionCard(
      {
        id: "subfolders",
        title: "Folders",
        icon: "folder",
        badge: h("span", { className: "badge", text: String(page.folders.length) }),
      },
      folderList(page.folders, canCreate(role) ? null : "No folders here you can see."),
      canCreate(role) ? h("div", { className: "setting-block" }, h("h3", { text: "Create a subfolder" }), newFolderForm(org.slug, folder.path)) : null,
    ),
  );

  // ---- Shared access (folder's own members)
  if (page.members) {
    const status = statusLine();
    const list = h("ul", { className: "rows", id: "folder-members", "aria-label": "Folder members" });
    const member = (m: FolderMember) => {
      const self = m.userId === me.user?.id;
      const li = h(
        "li",
        { className: "row", "data-member": m.handle ?? m.userId },
        h(
          "div",
          { className: "row-leading" },
          avatarBadge(m.name, { size: "md", shape: "circle", seed: m.handle ?? m.userId }),
          rowMain(
            [m.handle ? h("a", { href: `/${m.handle}`, text: m.name }) : m.name, m.handle ? h("span", { className: "handle", text: `@${m.handle}` }) : null, self ? h("span", { className: "muted", text: " (you)" }) : null],
            [h("span", {}, "Member since ", time(m.since))],
          ),
        ),
      );
      const at = `${here}/-/members/${encodeURIComponent(m.handle ?? "")}`;
      const actions = h("div", { className: "row-actions" });
      if (owner && m.handle) {
        const roles = segmented(`${m.name}'s role`, roleOptions(), m.role, async (r) => {
          status.set("");
          try {
            await api(at, { method: "PUT", body: { role: r } });
            m.role = r;
            status.set(`${m.name} is now ${roleArticle(r)} here.`);
          } catch (e) {
            roles.set(m.role);
            status.set(`Not changed: ${(e as Error).message}`, true);
          }
        });
        actions.append(roles.el);
      } else {
        actions.append(h("span", { className: "badge", text: roleLabel[m.role] }));
      }
      if ((owner || self) && m.handle) {
        const remove = h("button", { type: "button", className: "link-btn danger", text: self ? "Leave" : "Remove", "aria-label": self ? `Leave ${folder.name}` : `Remove ${m.name}` });
        confirmInline(remove, {
          prompt: self ? `Leave ${folder.name}?` : `Remove ${m.name} from ${folder.name}?`,
          confirm: self ? "Leave" : `Remove ${m.name}`,
          run: async () => {
            await api(at, { method: "DELETE" });
            if (self) location.reload();
            else li.remove();
          },
        });
        actions.append(remove);
      }
      li.append(actions);
      return li;
    };
    const render = (members: FolderMember[]) => {
      list.replaceChildren(...members.map(member));
      if (!members.length) list.append(h("li", { className: "row muted", text: `No members of this folder alone: ${org.name}'s members have their roles here.` }));
    };
    render(page.members);

    let addForm: HTMLElement | null = null;
    if (owner) {
      const handle = field("Handle", { id: "folder-member-handle", maxlength: "40", placeholder: "e.g. alice" });
      let as: OrgRole = "viewer";
      const roles = segmented("Role", roleOptions(), as, (r) => (as = r));
      addForm = h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "Share this folder with someone" }),
        h(
          "form",
          {
            className: "inline-form",
            onsubmit: async (e: Event) => {
              e.preventDefault();
              status.set("");
              const who = handle.input.value.trim().replace(/^@/, "");
              if (!who) return status.set("Type their handle.", true);
              try {
                const r = await api<{ members: FolderMember[] }>(`${here}/-/members/${encodeURIComponent(who)}`, { method: "PUT", body: { role: as } });
                handle.input.value = "";
                render(r.members);
                status.set(`Added ${who} as ${roleArticle(as)}.`);
              } catch (err) {
                status.set(`Not added: ${(err as Error).message}`, true);
              }
            },
          },
          handle.el,
          h("div", { className: "field" }, h("span", { text: "Role" }), roles.el),
          h("button", { type: "submit", className: "primary", id: "add-folder-member", text: "Add" }),
        ),
      );
    }

    main.append(
      sectionCard(
        {
          id: "members",
          title: "Members of this folder",
          subtitle: `Grant access to everything inside ${folder.name} without adding someone to all of ${org.name}.`,
          icon: "share",
          badge: h("span", { className: "badge", text: plural(page.members.length, "member") }),
          action: h("a", { className: "btn quiet-btn small", href: `/${encodeURIComponent(org.slug)}#people`, text: `${org.name} members` }),
        },
        h("p", { className: "muted small", text: `A role here reaches every folder and repository inside it, and only adds to what someone's role in ${org.name} already gives them. They don't need to be in ${org.name}.` }),
        list,
        addForm,
        status.el,
      ),
    );
  }

  // ---- Owners: rename, move, agent review, delete
  if (owner) {
    const name = field("Display name", { id: "folder-display-name", value: folder.name, maxlength: "100" });
    const slug = field("URL name", { id: "folder-url-name", value: folder.slug, maxlength: "40" });
    const parent = field("Inside folder (its path; empty for the organization's top level)", { id: "folder-parent", value: page.crumbs.at(-1)?.path ?? "", maxlength: "400" });
    const saved = statusLine();
    const save = h(
      "form",
      {
        className: "stack-form",
        onsubmit: async (e: Event) => {
          e.preventDefault();
          saved.set("");
          const body: Record<string, string> = {};
          if (name.input.value.trim() !== folder.name) body.name = name.input.value.trim();
          if (slug.input.value.trim() !== folder.slug) body.slug = slug.input.value.trim();
          if (parent.input.value.trim().replace(/^\/+|\/+$/g, "") !== (page.crumbs.at(-1)?.path ?? "")) body.parent = parent.input.value.trim().replace(/^\/+|\/+$/g, "");
          if (!Object.keys(body).length) return saved.set("Nothing changed.");
          try {
            const now = await api<FolderPage>(here, { method: "PATCH", body });
            if (now.folder.url !== folder.url) location.href = now.folder.url;
            else saved.set("Saved.");
          } catch (err) {
            saved.set(`Not saved: ${(err as Error).message}`, true);
          }
        },
      },
      name.el,
      slug.el,
      parent.el,
      h("p", { className: "muted small", text: "Renaming or moving it changes the address of everything inside it; the old links and Git remotes redirect." }),
      h("button", { type: "submit", className: "primary", text: "Save" }),
      saved.el,
    );
    const del = h("button", { type: "button", className: "danger-outline", id: "delete-folder", text: "Delete this folder…" });
    confirmInline(del, {
      prompt: `Delete ${org.slug}/${folder.path}?`,
      confirm: `Delete ${folder.slug}`,
      run: async () => {
        await api(here, { method: "DELETE" });
        location.href = page.crumbs.at(-1)?.url ?? `/${encodeURIComponent(org.slug)}`;
      },
    });
    const review = agentReviewControl(
      folder.settings.agentReview === "review",
      page.agentReviewInherited,
      async (on) => void (await api<FolderPage>(here, { method: "PATCH", body: { settings: { agentReview: on ? "review" : null } } })),
      "A change to any repository in this folder by an agent (over MCP, with an API token) or a plugin becomes a proposal that an editor accepts or rejects in the board editor.",
    );
    main.append(
      sectionCard(
        {
          id: "folder-settings",
          title: "Folder settings",
          subtitle: "Rename or move this folder, and configure AI agent review for repositories inside it.",
          icon: "settings",
        },
        h("div", { className: "setting-block" }, h("h3", { text: "Name & location" }), save),
        h("div", { className: "setting-block" }, h("h3", { text: "AI agents" }), review.el),
      ),
      sectionCard(
        {
          id: "folder-danger",
          title: "Delete folder",
          subtitle: "Remove this folder once it no longer contains any subfolders or repositories.",
          icon: "trash",
          danger: true,
        },
        h("p", { className: "muted", text: "Only an empty folder can be deleted: move or delete the folders and repositories in it first." }),
        del,
      ),
    );
  }

  tabs.observe();
}
