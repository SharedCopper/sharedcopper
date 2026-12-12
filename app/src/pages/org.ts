// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /<org>: an organization (a user's personal one is their handle's page). Its folders (folder.ts) and the repos at
// its top level the viewer can read; for its
// members, who is in it with which role; for its owners, changing roles, removing members, inviting people by
// handle (they accept on their home page), and the org's settings: whether its repos may be public, and what a
// new repo starts as; for its members (and server admins), what it uses of its quotas (usage.ts); for its owners and server admins, its names
// (an owner asks for another, a server admin approves it: names-admin.ts). GET /api/orgs/<org> says what the viewer may see; the changes go through better-auth's
// organization endpoints (and POST /api/orgs/<org>/invitations, which finds the person by handle).

import type { Me, OrgMember, OrgPage, OrgRole } from "../account-types";
import { agentReviewControl } from "./agent-review";
import { authClient } from "./auth-client";
import { folderList, newFolderForm } from "./folder";
import { repoList } from "./repo-list";
import { usageCard } from "./usage";
import { api, card, cardWithAction, confirmInline, field, h, roleArticle, roleLabel, rowMain, segmented, statusLine, time, toggle, unwrap } from "./ui";

const ROLES: OrgRole[] = ["owner", "editor", "viewer"];
const roleOptions = () => ROLES.map((r) => ({ value: r, label: roleLabel[r] }));

