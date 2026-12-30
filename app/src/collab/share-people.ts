// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Who a project is shared with, in the Share dialog (share-dialog.ts; server/src/repo-share.ts): for its owners, the
// people on this project alone, adding someone by handle (here, or to the whole organization), and invite links; for one
// of those people, their role and leaving.

import type { OrgPage, OrgRole, RepoShare, SignInMethods } from "../account-types";
import type { RepoInfo } from "../repo-urls";
import { api, confirmInline, h, time } from "../pages/ui";
import { Segmented } from "./controls";

type RepoRole = "viewer" | "editor";
type Days = "1" | "7" | "30" | "never";
type Uses = "1" | "5" | "25" | "any";

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
const shareApi = (repo: RepoInfo, path: string) => `/api/repos/${encodePath(repo.path)}/-/${path}`;
const roleName = (role: OrgRole) => role[0].toUpperCase() + role.slice(1);

export const loadShare = (repo: RepoInfo) => api<RepoShare>(shareApi(repo, "members"));

const title = (text: string) => h("h4", { className: "share-section-title", text });

function statusLine() {
  const el = h("div", { className: "share-status", role: "status" });
  return {
    el,
    set(text: string, error = false) {
      el.textContent = text;
      el.classList.toggle("error", error);
      if (text) el.scrollIntoView({ block: "nearest" });
    },
  };
}

/** A role control: Viewer or Editor, and Owner with @a owner. */
function roles<R extends OrgRole>(label: string, value: R, owner: boolean, change: (r: R) => void) {
  const options: [OrgRole, string][] = [["viewer", "Viewer"], ["editor", "Editor"], ...(owner ? [["owner", "Owner"] as [OrgRole, string]] : [])];
  return new Segmented<R>(label, options as [R, string][], value, change);
}

