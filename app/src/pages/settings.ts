// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /settings: the signed-in user's account, in a two-column layout with sticky sidebar navigation and quick search:
// Profile (name & copyable handle), Appearance (editor light/dark themes + thumbnails), Signing in (passkeys &
// linked accounts), Organizations & pending invitations, Usage & quotas, the assistant (one's own API key), API tokens, Connected apps (OAuth/MCP),
// and (for server admins) Sign-up invite links.

import type { AiKeyInfo, AiKeyStatus } from "../collab/protocol";
import type { ConnectedApp, Me, Settings, SignInMethods } from "../account-types";
import { personalKind, setPersonalKind } from "../thumbnail";
import { PERSONAL_KINDS, THUMBNAIL_HINTS, THUMBNAIL_LABELS, type PersonalKind } from "../thumbnail-kinds";
import { crosshairOffered, type CrosshairStyle } from "../pointers/crosshair";
import { toolPointersOffered } from "../pointers/pointer";
import { ThemeController, withSystemSync, type CanvasThemeMode, type ThemePrefs } from "../theme";
import { openThemesDialog, themesInUse } from "../theme-dialog";
import { agentReviewControl } from "./agent-review";
import { authClient } from "./auth-client";
import { calendar, dayOf, endOfDay, lastWholeDay } from "./calendar";
import { icon } from "../icons";
import { loginUrl } from "./menu";
import {
  api,
  askInline,
  avatarBadge,
  caret,
  confirmInline,
  copyPill,
  field,
  h,
  localTime,
  menuButton,
  reveal,
  roleArticle,
  roleLabel,
  rowMain,
  sectionCard,
  segmented,
  settingsShell,
  statusLine,
  time,
  toSlug,
  toggle,
  unwrap,
  type SettingsNavGroup,
} from "./ui";
import { PluginList } from "../plugins/list";
import { PluginsView } from "../plugins/manage";
import { usageCard } from "./usage";

interface Passkey {
  id: string;
  name?: string | null;
  createdAt: string | Date;
}
interface Linked {
  id: string;
  providerId: string;
  accountId: string;
  createdAt: string | Date;
}
interface Token {
  id: string;
  name: string | null;
  start: string | null;
  createdAt: string | Date;
  expiresAt: string | Date | null;
  lastRequest: string | Date | null;
}
interface Invite {
  id: string;
  createdAt: number;
  expiresAt: number;
  usesLeft: number;
  note: string | null;
}

const ms = (d: string | Date | number) => new Date(d).getTime();