export async function orgPage(main: HTMLElement, me: Me, slug: string) {
  let page: OrgPage;
  try {
    page = await api<OrgPage>(`/api/orgs/${encodeURIComponent(slug)}`);
  } catch (e) {
    if ((e as { status?: number }).status !== 404) throw e;
    document.title = "Not found · SharedCopper";
    main.append(h("h1", { text: "Not found" }), h("p", { text: me.user ? `There's no organization ${slug}, or you can't see it.` : `There's no organization ${slug}, or you need to sign in to see it.` }));
    return;
  }
  const { org, role } = page;
  const owner = role === "owner";
  // Asked by an alias: the address says the main name
  if (org.slug !== slug) history.replaceState(history.state, "", `/${encodeURIComponent(org.slug)}${location.search}${location.hash}`);
  document.title = `${org.name} · SharedCopper`;
  main.append(
    h(
      "header",
      { className: "page-head" },
      h("h1", { text: org.name }),
      h("span", { className: "muted", text: org.slug }),
      org.personal ? h("span", { className: "badge", text: "Personal" }) : null,
      org.aliases.length ? h("span", { className: "muted small", id: "aliases", text: `also ${org.aliases.join(", ")}` }) : null,
    ),
  );

  // ---- Folders and repos
  const canCreate = role === "owner" || role === "editor";
  if (page.folders.length || canCreate)
    main.append(card("Folders", folderList(page.folders, canCreate ? null : "No folders you can see."), canCreate ? newFolderForm(org.slug, "") : null));
  main.append(
    cardWithAction(
      "Repositories",
      canCreate ? h("a", { className: "btn primary small", href: `/new?org=${encodeURIComponent(org.slug)}`, text: "New repository" }) : null,
      repoList(page.repos, role ? "No repositories yet." : "No repositories you can see.", false),
    ),
  );

  // ---- Usage (members, server admins)
  if (role || me.user?.admin)
    main.append(
      usageCard(
        org.slug,
        org.personal
          ? `What ${org.name}'s repos use on this server. Reaching a limit never deletes or locks anything, and downloads always work.`
          : `Shared by all of ${org.name}'s repos and members. Reaching a limit never deletes or locks anything, and downloads always work.`,
      ),
    );

  // ---- Members
  if (page.members) {
    const status = statusLine();
    const list = h("ul", { className: "rows", id: "members", "aria-label": "Members" });
    const owners = page.members.filter((m) => m.role === "owner").length;
    const member = (m: OrgMember) => {
      const self = m.userId === me.user?.id;
      const lastOwner = m.role === "owner" && owners <= 1;
      const who = rowMain(
        [m.handle ? h("a", { href: `/${m.handle}`, text: m.name }) : m.name, m.handle ? h("span", { className: "handle", text: m.handle }) : null, self ? h("span", { className: "muted", text: " (you)" }) : null],
        [h("span", {}, "Member since ", time(m.since))],
      );
      const li = h("li", { className: "row", "data-member": m.handle ?? m.userId }, who);
      if (owner && !lastOwner) {
        const change = async (r: OrgRole) => {
          unwrap(await authClient.organization.updateMemberRole({ memberId: m.memberId, role: r, organizationId: org.id }));
          m.role = r;
          status.set(`${m.name} is now ${roleArticle(r)}.`);
        };
        const roles = segmented(`${m.name}'s role`, roleOptions(), m.role, async (r) => {
          status.set("");
          if (self && r !== "owner") {
            // Giving up ownership: asked inline first, and the page's owner-only parts go after it
            roles.set(m.role);
            const yes = h("button", { type: "button", className: "danger-btn", text: `Become ${roleArticle(r)}` });
            const no = h("button", { type: "button", className: "quiet-btn", text: "Cancel" });
            const ask = h("span", { className: "confirm", role: "group", "aria-label": "Change your own role" }, h("span", { className: "confirm-text", text: `Make yourself ${roleArticle(r)}? You'll no longer manage ${org.name}'s members or settings.` }), h("span", { className: "confirm-buttons" }, yes, no));
            li.append(ask);
            no.focus();
            no.addEventListener("click", () => ask.remove());
            yes.addEventListener("click", async () => {
              try {
                await change(r);
                location.reload();
              } catch (e) {
                ask.remove();
                status.set(`Not changed: ${(e as Error).message}`, true);
              }
            });
            return;
          }
          try {
            await change(r);
          } catch (e) {
            roles.set(m.role);
            status.set(`Not changed: ${(e as Error).message}`, true);
          }
        });
        const remove = h("button", { type: "button", className: "link-btn danger", text: self ? "Leave" : "Remove", "aria-label": self ? `Leave ${org.name}` : `Remove ${m.name}` });
        confirmInline(remove, {
          prompt: self ? `Leave ${org.name}?` : `Remove ${m.name} from ${org.name}?`,
          confirm: self ? "Leave" : `Remove ${m.name}`,
          run: async () => {
            unwrap(await authClient.organization.removeMember({ memberIdOrEmail: m.memberId, organizationId: org.id }));
            if (self) location.href = "/";
            else li.remove();
          },
        });
        li.append(roles.el, remove);
      } else {
        li.append(h("span", { className: "badge", text: roleLabel[m.role] }));
      }
      if (lastOwner && owner) li.append(h("p", { className: "row-note", text: "The only owner: make someone else an owner first to change your role or leave." }));
      return li;
    };
    list.append(...page.members.map(member));
    main.append(card("Members", list, status.el));
  }

  // ---- Owners: invitations and settings
  if (owner && page.invitations) {
    const pending = h("ul", { className: "rows", id: "invitations", "aria-label": "Open invitations" });
    const status = statusLine();
    const render = (list: NonNullable<OrgPage["invitations"]>) => {
      pending.replaceChildren();
      for (const i of list) {
        const who = i.name ?? i.handle ?? "this person";
        const withdraw = h("button", { type: "button", className: "link-btn danger", text: "Withdraw", "aria-label": `Withdraw invitation for ${who}` });
        const li = h(
          "li",
          { className: "row" },
          rowMain([i.name ?? "Someone", i.handle ? h("span", { className: "handle", text: i.handle }) : null], [`Invited as ${roleLabel[i.role].toLowerCase()}`, h("span", {}, "Open until ", time(i.expiresAt))]),
          withdraw,
        );
        confirmInline(withdraw, {
          prompt: `Withdraw ${who}'s invitation?`,
          confirm: "Withdraw invitation",
          run: async () => {
            unwrap(await authClient.organization.cancelInvitation({ invitationId: i.id }));
            li.remove();
          },
        });
        pending.append(li);
      }
      if (!list.length) pending.append(h("li", { className: "row muted", text: "No invitations open." }));
    };
    render(page.invitations);
    const handle = field("Handle", { id: "invite-handle", maxlength: "40", placeholder: "e.g. alice" });
    let as: OrgRole = "editor";
    const roles = segmented("Role", roleOptions(), as, (r) => (as = r));
    main.append(
      card(
        "Invite someone",
        h("p", { className: "muted", text: "They need a SharedCopper account: their handle is on their Settings page. They'll see the invitation on their home page." }),
        h("p", { className: "muted small", text: "Viewers read the repositories. Editors also edit them and add new ones. Owners also manage members and settings." }),
        pending,
        h(
          "form",
          {
            className: "inline-form",
            onsubmit: async (e: Event) => {
              e.preventDefault();
              const who = handle.input.value.trim();
              if (!who) return status.set("Type their handle.", true);
              try {
                await api(`/api/orgs/${encodeURIComponent(org.slug)}/invitations`, { body: { handle: who, role: as } });
                handle.input.value = "";
                status.set(`Invited ${who}.`);
                const fresh = await api<OrgPage>(`/api/orgs/${encodeURIComponent(org.slug)}`);
                render(fresh.invitations ?? []);
              } catch (err) {
                status.set(`Couldn't invite them: ${(err as Error).message}`, true);
              }
            },
          },
          handle.el,
          h("div", { className: "field" }, h("span", { text: "Role" }), roles.el),
          h("button", { type: "submit", className: "primary", id: "invite", text: "Invite" }),
        ),
        status.el,
      ),
    );

    // Settings: public repos (the server must allow them too), and a new repo's visibility (public only while allowed)
    const saved = statusLine();
    const update = async (data: { allowPublicRepos?: boolean; defaultVisibility?: "public" | "private" }) => {
      saved.set("");
      try {
        unwrap(await authClient.organization.update({ data, organizationId: org.id }));
        saved.set("Saved.");
        return true;
      } catch (e) {
        saved.set(`Not saved: ${(e as Error).message}`, true);
        return false;
      }
    };
    const serverDenies = page.publicRepos ? undefined : "This server doesn't allow public repositories.";
    const orgDenies = "Allow public repositories first.";
    let allowed = page.publicRepos && org.allowPublicRepos;
    const visibility = segmented<"private" | "public">(
      "New repositories start as",
      [
        { value: "private", label: "Private" },
        { value: "public", label: "Public", disabled: serverDenies ?? (allowed ? undefined : orgDenies) },
      ],
      org.defaultVisibility === "public" && allowed ? "public" : "private",
      (v) => void update({ defaultVisibility: v }),
    );
    const allow = toggle(
      "Repositories may be public (readable by anyone, signed in or not)",
      allowed,
      async (on) => {
        // Turning it off: new repositories start private too
        if (!(await update(on ? { allowPublicRepos: true } : { allowPublicRepos: false, defaultVisibility: "private" }))) return allow.set(allowed);
        allowed = on;
        visibility.disable("public", on ? undefined : orgDenies);
        if (!on) visibility.set("private");
      },
      serverDenies,
    );
    // Agents (plans/mcp-agents.md step 5a): review here holds every agent's edit in the org's repos for an editor
    const review = agentReviewControl(
      org.agentReview === "review",
      [],
      async (on) => {
        // (an additional field of the org's: better-auth's client types don't list it)
        const data: { agentReview: "review" | "live" } = { agentReview: on ? "review" : "live" };
        unwrap(await authClient.organization.update({ data, organizationId: org.id }));
      },
      "An agent's change (over MCP, with an API token) to any repository here becomes a proposal that an editor accepts or rejects in the board editor.",
    );
    main.append(
      h(
        "section",
        { className: "card", id: "settings" },
        h("h2", { text: "Organization settings" }),
        allow.el,
        h("div", { className: "field" }, h("span", { text: "New repositories start as" }), visibility.el),
        saved.el,
        review.el,
      ),
    );
  }

  // ---- Names (owners, server admins)
  if (owner || me.user?.admin) main.append(namesCard(org, !!me.user?.admin));

  // ---- AI training (owners, server admins), where the server's terms reserve it
  if (org.aiTraining !== null && (owner || me.user?.admin)) main.append(aiTrainingCard(org.slug, org.aiTraining, !!me.user?.admin));
}