/** What its owners have: the people on this project, adding one, and its invite links. */
export function peopleSections(repo: RepoInfo, orgPage: OrgPage | null, first: RepoShare, copyRow: (label: string, value: string, aria: string) => HTMLElement, signup?: SignInMethods["signup"]): HTMLElement[] {
  let share = first;
  const people = h("ul", { className: "share-list" });
  const status = statusLine();
  const links = h("ul", { className: "share-list" });

  const showPeople = () => {
    people.replaceChildren(
      ...share.members.map((m) => {
        const who = m.handle ?? m.name;
        const role: Segmented<RepoRole> = roles(`${m.name}'s role`, m.role, false, async (r) => {
          status.set("Saving…");
          try {
            share = await api<RepoShare>(shareApi(repo, `members/${encodeURIComponent(who)}`), { method: "PUT", body: { role: r } });
            m.role = r;
            status.set(`${m.name} is ${r === "editor" ? "an editor" : "a viewer"} now.`);
          } catch (e) {
            role.set(m.role);
            status.set(`Role not changed: ${(e as Error).message}`, true);
          }
        });
        const remove = confirmInline(h("button", { type: "button", text: "Remove", "aria-label": `Remove ${m.name}` }), {
          prompt: `Remove ${m.name} from this project?`,
          confirm: "Remove",
          run: async () => {
            share = await api<RepoShare>(shareApi(repo, `members/${encodeURIComponent(who)}`), { method: "DELETE" });
            showPeople();
            status.set(`Removed ${m.name}.`);
            handle.focus();
          },
        });
        return h("li", { "data-handle": m.handle }, h("span", { className: "share-who" }, h("strong", { text: m.name.replace(/ /g, "\u00a0") }), m.handle ? h("span", { className: "share-note", text: `@${m.handle}` }) : null), h("span", { className: "share-row-end" }, role.el, remove));
      }),
    );
    people.hidden = !share.members.length;
  };

  // ---- Adding someone
  // (An organization's owner can add them to all of it instead)
  const intoOrg = orgPage?.role === "owner";
  let scope: "project" | "org" = "project";
  let role: OrgRole = "viewer";
  let roleControl = roles<OrgRole>("Role", role, false, (r) => (role = r));
  const handle = h("input", { type: "text", placeholder: "Handle (such as alice)", maxlength: "40", spellcheck: "false", autocomplete: "off", "aria-label": "Handle of the person to add" });
  const scopeControl = new Segmented<"project" | "org">(
    "What they can open",
    [
      ["project", "This project"],
      ["org", `All of ${orgPage?.org.name ?? repo.org}`],
    ],
    scope,
    (s) => {
      scope = s;
      scopeNote.textContent = scopeSays();
      if (scope === "project" && role === "owner") role = "editor";
      const next = roles<OrgRole>("Role", role, scope === "org", (r) => (role = r));
      roleControl.el.replaceWith(next.el);
      roleControl = next;
      add.textContent = scope === "org" ? "Invite" : "Add";
    },
  );
  const scopeSays = () => (scope === "org" ? `Invites them to everything in ${orgPage!.org.name}. They accept on their home page.` : "Added right away. They see only this project.");
  const scopeNote = h("p", { className: "share-note", text: scopeSays() });
  const add = h("button", { type: "submit", className: "primary-btn", text: "Add" });
  const addForm = h(
    "form",
    {
      className: "share-add",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        const who = handle.value.trim().replace(/^@/, "");
        if (!who) return status.set("Type the person's handle.", true), handle.focus();
        add.disabled = true;
        status.set(scope === "org" ? "Sending the invitation…" : "Adding…");
        try {
          if (scope === "org") {
            await api(`/api/orgs/${encodeURIComponent(repo.org)}/invitations`, { body: { handle: who, role } });
            status.set(`Invited @${who} as ${role} of ${orgPage!.org.name}. They can accept on their home page or in Settings.`);
          } else {
            share = await api<RepoShare>(shareApi(repo, `members/${encodeURIComponent(who)}`), { method: "PUT", body: { role } });
            showPeople();
            status.set(`Added @${who} as ${role}. The project is on their home page now.`);
          }
          handle.value = "";
        } catch (err) {
          status.set(`${scope === "org" ? "Not invited" : "Not added"}: ${(err as Error).message}`, true);
        } finally {
          add.disabled = false;
          handle.focus();
        }
      },
    },
    h("div", { className: "share-invite-row" }, handle, roleControl.el, add),
    intoOrg ? h("div", { className: "share-choice" }, h("span", { className: "share-vis-label", text: "They can open" }), scopeControl.el) : null,
    scopeNote,
  );

  // ---- Invite links
  const linkStatus = statusLine();
  const made = h("div", { className: "share-made", hidden: true });
  const showLinks = () => {
    links.replaceChildren(
      ...share.links.map((l) => {
        const used = l.maxUses === null ? `${l.uses} joined` : `${l.uses} of ${l.maxUses} joined`;
        const until = l.maxUses !== null && l.uses >= l.maxUses ? ["used up"] : l.expiresAt === null ? ["doesn't expire"] : [l.expiresAt > Date.now() ? "expires " : "expired ", time(l.expiresAt)];
        const act = l.open ? "Revoke" : "Remove";
        const drop = async () => {
          share = await api<RepoShare>(shareApi(repo, `links/${encodeURIComponent(l.id)}`), { method: "DELETE" });
          if (made.dataset.link === l.id) made.hidden = true;
          showLinks();
          linkStatus.set(l.open ? "Link revoked. People who already joined keep their access." : "Link removed.");
          create.focus();
        };
        const button = h("button", { type: "button", text: act, "aria-label": `${act} the ${l.role} link, ${used}` });
        // (Nothing is lost with a dead one)
        if (l.open) confirmInline(button, { prompt: "Revoke this link? Nobody else can join with it.", confirm: "Revoke", run: drop });
        else {
          button.addEventListener("click", () => {
            button.disabled = true;
            drop().catch((e: Error) => {
              button.disabled = false;
              linkStatus.set(`Not removed: ${e.message}`, true);
            });
          });
        }
        return h("li", { "data-link": l.id, className: l.open ? "" : "off" }, h("span", { className: "share-who" }, h("strong", { text: `${roleName(l.role)} link` }), h("span", { className: "share-note" }, `${used} · `, ...until)), h("span", { className: "share-row-end" }, button));
      }),
    );
    links.hidden = !share.links.length;
  };
  let linkRole: RepoRole = "viewer";
  let days: Days = "7";
  let uses: Uses = "any";
  const choice = (label: string, control: { el: HTMLElement }) => h("div", { className: "share-choice" }, h("span", { className: "share-vis-label", text: label }), control.el);
  const create = h("button", {
    type: "button",
    className: "primary-btn",
    text: "Create Link",
    onclick: async () => {
      create.disabled = true;
      linkStatus.set("Creating the link…");
      try {
        const r = await api<RepoShare & { link: string; path: string }>(shareApi(repo, "links"), { body: { role: linkRole, days: days === "never" ? null : Number(days), maxUses: uses === "any" ? null : Number(uses) } });
        share = r;
        made.dataset.link = r.link;
        const row = copyRow("New link", `${location.origin}${r.path}`, "Copy the invite link");
        made.replaceChildren(row);
        made.hidden = false;
        showLinks();
        linkStatus.set("Link created. Copy it now: it isn't shown again.");
        row.querySelector("button")!.focus();
      } catch (e) {
        linkStatus.set(`Link not created: ${(e as Error).message}`, true);
      } finally {
        create.disabled = false;
      }
    },
  });

  showPeople();
  showLinks();
  return [
    h("div", { className: "share-section", id: "share-people" }, title("People on this project"), people, addForm, status.el),
    h(
      "div",
      { className: "share-section", id: "share-links" },
      title("Invite links"),
      h("p", { className: "share-note", text: `Anyone with a SharedCopper account who opens a link can join this project, and nothing else.${signup === "invite" ? " Someone new needs a sign-up invite from a server admin first." : ""}` }),
      links,
      choice("Role", roles<RepoRole>("The link's role", linkRole, false, (r) => (linkRole = r))),
      choice(
        "Expires",
        new Segmented<Days>("When the link expires", [["1", "1 day"], ["7", "7 days"], ["30", "30 days"], ["never", "Never"]], days, (v) => (days = v)),
      ),
      choice(
        "Max people",
        new Segmented<Uses>("How many people can join with it", [["1", "1"], ["5", "5"], ["25", "25"], ["any", "No limit"]], uses, (v) => (uses = v)),
      ),
      h("div", { className: "share-create" }, create),
      made,
      linkStatus.el,
    ),
  ];
}

/** What one of the project's own members has: their role there, and leaving. */
export function membershipSection(repo: RepoInfo, role: RepoRole, me: string): HTMLElement {
  return h(
    "div",
    { className: "share-section", id: "share-mine" },
    title("Your access"),
    h(
      "div",
      { className: "share-people-bar" },
      h("span", { className: "share-note", text: `This project is shared with you as ${role === "editor" ? "an editor" : "a viewer"}.` }),
      confirmInline(h("button", { type: "button", text: "Leave" }), {
        prompt: repo.visibility === "public" ? "Leave this project?" : "Leave this project? You'll need a new invitation to come back.",
        confirm: "Leave",
        run: async () => {
          await api(shareApi(repo, `members/${encodeURIComponent(me)}`), { method: "DELETE" });
          location.assign("/");
        },
      }),
    ),
  );
}