export async function settingsPage(main: HTMLElement, me: Me) {
  if (!me.user) {
    location.replace(loginUrl());
    return;
  }
  document.title = "Settings · SharedCopper";
  const user = me.user;
  const own = me.orgs.find((o) => o.personal);
  const [methods, assistant] = await Promise.all([api<SignInMethods>("/api/sign-in-methods"), api<AiKeyStatus>("/api/ai/key")]);

  main.classList.remove("narrow");
  main.classList.add("wide");

  main.append(
    h(
      "header",
      { className: "page-head" },
      h("h1", { text: "Account settings" }),
      user.handle ? h("div", { className: "page-head-actions" }, h("a", { className: "btn small", href: `/${encodeURIComponent(user.handle)}`, text: "Open your page" })) : null,
    ),
  );

  const invitesBadge = me.invitations.length ? h("span", { className: "invite-pill", text: String(me.invitations.length) }) : null;
  const navGroups: SettingsNavGroup[] = [
    {
      heading: "Account",
      items: [
        { id: "profile", label: "Profile", icon: "user" },
        { id: "appearance", label: "Appearance", icon: "palette" },
        { id: "security", label: "Signing in", icon: "shield" },
      ],
    },
    {
      heading: "Workspace",
      items: [
        { id: "organizations", label: "Organizations", icon: "org", badge: invitesBadge },
        { id: "plugins", label: "Plugins", icon: "plugin" },
        ...(own ? [{ id: "usage", label: "Usage & quotas", icon: "gauge" as const }] : []),
        ...(assistant.on ? [{ id: "assistant", label: "Assistant", icon: "sparkles" as const }] : []),
      ],
    },
    {
      heading: "Developer & Agents",
      items: [
        { id: "tokens-section", label: "API tokens", icon: "key" },
        { id: "apps", label: "Connected apps", icon: "plug" },
      ],
    },
    ...(user.admin
      ? [
          {
            heading: "Server admin",
            items: [
              { id: "invites-section", label: "Sign-up invites", icon: "mail" as const },
              { href: "/admin/feedback", label: "Feedback received", icon: "feedback" as const },
              { href: "/admin/names", label: "Name requests", icon: "tag" as const },
            ],
          },
        ]
      : []),
  ];

  const shell = settingsShell(navGroups, { filterPlaceholder: "Filter settings…" });
  const content = shell.content;
  main.append(shell.el);

  // ---- Profile
  const name = field("Display name", { id: "profile-name", value: user.name, maxlength: "100", autocomplete: "name" });
  const profileStatus = statusLine();
  const handleBox = user.handle
    ? h(
        "div",
        { className: "handle-box" },
        h(
          "div",
          { className: "handle-box-text" },
          h("span", { className: "handle-box-title", text: "Your handle" }),
          h("span", { className: "muted small", text: "Share this handle so teammates can invite you to organizations and folders." }),
        ),
        h(
          "div",
          { className: "handle-box-actions" },
          copyPill(user.handle, `Copy handle ${user.handle}`, `@${user.handle}`),
          h("a", { className: "btn quiet-btn small", href: `/${encodeURIComponent(user.handle)}`, text: "View page" }),
        ),
      )
    : null;

  content.append(
    sectionCard(
      {
        id: "profile",
        title: "Profile",
        subtitle: "How your name and handle appear to collaborators across projects and organizations.",
        icon: "user",
        keywords: "name handle identity account",
      },
      h(
        "form",
        {
          className: "inline-form",
          onsubmit: async (e: Event) => {
            e.preventDefault();
            const v = name.input.value.trim();
            if (!v) return profileStatus.set("Your name can't be empty.", true);
            try {
              unwrap(await authClient.updateUser({ name: v }));
              profileStatus.set("Saved. Pages you open from now on show it.");
            } catch (err) {
              profileStatus.set(`Not saved: ${(err as Error).message}`, true);
            }
          },
        },
        name.el,
        h("button", { type: "submit", className: "primary", text: "Save" }),
      ),
      handleBox,
      profileStatus.el,
    ),
  );

  // ---- Appearance: editor themes + project list thumbnails
  const themes = new ThemeController();
  await themes.hydrate();
  const themeStatus = statusLine();
  const setThemes = async (change: Partial<ThemePrefs>) => {
    try {
      await themes.set(change);
      themeStatus.set("Saved.");
    } catch (err) {
      themeStatus.set(`Not saved: ${(err as Error).message}`, true);
    }
  };
  const inUse = h("span", { className: "muted small", text: themesInUse(themes) });
  themes.subscribe((_, prefs) => {
    pcbTheme.set(prefs.pcb);
    schTheme.set(prefs.schematic);
    syncBoth.set(themes.syncedToSystem);
    pointers.set(prefs.toolPointers);
    crosshair.set(prefs.crosshair);
    inUse.textContent = themesInUse(themes);
  });
  const syncBoth = toggle("Sync both editors to system light/dark mode", themes.syncedToSystem, (on) => void setThemes(withSystemSync(on)));
  const pointers = toggle("Tool pointers: show the active tool on the pointer", themes.current.toolPointers, (on) => void setThemes({ toolPointers: on }));
  const crosshair = segmented<CrosshairStyle>(
    "Crosshair",
    [
      { value: "off", label: "Off" },
      { value: "full", label: "Full" },
      { value: "diagonal", label: "45°" },
    ],
    themes.current.crosshair,
    (v) => void setThemes({ crosshair: v }),
  );
  const pcbTheme = segmented<CanvasThemeMode>(
    "PCB editor theme",
    [
      { value: "dark", label: "Dark (darkfield)" },
      { value: "light", label: "Light (brightfield)" },
      { value: "system", label: "System" },
    ],
    themes.current.pcb,
    (v) => void setThemes({ pcb: v }),
  );
  const schTheme = segmented<CanvasThemeMode>(
    "Schematic editor theme",
    [
      { value: "light", label: "Light (brightfield)" },
      { value: "dark", label: "Dark (darkfield)" },
      { value: "system", label: "System" },
    ],
    themes.current.schematic,
    (v) => void setThemes({ schematic: v }),
  );

  const mine = await personalKind();
  const thumbHint = h("p", { className: "muted small" });
  const thumbStatus = statusLine();
  const sayThumb = (k: PersonalKind | null) =>
    (thumbHint.textContent = k
      ? THUMBNAIL_HINTS[k] + (/^(iso|pcb)-/.test(k) ? " Projects without a PCB show Main part." : "")
      : "Each project shows the thumbnail chosen in its repository settings (Automatic by default).");
  sayThumb(mine);

  content.append(
    sectionCard(
      {
        id: "appearance",
        title: "Appearance",
        subtitle: "Canvas color themes for the PCB and schematic editors, and how project thumbnails appear in your lists.",
        icon: "palette",
        keywords: "theme dark light darkfield brightfield system canvas pointer cursor crosshair thumbnail preview",
      },
      h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "Editor canvases" }),
        h("p", {
          className: "muted small",
          text: "Choose darkfield or brightfield canvases for the PCB and schematic editors. By default, PCBs are dark and schematics are light.",
        }),
        syncBoth.el,
        h(
          "div",
          { className: "theme-grid" },
          h("div", { className: "field" }, h("span", { text: "PCB editor" }), pcbTheme.el),
          h("div", { className: "field" }, h("span", { text: "Schematic editor" }), schTheme.el),
        ),
        h("div", { className: "theme-more" }, h("button", { type: "button", className: "quiet-btn", text: "Color themes…", "aria-haspopup": "dialog", onclick: () => openThemesDialog(themes) }), inUse),
        toolPointersOffered() && pointers.el,
        crosshairOffered() && h("div", { className: "field" }, h("span", { text: "Crosshair: lines through the pointer, across the canvas" }), crosshair.el),
        themeStatus.el,
      ),
      h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "Project list thumbnails" }),
        h("p", { className: "muted small", text: "Override what project thumbnails show across your repository lists, including uploaded images." }),
        segmented<"project" | PersonalKind>(
          "Project thumbnails",
          [{ value: "project", label: "Each project's choice" }, ...PERSONAL_KINDS.map((k) => ({ value: k, label: THUMBNAIL_LABELS[k] }))],
          mine ?? "project",
          async (v) => {
            const k = v === "project" ? null : v;
            try {
              await setPersonalKind(k);
              sayThumb(k);
              thumbStatus.set("Saved.");
            } catch (err) {
              thumbStatus.set(`Not saved: ${(err as Error).message}`, true);
            }
          },
        ).el,
        thumbHint,
        thumbStatus.el,
      ),
    ),
  );

  // ---- Signing in: passkeys and linked providers (the last one can't go)
  const signIn = h("div");
  const signInStatus = statusLine();
  content.append(
    sectionCard(
      {
        id: "security",
        title: "Signing in",
        subtitle: "Passkeys and linked providers for passwordless sign-in. You always keep at least one way in.",
        icon: "shield",
        keywords: "passkey webauthn github google oidc security login authentication",
      },
      signIn,
      signInStatus.el,
    ),
  );
  const providerName = (id: string) => (id === "github" ? "GitHub" : id === "google" ? "Google" : (methods.oidc.find((p) => p.id === id)?.name ?? id));

  async function renderSignIn() {
    const [passkeys, linked] = await Promise.all([
      authClient.passkey.listUserPasskeys().then((r) => unwrap(r) as unknown as Passkey[]),
      authClient.listAccounts().then((r) => unwrap(r) as unknown as Linked[]),
    ]);
    const providers = linked;
    const total = passkeys.length + providers.length;
    const last = total <= 1;
    const keep = "Your only way to sign in: add another first.";

    const keys = h("ul", { className: "rows", id: "passkeys", "aria-label": "Passkeys" });
    for (const p of passkeys) {
      const remove = h("button", { type: "button", className: "link-btn danger", text: "Remove", disabled: last, "aria-label": `Remove passkey ${p.name || "Passkey"}` });
      if (!last)
        confirmInline(remove, {
          prompt: `Remove "${p.name || "Passkey"}"? You won't be able to sign in with it anymore.`,
          confirm: "Remove passkey",
          run: async () => {
            unwrap(await authClient.passkey.deletePasskey({ id: p.id }));
            await renderSignIn();
          },
        });
      keys.append(
        h(
          "li",
          { className: "row" },
          h(
            "div",
            { className: "row-leading" },
            h("span", { className: "row-icon", "aria-hidden": "true" }, icon("key")),
            rowMain(p.name || "Passkey", [h("span", {}, "Added ", time(ms(p.createdAt))), last ? keep : null]),
          ),
          remove,
        ),
      );
    }
    if (!passkeys.length) keys.append(h("li", { className: "row muted", text: "No passkeys yet." }));
    const add = h("button", {
      type: "button",
      id: "add-passkey",
      onclick: async () => {
        signInStatus.set("Waiting for your passkey…");
        try {
          unwrap(await authClient.passkey.addPasskey({ name: `Passkey added ${new Date().toISOString().slice(0, 16).replace("T", " ")}Z` }));
          signInStatus.set("Passkey added.");
          await renderSignIn();
        } catch (e) {
          signInStatus.set(`No passkey was added: ${(e as Error).message}`, true);
        }
      },
    }, icon("plus"), h("span", { text: "Add a passkey" }));

    const available = [...(methods.github ? ["github"] : []), ...(methods.google ? ["google"] : []), ...methods.oidc.map((p) => p.id)];
    const accounts = h("ul", { className: "rows", id: "linked", "aria-label": "Linked accounts" });
    for (const id of available) {
      const a = providers.find((x) => x.providerId === id);
      if (a) {
        const held = last ? keep : null;
        const unlink = h("button", { type: "button", className: "link-btn danger", text: "Unlink", disabled: !!held, "aria-label": `Unlink ${providerName(id)}` });
        if (!held)
          confirmInline(unlink, {
            prompt: `Unlink ${providerName(id)}? You won't be able to sign in with it anymore.`,
            confirm: `Unlink ${providerName(id)}`,
            run: async () => {
              unwrap(await authClient.unlinkAccount({ accountId: a.id }));
              await renderSignIn();
            },
          });
        accounts.append(
          h(
            "li",
            { className: "row" },
            rowMain(providerName(id), [h("span", {}, "Linked ", time(ms(a.createdAt))), held]),
            h("span", { className: "status-pill ok", text: "Connected" }),
            unlink,
          ),
        );
      } else {
        const link = h("button", {
          type: "button",
          className: "quiet-btn small",
          text: `Link ${providerName(id)}`,
          onclick: async () => {
            try {
              unwrap(await authClient.linkSocial({ provider: id, callbackURL: "/settings", errorCallbackURL: "/settings" }));
            } catch (e) {
              signInStatus.set(`${providerName(id)} didn't start: ${(e as Error).message}`, true);
            }
          },
        });
        accounts.append(h("li", { className: "row" }, rowMain(providerName(id), ["Not linked"]), link));
      }
    }
    signIn.replaceChildren();
    if (methods.passkey || passkeys.length) {
      signIn.append(
        h(
          "div",
          { className: "setting-block" },
          h("div", { className: "card-head" }, h("h3", { text: "Passkeys" }), methods.passkey ? add : null),
          keys,
        ),
      );
    }
    if (available.length) {
      signIn.append(h("div", { className: "setting-block" }, h("h3", { text: "Linked accounts" }), accounts));
    }
  }
  const linkError = new URLSearchParams(location.search).get("error");
  if (linkError) signInStatus.set(`Linking didn't finish (${linkError.replace(/_/g, " ")}).`, true);
  await renderSignIn();

  // ---- Organizations & Invitations
  const pendingBlock = me.invitations.length
    ? h(
        "div",
        { className: "setting-block", id: "pending-invitations" },
        h("h3", { text: `Pending invitations (${me.invitations.length})` }),
        h(
          "div",
          { className: "invite-card-list" },
          ...me.invitations.map((inv) => {
            const err = h("span", { className: "row-error", role: "alert" });
            const answer = (accept: boolean) => async () => {
              const r = await fetch(`/api/auth/organization/${accept ? "accept" : "reject"}-invitation`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ invitationId: inv.id }),
              });
              if (!r.ok) return void (err.textContent = `That didn't work (${r.status} ${r.statusText}).`);
              if (accept) location.href = `/${encodeURIComponent(inv.org.slug)}`;
              else banner.remove();
            };
            const banner = h(
              "div",
              { className: "invite-banner" },
              h(
                "div",
                { className: "invite-banner-main" },
                avatarBadge(inv.org.name, { size: "md", shape: "rounded", seed: inv.org.slug }),
                rowMain(
                  [h("strong", { text: inv.org.name }), " ", h("span", { className: "badge", text: roleLabel[inv.role] })],
                  [`Invited by ${inv.inviter} as ${roleArticle(inv.role)}`, h("span", {}, "Expires ", time(inv.expiresAt))],
                ),
              ),
              h(
                "div",
                { className: "invite-banner-actions" },
                h("button", { type: "button", className: "primary small", text: "Accept", onclick: answer(true) }),
                h("button", { type: "button", className: "small", text: "Decline", onclick: answer(false) }),
              ),
              err,
            );
            return banner;
          }),
        ),
      )
    : null;

  const orgList = h("ul", { className: "rows", id: "orgs", "aria-label": "Your organizations" });
  for (const o of me.orgs) {
    const actions = h(
      "div",
      { className: "row-actions" },
      h("span", { className: "badge", text: roleLabel[o.role] }),
      o.role === "owner" ? h("a", { className: "btn quiet-btn small", href: `/${encodeURIComponent(o.slug)}#members`, text: "Members" }) : null,
      o.role === "owner" ? h("a", { className: "btn quiet-btn small", href: `/${encodeURIComponent(o.slug)}#settings`, text: "Settings" }) : null,
    );
    orgList.append(
      h(
        "li",
        { className: "row" },
        h(
          "div",
          { className: "row-leading" },
          avatarBadge(o.name, { size: "md", shape: o.personal ? "circle" : "rounded", seed: o.slug }),
          rowMain([h("a", { href: `/${encodeURIComponent(o.slug)}`, text: o.name }), h("span", { className: "handle", text: o.slug })], o.personal ? ["Your personal organization"] : []),
        ),
        actions,
      ),
    );
  }

  const sharedFoldersBlock = me.folders.length
    ? h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "Shared folders" }),
        h(
          "ul",
          { className: "rows", "aria-label": "Shared folders" },
          ...me.folders.map((f) =>
            h(
              "li",
              { className: "row" },
              h(
                "div",
                { className: "row-leading" },
                h("span", { className: "row-icon", "aria-hidden": "true" }, icon("folder")),
                rowMain([h("a", { href: f.url, text: f.name })], [`${f.org}/${f.path}`]),
              ),
              h("span", { className: "badge", text: roleLabel[f.role] }),
            ),
          ),
        ),
      )
    : null;

  const orgName = field("Name", { id: "org-name", maxlength: "100", placeholder: "Acme Engineering" });
  const orgSlug = field("Slug", { id: "org-slug", maxlength: "39", placeholder: "acme-eng" });
  const orgStatus = statusLine();
  let slugTyped = false;
  orgName.input.addEventListener("input", () => {
    if (!slugTyped) orgSlug.input.value = toSlug(orgName.input.value);
  });
  orgSlug.input.addEventListener("input", () => (slugTyped = orgSlug.input.value !== ""));

  content.append(
    sectionCard(
      {
        id: "organizations",
        title: "Organizations & invitations",
        subtitle: "Workspaces you belong to, shared folders, pending invites, and creating new team organizations.",
        icon: "org",
        badge: h("span", { className: "badge", text: `${me.orgs.length}` }),
        keywords: "team org organization workspace folder invite invitation member",
      },
      pendingBlock,
      orgList,
      sharedFoldersBlock,
      h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "New organization" }),
        h("p", { className: "muted small", text: "A shared place for repositories, with its own members. You'll be its owner. Its slug is its address: /slug." }),
        h(
          "form",
          {
            className: "inline-form",
            id: "new-org",
            onsubmit: async (e: Event) => {
              e.preventDefault();
              const name = orgName.input.value.trim();
              if (!name) return orgStatus.set("Give it a name.", true);
              orgStatus.set("Creating…");
              try {
                const made = await api<{ url: string }>("/api/orgs", { body: { name, slug: orgSlug.input.value.trim() } });
                location.href = made.url;
              } catch (err) {
                orgStatus.set(`Not created: ${(err as Error).message}`, true);
              }
            },
          },
          orgName.el,
          orgSlug.el,
          h("button", { type: "submit", className: "primary", text: "Create organization" }),
        ),
        orgStatus.el,
      ),
    ),
  );
  if (location.hash === "#new-org") orgName.input.focus();

  // ---- Plugins (a project's are in its editor)
  const plugins = new PluginList(
    () => user.id,
    () => null,
  );
  content.append(
    sectionCard(
      {
        id: "plugins",
        title: "Plugins",
        subtitle: "Extra tools for the editors. Use them from an editor's More actions menu, where Plugins… also has those that the project offers.",
        icon: "plugin",
        keywords: "plugins extensions add-ons calculator install permissions",
      },
      new PluginsView(plugins).el,
    ),
  );
  void plugins.load();

  // ---- Usage: the quotas of the user's own org
  if (own) {
    const usage = usageCard(
      own.slug,
      "What your personal repos use on this server. Your organizations show theirs on their own pages. Reaching a limit never deletes or locks anything, and downloads always work.",
    );
    usage.dataset.sectionCard = "usage";
    usage.dataset.keywords = "usage quotas storage repos minutes limits";
    content.append(usage);
  }

  // ---- The assistant: the user's own API key
  if (assistant.on) {
    const card = assistantCard(assistant);
    content.append(card);
    if (location.hash === "#assistant") card.scrollIntoView({ block: "start" });
  }

  // ---- API tokens
  const tokens = h("ul", { className: "rows", id: "tokens", "aria-label": "API tokens" });
  const shown = h("div", { id: "new-token", role: "status" });
  const tokenStatus = statusLine();
  const tokenName = field("Name", { id: "token-name", maxlength: "60", placeholder: "laptop git" });
  const days = segmented<"30" | "90" | "365" | "never">(
    "Expires",
    [
      { value: "30", label: "30 days" },
      { value: "90", label: "90 days" },
      { value: "365", label: "1 year" },
      { value: "never", label: "Never" },
    ],
    "90",
    () => {},
  );
  async function renderTokens() {
    const r = unwrap(await authClient.apiKey.list()) as unknown as { apiKeys: Token[] };
    const settings = await api<Record<string, Settings>>("/api/me/tokens");
    tokens.replaceChildren();
    for (const k of r.apiKeys) {
      const review = agentReviewControl(
        settings[k.id]?.agentReview === "review",
        [],
        async (on) => void (await api(`/api/me/tokens/${encodeURIComponent(k.id)}`, { method: "PATCH", body: { settings: { agentReview: on ? "review" : null } } })),
        "",
        "Edits using this token wait for review",
      );
      const revoke = h("button", { type: "button", className: "link-btn danger", text: "Revoke", "aria-label": `Revoke ${k.name ?? "token"}` });
      confirmInline(revoke, {
        prompt: `Revoke ${k.name ?? "this token"}? Anything using it stops working.`,
        confirm: "Revoke token",
        run: async () => {
          unwrap(await authClient.apiKey.delete({ keyId: k.id }));
          await renderTokens();
        },
      });
      tokens.append(
        h(
          "li",
          { className: "row" },
          h(
            "div",
            { className: "row-leading" },
            h("span", { className: "row-icon", "aria-hidden": "true" }, icon("key")),
            rowMain(k.name ?? "Token", [
              h("code", { text: `${k.start ?? "scp_"}…` }),
              h("span", {}, k.expiresAt ? "Expires " : "Never expires", k.expiresAt ? time(ms(k.expiresAt)) : null),
              h("span", {}, k.lastRequest ? "Last used " : "Not used yet", k.lastRequest ? time(ms(k.lastRequest)) : null),
            ]),
          ),
          revoke,
          review.el,
        ),
      );
    }
    if (!r.apiKeys.length) tokens.append(h("li", { className: "row muted", text: "No tokens yet." }));
  }

  content.append(
    sectionCard(
      {
        id: "tokens-section",
        title: "API tokens",
        subtitle: "Personal access tokens for Git over HTTPS, scripts, and MCP agents.",
        icon: "key",
        keywords: "api token bearer git https mcp agent review key",
      },
      h("p", { className: "muted small" }, "For Git over HTTPS (the token is the password), scripts (", h("code", { text: "Authorization: Bearer <token>" }), "), and agents over MCP. With review on, an agent's board edits become proposals."),
      tokens,
      shown,
      h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "Create a token" }),
        h(
          "form",
          {
            className: "inline-form",
            onsubmit: async (e: Event) => {
              e.preventDefault();
              const n = tokenName.input.value.trim();
              if (!n) return tokenStatus.set("Name it after where it's used, so you know what to revoke later.", true);
              tokenStatus.set("");
              try {
                const made = unwrap(
                  await authClient.apiKey.create({ name: n, expiresIn: days.value === "never" ? null : Number(days.value) * 86_400 }),
                ) as unknown as { key: string };
                const box = reveal("Your new token. Copy it now: it won't be shown again.", made.key, "Your new token");
                shown.replaceChildren(box.el);
                box.select();
                tokenName.input.value = "";
                await renderTokens();
              } catch (err) {
                tokenStatus.set(`Couldn't create a token: ${(err as Error).message}`, true);
              }
            },
          },
          tokenName.el,
          h("div", { className: "field" }, h("span", { text: "Expires" }), days.el),
          h("button", { type: "submit", className: "primary", id: "make-token", text: "Create token" }),
        ),
        tokenStatus.el,
      ),
    ),
  );
  await renderTokens();

  // ---- Connected apps (OAuth for MCP)
  const apps = h("ul", { className: "rows", "aria-label": "Connected apps" });
  async function renderApps() {
    const list = await api<ConnectedApp[]>("/api/me/apps");
    apps.replaceChildren();
    for (const a of list) {
      const review = agentReviewControl(
        a.settings.agentReview === "review",
        [],
        async (on) => void (await api("/api/me/apps", { method: "PATCH", body: { clientId: a.clientId, settings: { agentReview: on ? "review" : null } } })),
        "",
        "Edits from this app wait for review",
      );
      const disconnect = h("button", { type: "button", className: "link-btn danger", text: "Disconnect", "aria-label": `Disconnect ${a.name}` });
      confirmInline(disconnect, {
        prompt: `Disconnect ${a.name}? Its access ends at once, until you allow it again.`,
        confirm: "Disconnect app",
        run: async () => {
          await api("/api/me/apps", { method: "DELETE", body: { clientId: a.clientId } });
          await renderApps();
        },
      });
      const home = httpsUrl(a.uri);
      const from = home ? h("a", { href: home.href, target: "_blank", rel: "noopener noreferrer", text: home.host }) : h("code", { text: a.clientId });
      apps.append(
        h(
          "li",
          { className: "row" },
          h(
            "div",
            { className: "row-leading" },
            h("span", { className: "row-icon", "aria-hidden": "true" }, icon("plug")),
            rowMain(a.name, [from, h("span", {}, "Allowed ", time(a.since))]),
          ),
          disconnect,
          review.el,
        ),
      );
    }
    if (!list.length) apps.append(h("li", { className: "row muted" }, "No apps connected yet. ", h("a", { href: "/docs/agents#connect-an-agent", text: "Connect an agent" }), "."));
  }
  const appsCard = sectionCard(
    {
      id: "apps",
      title: "Connected apps",
      subtitle: "Agents connected through the browser over OAuth (such as Claude Code).",
      icon: "plug",
      keywords: "oauth connected apps claude mcp agent disconnect review",
    },
    h("p", { className: "muted small", text: "With review on, an app's board edits become proposals for an editor to accept or reject, and its schematic edits are refused. Review turned on for an organization, folder, or repository still applies when this switch is off." }),
    apps,
  );
  content.append(appsCard);
  await renderApps();
  if (location.hash === "#apps") appsCard.scrollIntoView({ block: "start" });

  // ---- Server admins: sign-up invites
  if (user.admin) await invitesCard(content);

  shell.observe();
}