/** Whether the org's private repos may train SharedCopper's AI (server/src/terms.ts). Owners see it; a server admin
 *  changes it (off for a paid plan, or by agreement: PUT /api/orgs/<slug>/ai-training). */
function aiTrainingCard(slug: string, on: boolean, admin: boolean) {
  const label = "Use private repositories to train and improve SharedCopper's AI";
  const status = statusLine();
  const state = h("p", { text: on ? "On: this organization's private repositories may be used to train SharedCopper's AI." : "Off: this organization's private repositories aren't used for AI training." });
  const save = async (v: boolean) => {
    status.set("");
    try {
      await api(`/api/orgs/${encodeURIComponent(slug)}/ai-training`, { method: "PUT", body: { aiTraining: v } });
      status.set("Saved.");
    } catch (e) {
      status.set(`Not saved: ${(e as Error).message}`, true);
      control?.set(!v);
    }
  };
  const control = admin ? toggle(label, on, (v) => void save(v)) : null;
  const section = card(
    "AI training",
    control ? control.el : state,
    h(
      "p",
      { className: "muted small" },
      "Public repositories may always be used. We turn this off for private repositories on paid plans that include it, or by agreement. See the ",
      h("a", { href: "/terms#ai-and-machine-learning", text: "Terms of Service" }),
      ".",
    ),
    status.el,
  );
  section.id = "ai-training";
  return section;
}

