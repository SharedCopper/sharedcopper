// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /<org>: an organization (a user's personal one is their handle's page). Rich header with avatar, counts, and
// quick actions; sticky section jump bar (Repositories, People & invitations, Usage, Settings); folders and repos
// (with quick Copy link & Settings actions); unified Members & Invitations card with avatars, role permission guide,
// and invite-by-handle form; Organization settings (visibility, the AI assistant, agents' review), Names/aliases, and AI training.

import type { Me, OrgMember, OrgPage, OrgRole } from "../account-types";
import { agentReviewControl } from "./agent-review";
import { authClient } from "./auth-client";
import { folderList, newFolderForm } from "./folder";
import { canManageRepo, repoList } from "./repo-list";
import { usageCard } from "./usage";
import {
  api,
  avatarBadge,
  confirmInline,
  copyAction,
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
  toggle,
  unwrap,
  type SectionTabItem,
} from "./ui";

const ROLES: OrgRole[] = ["owner", "editor", "viewer"];
const roleOptions = () => ROLES.map((r) => ({ value: r, label: roleLabel[r] }));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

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
  const canCreate = role === "owner" || role === "editor";
  // Asked by an alias: the address says the main name
  if (org.slug !== slug) history.replaceState(history.state, "", `/${encodeURIComponent(org.slug)}${location.search}${location.hash}`);
  document.title = `${org.name} · SharedCopper`;

  main.classList.remove("narrow");
  main.classList.add("wide");

  const metaParts: (HTMLElement | string)[] = [h("code", { text: `/${org.slug}` })];
  metaParts.push(plural(page.repos.length, "repository"));
  if (page.folders.length) metaParts.push(plural(page.folders.length, "folder"));
  if (page.members) metaParts.push(plural(page.members.length, "member"));
  const metaLine = h("div", { className: "entity-head-meta" });
  metaParts.forEach((p, i) => {
    if (i) metaLine.append(h("span", { className: "sep", "aria-hidden": "true", text: "·" }));
    metaLine.append(p);
  });
  if (org.aliases.length) {
    metaLine.append(h("span", { className: "sep", "aria-hidden": "true", text: "·" }), h("span", { id: "aliases", text: `also ${org.aliases.join(", ")}` }));
  }

  const orgUrl = `${location.origin}/${encodeURIComponent(org.slug)}`;
  const headerActions = h(
    "div",
    { className: "entity-head-actions" },
    copyAction(orgUrl, "Copy link", `Copy link to ${org.name}`),
    owner && page.invitations ? h("a", { className: "btn small", href: "#invite-handle", text: "Invite member" }) : null,
    canCreate ? h("a", { className: "btn primary small", href: `/new?org=${encodeURIComponent(org.slug)}`, text: "New repository" }) : null,
  );

  main.append(
    h(
      "header",
      { className: "entity-head" },
      h(
        "div",
        { className: "entity-head-main" },
        avatarBadge(org.name, { size: "lg", shape: org.personal ? "circle" : "rounded", seed: org.slug }),
        h(
          "div",
          { className: "entity-head-text" },
          h(
            "div",
            { className: "entity-head-title" },
            h("h1", { text: org.name }),
            org.personal ? h("span", { className: "badge", text: "Personal" }) : null,
            role ? h("span", { className: "badge public", text: roleLabel[role] }) : null,
          ),
          metaLine,
        ),
      ),
      headerActions,
    ),
  );

  // ---- Sticky section jump tabs
  const tabsList: SectionTabItem[] = [
    { id: "repositories", label: "Repositories", icon: "repo", count: page.repos.length },
    ...(page.folders.length || canCreate ? [{ id: "folders-section", label: "Folders", icon: "folder" as const, count: page.folders.length }] : []),
    ...(page.members
      ? [
          {
            id: "people",
            label: owner && page.invitations ? "Members & invites" : "Members",
            icon: "users" as const,
            count: page.members.length + (page.invitations?.length ?? 0),
            accent: (page.invitations?.length ?? 0) > 0,
          },
        ]
      : []),
    ...(role || me.user?.admin ? [{ id: "usage", label: "Usage", icon: "gauge" as const }] : []),
    ...(owner ? [{ id: "settings", label: "Settings", icon: "settings" as const }] : []),
    ...(owner || me.user?.admin ? [{ id: "names-section", label: "Names", icon: "tag" as const }] : []),
  ];
  const tabs = sectionTabs(tabsList);
  main.append(tabs.el);

  // ---- Repositories
  main.append(
    sectionCard(
      {
        id: "repositories",
        title: "Repositories",
        subtitle: page.repos.length ? "Top-level repositories in this organization." : undefined,
        icon: "repo",
        badge: h("span", { className: "badge", text: String(page.repos.length) }),
        action: canCreate ? h("a", { className: "btn primary small", href: `/new?org=${encodeURIComponent(org.slug)}`, text: "New repository" }) : null,
      },
      repoList(page.repos, role ? "No repositories yet." : "No repositories you can see.", {
        showOrg: false,
        canManage: (r) => owner || canManageRepo(me, r),
      }),
    ),
  );

  // ---- Folders
  if (page.folders.length || canCreate) {
    main.append(
      sectionCard(
        {
          id: "folders-section",
          title: "Folders",
          subtitle: "Group repositories and optionally share a folder with collaborators outside the organization.",
          icon: "folder",
          badge: h("span", { className: "badge", text: String(page.folders.length) }),
        },
        folderList(page.folders, canCreate ? null : "No folders you can see."),
        canCreate
          ? h("div", { className: "setting-block" }, h("h3", { text: "Create a folder" }), newFolderForm(org.slug, ""))
          : null,
      ),
    );
  }

  // ---- People: Members + Invitations unified in one cohesive sharing card
  if (page.members) {
    const memberStatus = statusLine();
    const list = h("ul", { className: "rows", id: "members", "aria-label": "Members" });
    const owners = page.members.filter((m) => m.role === "owner").length;
    const member = (m: OrgMember) => {
      const self = m.userId === me.user?.id;
      const lastOwner = m.role === "owner" && owners <= 1;
      const who = h(
        "div",
        { className: "row-leading" },
        avatarBadge(m.name, { size: "md", shape: "circle", seed: m.handle ?? m.userId }),
        rowMain(
          [m.handle ? h("a", { href: `/${m.handle}`, text: m.name }) : m.name, m.handle ? h("span", { className: "handle", text: `@${m.handle}` }) : null, self ? h("span", { className: "muted", text: " (you)" }) : null],
          [h("span", {}, "Member since ", time(m.since))],
        ),
      );
      const li = h("li", { className: "row", "data-member": m.handle ?? m.userId }, who);
      if (owner && !lastOwner) {
        const change = async (r: OrgRole) => {
          unwrap(await authClient.organization.updateMemberRole({ memberId: m.memberId, role: r, organizationId: org.id }));
          m.role = r;
          memberStatus.set(`${m.name} is now ${roleArticle(r)}.`);
        };
        const roles = segmented(`${m.name}'s role`, roleOptions(), m.role, async (r) => {
          memberStatus.set("");
          if (self && r !== "owner") {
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
                memberStatus.set(`Not changed: ${(e as Error).message}`, true);
              }
            });
            return;
          }
          try {
            await change(r);
          } catch (e) {
            roles.set(m.role);
            memberStatus.set(`Not changed: ${(e as Error).message}`, true);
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
        li.append(h("div", { className: "row-actions" }, roles.el, remove));
      } else {
        li.append(h("span", { className: "badge", text: roleLabel[m.role] }));
      }
      if (lastOwner && owner) li.append(h("p", { className: "row-note", text: "The only owner: make someone else an owner first to change your role or leave." }));
      return li;
    };
    list.append(...page.members.map(member));

    const roleGuide = h(
      "div",
      { className: "role-guide" },
      h("div", { className: "role-guide-item" }, h("strong", { text: "Viewer" }), h("span", { className: "muted", text: "Read and export repositories." })),
      h("div", { className: "role-guide-item" }, h("strong", { text: "Editor" }), h("span", { className: "muted", text: "Edit boards/schematics and create repos." })),
      h("div", { className: "role-guide-item" }, h("strong", { text: "Owner" }), h("span", { className: "muted", text: "Manage members, invites, and settings." })),
    );

    let inviteSection: HTMLElement | null = null;
    if (owner && page.invitations) {
      const pending = h("ul", { className: "rows", id: "invitations", "aria-label": "Open invitations" });
      const inviteStatus = statusLine();
      const renderInvites = (invList: NonNullable<OrgPage["invitations"]>) => {
        pending.replaceChildren();
        for (const i of invList) {
          const who = i.name ?? i.handle ?? "this person";
          const withdraw = h("button", { type: "button", className: "link-btn danger", text: "Withdraw", "aria-label": `Withdraw invitation for ${who}` });
          const li = h(
            "li",
            { className: "row" },
            h(
              "div",
              { className: "row-leading" },
              avatarBadge(i.name ?? i.handle ?? "?", { size: "md", shape: "circle", seed: i.handle ?? i.id }),
              rowMain(
                [i.name ?? "Someone", i.handle ? h("span", { className: "handle", text: `@${i.handle}` }) : null],
                [`Invited as ${roleLabel[i.role].toLowerCase()}`, h("span", {}, "Open until ", time(i.expiresAt))],
              ),
            ),
            h("div", { className: "row-actions" }, h("span", { className: "status-pill pending", text: "Pending" }), withdraw),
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
        if (!invList.length) pending.append(h("li", { className: "row muted", text: "No invitations open." }));
      };
      renderInvites(page.invitations);
      const handle = field("Handle", { id: "invite-handle", maxlength: "40", placeholder: "e.g. alice" });
      let as: OrgRole = "editor";
      const roles = segmented("Role", roleOptions(), as, (r) => (as = r));
      inviteSection = h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "Invite someone" }),
        h("p", { className: "muted small", text: "They need a SharedCopper account (their handle is in Settings). They'll see the invitation on their home page and in Settings." }),
        h(
          "form",
          {
            className: "inline-form",
            onsubmit: async (e: Event) => {
              e.preventDefault();
              const who = handle.input.value.trim().replace(/^@/, "");
              if (!who) return inviteStatus.set("Type their handle.", true);
              try {
                await api(`/api/orgs/${encodeURIComponent(org.slug)}/invitations`, { body: { handle: who, role: as } });
                handle.input.value = "";
                inviteStatus.set(`Invited ${who}.`);
                const fresh = await api<OrgPage>(`/api/orgs/${encodeURIComponent(org.slug)}`);
                renderInvites(fresh.invitations ?? []);
              } catch (err) {
                inviteStatus.set(`Couldn't invite them: ${(err as Error).message}`, true);
              }
            },
          },
          handle.el,
          h("div", { className: "field" }, h("span", { text: "Role" }), roles.el),
          h("button", { type: "submit", className: "primary", id: "invite", text: "Invite" }),
        ),
        inviteStatus.el,
        h("h3", { text: "Open invitations" }),
        pending,
      );
    }

    main.append(
      sectionCard(
        {
          id: "people",
          title: owner && page.invitations ? "Members & invitations" : "Members",
          subtitle: `People with access to ${org.name}'s repositories and folders.`,
          icon: "users",
          badge: h("span", { className: "badge", text: plural(page.members.length, "member") }),
        },
        roleGuide,
        list,
        memberStatus.el,
        inviteSection,
      ),
    );
  }

  // ---- Usage (members, server admins)
  if (role || me.user?.admin) {
    main.append(
      usageCard(
        org.slug,
        org.personal
          ? `What ${org.name}'s repos use on this server. Reaching a limit never deletes or locks anything, and downloads always work.`
          : `Shared by all of ${org.name}'s repos and members. Reaching a limit never deletes or locks anything, and downloads always work.`,
      ),
    );
  }

  // ---- Owners: organization settings
  if (owner) {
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
        if (!(await update(on ? { allowPublicRepos: true } : { allowPublicRepos: false, defaultVisibility: "private" }))) return allow.set(allowed);
        allowed = on;
        visibility.disable("public", on ? undefined : orgDenies);
        if (!on) visibility.set("private");
      },
      serverDenies,
    );
    const review = agentReviewControl(
      org.agentReview === "review",
      [],
      async (on) => {
        const data: { agentReview: "review" | "live" } = { agentReview: on ? "review" : "live" };
        unwrap(await authClient.organization.update({ data, organizationId: org.id }));
      },
      "A change to any repository here by an agent (over MCP, with an API token) or a plugin becomes a proposal that an editor accepts or rejects in the board editor.",
    );
    const assistantSaved = statusLine();
    const assistant = toggle("Allow the AI assistant on this organization's designs", org.aiAssistant !== false, async (on) => {
      assistantSaved.set("");
      try {
        const data: { aiAssistant: boolean } = { aiAssistant: on };
        unwrap(await authClient.organization.update({ data, organizationId: org.id }));
        assistantSaved.set("Saved.");
      } catch (e) {
        assistant.set(!on);
        assistantSaved.set(`Not saved: ${(e as Error).message}`, true);
      }
    });
    main.append(
      sectionCard(
        {
          id: "settings",
          title: "Organization settings",
          subtitle: "Repository visibility, the AI assistant, and AI agent review for this organization.",
          icon: "settings",
        },
        h(
          "div",
          { className: "setting-block" },
          h("h3", { text: "Repository visibility" }),
          allow.el,
          h("div", { className: "field" }, h("span", { text: "New repositories start as" }), visibility.el),
          saved.el,
        ),
        ...(org.aiAssistant === null
          ? []
          : [
              h(
                "div",
                { className: "setting-block", id: "ai-assistant" },
                h("h3", { text: "AI assistant" }),
                assistant.el,
                h("p", { className: "muted small", text: "The board editor's Assistant sends the design data it reads to Anthropic's Claude. When this is off, nobody can use the Assistant on any repository here. AI agents that members connect through API tokens or apps aren't affected." }),
                assistantSaved.el,
              ),
            ]),
        h("div", { className: "setting-block" }, h("h3", { text: "AI agents" }), review.el),
      ),
    );
  }

  // ---- Names (owners, server admins)
  if (owner || me.user?.admin) main.append(namesCard(org, !!me.user?.admin));

  // ---- AI training (owners, server admins), where the server's terms reserve it
  if (org.aiTraining !== null && (owner || me.user?.admin)) main.append(aiTrainingCard(org.slug, org.aiTraining, !!me.user?.admin));

  tabs.observe();
}