/** The assistant's card: the user's own Claude API key, saved, replaced or removed (@a s: what's saved now). */
function assistantCard(s: Extract<AiKeyStatus, { on: true }>) {
  const rows = h("ul", { className: "rows", id: "assistant-key", "aria-label": "Your Claude API key" });
  const status = statusLine();
  // (a password field, so it's masked; no password manager should offer to fill or save it)
  const key = field("Claude API key", { id: "assistant-key-input", type: "password", maxlength: "320", placeholder: "sk-ant-api…", autocomplete: "off", "data-1p-ignore": "", "data-lpignore": "true" });
  const save = h("button", { type: "submit", className: "primary" });
  const render = (k: AiKeyInfo | null) => {
    save.textContent = k ? "Replace key" : "Save key";
    if (!k) {
      rows.replaceChildren(h("li", { className: "row muted", text: "No key saved. Your questions use your monthly credits." }));
      return;
    }
    const remove = h("button", { type: "button", className: "link-btn danger", text: "Remove", "aria-label": "Remove your Claude API key" });
    confirmInline(remove, {
      prompt: "Remove your key? Your questions will use your monthly credits again.",
      confirm: "Remove key",
      run: async () => {
        await api("/api/ai/key", { method: "DELETE" });
        render(null);
        status.set("Key removed.");
      },
    });
    rows.replaceChildren(
      h(
        "li",
        { className: "row" },
        h(
          "div",
          { className: "row-leading" },
          h("span", { className: "row-icon", "aria-hidden": "true" }, icon("key")),
          rowMain("Claude API key", [h("code", { text: `sk-ant-…${k.end}` }), h("span", {}, "Added ", time(k.added))]),
        ),
        h("span", { className: "status-pill ok", text: "In use" }),
        remove,
      ),
    );
  };
  render(s.key);
  return sectionCard(
    {
      id: "assistant",
      title: "Assistant",
      subtitle: "Use your own Claude API key instead of your monthly credits.",
      icon: "sparkles",
      keywords: "ai assistant claude anthropic api key credits byok",
    },
    h(
      "p",
      { className: "muted small" },
      "With a key saved, Anthropic bills your account for every question you or your agents ask the assistant. The key is stored encrypted and used only for those questions. Create one in the ",
      h("a", { href: "https://platform.claude.com/settings/keys", target: "_blank", rel: "noopener noreferrer", text: "Claude Console" }),
      ".",
    ),
    rows,
    h(
      "form",
      {
        className: "inline-form",
        onsubmit: async (e: Event) => {
          e.preventDefault();
          const v = key.input.value.trim();
          if (!v) return status.set("Paste your key first.", true);
          save.disabled = true;
          status.set("Checking the key with Anthropic…");
          try {
            const r = await api<AiKeyStatus>("/api/ai/key", { method: "PUT", body: { key: v } });
            key.input.value = "";
            if (r.on) render(r.key);
            status.set("Key saved. Your questions use it from now on.");
          } catch (err) {
            status.set(`Not saved: ${(err as Error).message}`, true);
          } finally {
            save.disabled = false;
          }
        },
      },
      key.el,
      save,
    ),
    status.el,
  );
}