/** Owners and server admins: the org's names. The main one is in its URLs; each alias sends its links there. Owners
 *  ask for a new one, which a server admin approves (here, or on /admin/names); admins add one directly. */
function namesCard(org: OrgPage["org"], admin: boolean) {
  const status = statusLine();
  const list = h("ul", { className: "rows", id: "names", "aria-label": "Names" });
  const base = `/api/orgs/${encodeURIComponent(org.slug)}`;
  type Names = { aliases: string[]; aliasRequests: string[] };
  const render = (n: Names) => {
    list.replaceChildren(h("li", { className: "row" }, rowMain([h("span", { className: "handle", text: org.slug })], ["Main name: used in this organization's links"])));
    for (const a of n.aliases) {
      const main = h("button", { type: "button", className: "link-btn", text: "Make main", "aria-label": `Make ${a} the main name` });
      const remove = h("button", { type: "button", className: "link-btn danger", text: "Remove", "aria-label": `Remove the alias ${a}` });
      const li = h("li", { className: "row", "data-alias": a }, rowMain([h("span", { className: "handle", text: a })], [`Alias: /${a} redirects to /${org.slug}`]), main, remove);
      confirmInline(main, {
        prompt: `Make ${a} the main name? Links change to /${a}, and /${org.slug} keeps working as an alias.`,
        confirm: `Make ${a} main`,
        run: async () => {
          await api(`${base}/aliases/${encodeURIComponent(a)}/main`, { method: "POST" });
          location.replace(`/${encodeURIComponent(a)}`);
        },
      });
      confirmInline(remove, {
        prompt: `Remove ${a}? Links to /${a} stop working, and someone else can take the name.`,
        confirm: `Remove ${a}`,
        run: async () => render(await api<Names>(`${base}/aliases/${encodeURIComponent(a)}`, { method: "DELETE" })),
      });
      list.append(li);
    }
    for (const a of n.aliasRequests) {
      const li = h("li", { className: "row", "data-request": a }, rowMain([h("span", { className: "handle", text: a })], ["Requested: waiting for a server admin"]));
      if (admin) {
        const approve = h("button", { type: "button", className: "link-btn", text: "Approve", "aria-label": `Approve ${a}` });
        approve.addEventListener("click", async () => {
          approve.disabled = true;
          try {
            render(await api<Names>(`${base}/aliases`, { body: { slug: a } }));
            status.set(`Approved ${a}.`);
          } catch (err) {
            approve.disabled = false;
            status.set(`Not approved: ${(err as Error).message}`, true);
          }
        });
        li.append(approve);
      }
      const drop = h("button", { type: "button", className: "link-btn danger", text: admin ? "Decline" : "Withdraw", "aria-label": `${admin ? "Decline" : "Withdraw"} the request for ${a}` });
      confirmInline(drop, {
        prompt: admin ? `Decline the request for ${a}?` : `Withdraw the request for ${a}?`,
        confirm: admin ? `Decline ${a}` : "Withdraw request",
        run: async () => render(await api<Names>(`${base}/alias-requests/${encodeURIComponent(a)}`, { method: "DELETE" })),
      });
      li.append(drop);
      list.append(li);
    }
  };
  render({ aliases: org.aliases, aliasRequests: org.aliasRequests ?? [] });
  const name = field("Another name", { id: "alias-slug", maxlength: "39", placeholder: "e.g. acme-labs" });
  return card(
    "Names",
    h("p", {
      className: "muted",
      text: admin
        ? "Other names (aliases) for this organization. Links using an alias redirect to the main name, and nobody else can take it."
        : "Other names (aliases) for this organization. Links using an alias redirect to the main name, and nobody else can take it. A server admin approves each new name.",
    }),
    list,
    h(
      "form",
      {
        className: "inline-form",
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const slug = name.input.value.trim().toLowerCase();
          if (!slug) return status.set("Type a name.", true);
          try {
            render(await api<Names>(`${base}/${admin ? "aliases" : "alias-requests"}`, { body: { slug } }));
            name.input.value = "";
            status.set(admin ? `Added ${slug}.` : `Requested ${slug}. A server admin will approve or decline it.`);
          } catch (err) {
            status.set(`${admin ? "Not added" : "Not requested"}: ${(err as Error).message}`, true);
          }
        },
      },
      name.el,
      h("button", { type: "submit", className: "primary", id: "add-alias", text: admin ? "Add alias" : "Request name" }),
    ),
    status.el,
  );
}
