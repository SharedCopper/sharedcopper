// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /<org>/<folder path>: a folder (plans/orgs-and-folders.md). What's in it the viewer can see: its folders and
// repos; for who has a role there, its own members (people given a role in this folder alone, which reaches
// everything inside it); for its owners (of it, a folder above it, or its org), adding and removing those members,
// renaming or moving it (its old paths redirect), and deleting it once it's empty. GET /api/folders/<org>/<path>
// says what the viewer may see; the changes go to the same path (PATCH, DELETE, /-/members/<handle>).
//
// The org's page (org.ts) shows its top-level folders with folderList and newFolderForm from here.

import type { FolderEntry, FolderMember, FolderPage, Me, OrgRole } from "../account-types";
import { agentReviewControl } from "./agent-review";
import { repoList } from "./repo-list";
import { api, card, cardWithAction, confirmInline, crumbs, field, h, roleArticle, roleLabel, rowMain, segmented, statusLine, time, toSlug } from "./ui";

const ROLES: OrgRole[] = ["owner", "editor", "viewer"];
const roleOptions = () => ROLES.map((r) => ({ value: r, label: roleLabel[r] }));
const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const canCreate = (role: OrgRole | null) => role === "owner" || role === "editor";

/** @a folders as a list of links to their pages. */
export function folderList(folders: FolderEntry[], empty: string | null) {
  const ul = h("ul", { className: "repo-list", "aria-label": "Folders" });
  for (const f of folders)
    ul.append(
      h(
        "li",
        { className: "repo", "data-folder": f.path },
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
  // (The URL name follows the name until it's typed in)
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
  document.title = `${folder.name} · ${org.name} · SharedCopper`;
  main.append(
    crumbs([{ text: org.slug, href: `/${encodeURIComponent(org.slug)}` }, ...page.crumbs.map((c) => ({ text: c.slug, href: c.url })), { text: folder.slug }]),
    h("header", { className: "page-head" }, h("h1", { text: folder.name }), h("span", { className: "muted", text: `${org.slug}/${folder.path}` })),
  );

  // ---- What's in it
  main.append(
    card("Folders", folderList(page.folders, canCreate(role) ? null : "No folders here you can see."), canCreate(role) ? newFolderForm(org.slug, folder.path) : null),
    cardWithAction(
      "Repositories",
      canCreate(role) ? h("a", { className: "btn primary small", href: `/new?org=${encodeURIComponent(org.slug)}&folder=${encodeURIComponent(folder.path)}`, text: "New repository" }) : null,
      repoList(page.repos, role ? "No repositories in this folder yet." : "No repositories here you can see.", false),
    ),
  );

  // ---- Its own members
  if (page.members) {
    const status = statusLine();
    const list = h("ul", { className: "rows", id: "folder-members", "aria-label": "Folder members" });
    const member = (m: FolderMember) => {
      const self = m.userId === me.user?.id;
      const li = h(
        "li",
        { className: "row", "data-member": m.handle ?? m.userId },
        rowMain(
          [m.handle ? h("a", { href: `/${m.handle}`, text: m.name }) : m.name, m.handle ? h("span", { className: "handle", text: m.handle }) : null, self ? h("span", { className: "muted", text: " (you)" }) : null],
          [h("span", {}, "Member since ", time(m.since))],
        ),
      );
      const at = `${here}/-/members/${encodeURIComponent(m.handle ?? "")}`;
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
        li.append(roles.el);
      } else li.append(h("span", { className: "badge", text: roleLabel[m.role] }));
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
        li.append(remove);
      }
      return li;
    };
    const render = (members: FolderMember[]) => {
      list.replaceChildren(...members.map(member));
      if (!members.length) list.append(h("li", { className: "row muted", text: `No members of this folder alone: ${org.name}'s members have their roles here.` }));
    };
    render(page.members);
    const parts: (HTMLElement | null)[] = [
      h("p", { className: "muted small", text: `A role here reaches every folder and repository inside it, and only adds to what someone's role in ${org.name} already gives them. They don't need to be in ${org.name}.` }),
      list,
    ];
    if (owner) {
      const handle = field("Handle", { id: "folder-member-handle", maxlength: "40", placeholder: "e.g. alice" });
      let as: OrgRole = "viewer";
      const roles = segmented("Role", roleOptions(), as, (r) => (as = r));
      parts.push(
        h(
          "form",
          {
            className: "inline-form",
            onsubmit: async (e: Event) => {
              e.preventDefault();
              status.set("");
              const who = handle.input.value.trim();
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
    main.append(card("Members of this folder", ...parts, status.el));
  }

  // ---- Owners: rename, move, delete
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
      "An agent's change (over MCP, with an API token) to any repository in this folder becomes a proposal that an editor accepts or rejects in the board editor.",
    );
    main.append(
      card("Folder settings", save, review.el),
      h("section", { className: "card danger-zone" }, h("h2", { text: "Delete" }), h("p", { className: "muted", text: "Only an empty folder can be deleted: move or delete the folders and repositories in it first." }), del),
    );
  }
}