/** @a s as a URL when it's an https one, else null. */
function httpsUrl(s: string | null): URL | null {
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === "https:" ? u : null;
  } catch {
    return null;
  }
}

/** An editor for when invite @a i expires, under its row: a day, to the end of it. @a done(true): it changed. */
function expiryEditor(i: Invite, done: (changed: boolean) => void) {
  const now = new Date();
  const status = statusLine();
  const preview = h("p", { className: "muted small", role: "status" });
  const show = (day: Date) => (preview.textContent = `Expires ${localTime(endOfDay(day))}`);
  const days = calendar("Expires at the end of", {
    // (An expired one: two weeks from today, as a new one has)
    value: i.expiresAt > now.getTime() ? new Date(i.expiresAt) : dayOf(now, 14),
    min: now,
    max: lastWholeDay(new Date(now.getTime() + 365 * 86_400_000)),
    onChange: show,
  });
  show(days.value);
  const save = h("button", { type: "button", className: "primary small", text: "Save" });
  const cancel = h("button", { type: "button", className: "quiet-btn small", text: "Cancel", onclick: () => done(false) });
  save.addEventListener("click", async () => {
    save.disabled = cancel.disabled = true;
    status.set("");
    try {
      await api(`/api/invites/${encodeURIComponent(i.id)}`, { method: "PATCH", body: { expiresAt: endOfDay(days.value).getTime() } });
      done(true);
    } catch (e) {
      status.set(`Couldn't change the expiry: ${(e as Error).message}`, true);
      save.disabled = cancel.disabled = false;
    }
  });
  const el = h("div", { className: "expiry-editor" }, days.el, preview, h("div", { className: "row-actions" }, save, cancel), status.el);
  el.addEventListener("keydown", (e) => e.key === "Escape" && !save.disabled && done(false));
  return { el, focus: days.focus };
}