/** Whether the org's private repos may train SharedCopper's AI (server/src/terms.ts). */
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
  return sectionCard(
    {
      id: "ai-training",
      title: "AI training",
      subtitle: "Whether private repositories in this organization may be used to improve SharedCopper's AI.",
      icon: "sparkles",
    },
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
}

/** Owners and server admins: the org's names. */
function namesCard(org: OrgPage["org"], admin: boolean) {
  const status = statusLine();
  const list = h("ul", { className: "rows", id: "names", "aria-label": "Names" });
  const base = `/api/orgs/${encodeURIComponent(org.slug)}`;
  type Names = { aliases: string[]; aliasRequests: string[] };
  const render = (n: Names) => {
    list.replaceChildren(h("li", { className: "row" }, rowMain([h("code", { text: `/${org.slug}` })], ["Main name: used in this organization's links"]), h("span", { className: "status-pill ok", text: "Primary" })));
    for (const a of n.aliases) {
      const mainBtn = h("button", { type: "button", className: "link-btn", text: "Make main", "aria-label": `Make ${a} the main name` });
      const remove = h("button", { type: "button", className: "link-btn danger", text: "Remove", "aria-label": `Remove the alias ${a}` });
      const li = h("li", { className: "row", "data-alias": a }, rowMain([h("code", { text: `/${a}` })], [`Alias: /${a} redirects to /${org.slug}`]), h("div", { className: "row-actions" }, mainBtn, remove));
      confirmInline(mainBtn, {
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
      const li = h("li", { className: "row", "data-request": a }, rowMain([h("code", { text: `/${a}` })], ["Requested: waiting for a server admin"]));
      const actions = h("div", { className: "row-actions" }, h("span", { className: "status-pill pending", text: "Pending" }));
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
        actions.append(approve);
      }
      const drop = h("button", { type: "button", className: "link-btn danger", text: admin ? "Decline" : "Withdraw", "aria-label": `${admin ? "Decline" : "Withdraw"} the request for ${a}` });
      confirmInline(drop, {
        prompt: admin ? `Decline the request for ${a}?` : `Withdraw the request for ${a}?`,
        confirm: admin ? `Decline ${a}` : "Withdraw request",
        run: async () => render(await api<Names>(`${base}/alias-requests/${encodeURIComponent(a)}`, { method: "DELETE" })),
      });
      actions.append(drop);
      li.append(actions);
      list.append(li);
    }
  };
  render({ aliases: org.aliases, aliasRequests: org.aliasRequests ?? [] });
  const name = field("Another name", { id: "alias-slug", maxlength: "39", placeholder: "e.g. acme-labs" });
  return sectionCard(
    {
      id: "names-section",
      title: "Names & aliases",
      subtitle: admin
        ? "Additional URL names (aliases) for this organization. Links using an alias redirect to the main name."
        : "Additional URL names (aliases) for this organization. Links redirect to the main name once approved by a server admin.",
      icon: "tag",
    },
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