const inviteCount = (n: number, kind = "") => `${n} ${kind}invite${n === 1 ? "" : "s"}`;

/** "Delete all…": a menu of the kinds of @a invites there are (server: DELETE /api/invites?group=), each confirmed
 *  inline; @a deleted gets how many went. Null for fewer than two: a single one has its row's Delete. */
function deleteInvitesMenu(invites: Invite[], deleted: (n: number) => Promise<void>) {
  if (invites.length < 2) return null;
  const used = invites.filter((i) => i.usesLeft <= 0).length;
  const expired = invites.filter((i) => i.expiresAt <= Date.now()).length;
  const inactive = invites.filter((i) => i.usesLeft <= 0 || i.expiresAt <= Date.now()).length;
  const open = invites.length - inactive;
  const button = h("button", { type: "button", className: "small danger-outline", id: "delete-invites" }, "Delete all…", caret());
  const item = (group: "used" | "expired" | "inactive" | "all", label: string, n: number, prompt: string) =>
    h("button", {
      type: "button",
      "data-group": group,
      className: group === "all" ? "danger" : null,
      text: `${label} (${n})`,
      onclick: () =>
        askInline(menu.el, button, {
          prompt,
          confirm: `Delete ${inviteCount(n)}`,
          run: async () => deleted((await api<{ deleted: number }>(`/api/invites?group=${group}`, { method: "DELETE" })).deleted),
        }),
    });
  const menu = menuButton(button, [
    ...(used ? [item("used", "Used up", used, `Delete ${inviteCount(used, "used-up ")}?`)] : []),
    ...(expired ? [item("expired", "Expired", expired, `Delete ${inviteCount(expired, "expired ")}?`)] : []),
    ...(used && expired ? [item("inactive", "Used up or expired", inactive, `Delete ${inviteCount(inactive, "used-up or expired ")}?`)] : []),
    ...(inactive ? (["separator"] as const) : []),
    item("all", "Every invite", invites.length, `Delete every invite?${open ? ` ${open} active link${open === 1 ? "" : "s"} will stop working.` : ""}`),
  ]);
  return menu.el;
}

/** A server admin's sign-up invite links (/api/invites): made (the link shown once), listed, their expiry changed,
 *  deleted one by one or by kind. */
async function invitesCard(host: HTMLElement) {
  const list = h("ul", { className: "rows", id: "invites", "aria-label": "Invite links" });
  const bulk = h("div", { className: "list-foot-actions" });
  const listStatus = statusLine();
  const shown = h("div", { id: "new-invite", role: "status" });
  const status = statusLine();
  const note = field("Note", { id: "invite-note", maxlength: "200", placeholder: "who it's for" });
  const uses = segmented<"1" | "5" | "25">("Sign-ups", [{ value: "1", label: "1" }, { value: "5", label: "5" }, { value: "25", label: "25" }], "1", () => {});
  const days = segmented<"1" | "7" | "14" | "30">("Valid for", [{ value: "1", label: "1 day" }, { value: "7", label: "7 days" }, { value: "14", label: "14 days" }, { value: "30", label: "30 days" }], "14", () => {});
  async function render() {
    const invites = await api<Invite[]>("/api/invites");
    list.replaceChildren();
    bulk.replaceChildren(
      deleteInvitesMenu(invites, async (n) => {
        await render();
        listStatus.set(`Deleted ${inviteCount(n)}.`);
      }) ?? "",
    );
    for (const i of invites) {
      const usedUp = i.usesLeft <= 0;
      const expired = i.expiresAt <= Date.now();
      const del = h("button", { type: "button", className: "link-btn danger", text: "Delete", "aria-label": `Delete invite ${i.note ?? ""}`.trim() });
      confirmInline(del, {
        prompt: usedUp || expired ? "Delete this invite?" : "Delete this invite? Its link stops working.",
        confirm: "Delete invite",
        run: async () => {
          await api(`/api/invites/${encodeURIComponent(i.id)}`, { method: "DELETE" });
          listStatus.set("");
          await render();
        },
      });
      // (Used up: a later expiry wouldn't make it work again)
      const change = usedUp ? null : h("button", { type: "button", className: "link-btn", text: "Change expiry", "aria-label": `Change expiry of invite ${i.note ?? ""}`.trim(), "aria-expanded": "false", "data-expiry": i.id });
      let editor: ReturnType<typeof expiryEditor> | null = null;
      const close = () => {
        editor?.el.remove();
        editor = null;
        change?.setAttribute("aria-expanded", "false");
        change?.focus();
      };
      change?.addEventListener("click", () => {
        if (editor) return close();
        editor = expiryEditor(i, async (changed) => {
          if (!changed) return close();
          listStatus.set("");
          await render();
          list.querySelector<HTMLElement>(`[data-expiry="${CSS.escape(i.id)}"]`)?.focus();
        });
        change.setAttribute("aria-expanded", "true");
        change.closest("li")!.append(editor.el);
        editor.focus();
      });
      list.append(
        h(
          "li",
          { className: "row" },
          h(
            "div",
            { className: "row-leading" },
            h("span", { className: "row-icon", "aria-hidden": "true" }, icon("mail")),
            rowMain(i.note || "Invite", [`${i.usesLeft} sign-up${i.usesLeft === 1 ? "" : "s"} left`, h("span", {}, expired ? "Expired " : "Expires ", time(i.expiresAt))]),
          ),
          h("span", { className: `status-pill${usedUp || expired ? "" : " pending"}`, text: usedUp ? "Used up" : expired ? "Expired" : `${i.usesLeft} left` }),
          change,
          del,
        ),
      );
    }
    if (!invites.length) list.append(h("li", { className: "row muted", text: "No invites." }));
  }
  host.append(
    sectionCard(
      {
        id: "invites-section",
        title: "Invite people",
        subtitle: "Create single-use or multi-use sign-up links for this invite-only server.",
        icon: "mail",
        badge: h("span", { className: "badge public", text: "Admin" }),
        keywords: "invite signup link admin join onboarding",
      },
      list,
      h("div", { className: "list-foot" }, listStatus.el, bulk),
      shown,
      h(
        "div",
        { className: "setting-block" },
        h("h3", { text: "Create an invite link" }),
        h(
          "form",
          {
            className: "inline-form",
            onsubmit: async (e: Event) => {
              e.preventDefault();
              status.set("");
              try {
                const made = await api<{ code: string; url: string | null }>("/api/invites", {
                  body: { uses: Number(uses.value), days: Number(days.value), note: note.input.value.trim() || null },
                });
                const url = made.url ?? `${location.origin}/join/${made.code}`;
                const box = reveal("The invite link. Copy it now: it won't be shown again.", url, "The invite link");
                shown.replaceChildren(box.el);
                box.select();
                note.input.value = "";
                await render();
              } catch (err) {
                status.set(`Couldn't create an invite link: ${(err as Error).message}`, true);
              }
            },
          },
          note.el,
          h("div", { className: "field" }, h("span", { text: "Sign-ups" }), uses.el),
          h("div", { className: "field" }, h("span", { text: "Valid for" }), days.el),
          h("button", { type: "submit", className: "primary", id: "make-invite", text: "Create invite link" }),
        ),
        status.el,
      ),
    ),
  );
  await render();
}
