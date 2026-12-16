// SPDX-License-Identifier: AGPL-3.0-or-later
//
// /settings: the signed-in user's account. Their name; passkeys (add, remove); the sign-in methods linked to it
// (GitHub, Google, the server's OIDC providers: link, unlink); API tokens for git and scripts (made, shown once,
// revoked); what the account uses of the server's quotas (usage.ts); and for server admins, sign-up invite links. Nothing here may leave the account without a way in:
// the last passkey or linked method can't be removed.

import type { ConnectedApp, Me, Settings, SignInMethods } from "../account-types";
import { personalKind, setPersonalKind } from "../thumbnail";
import { PERSONAL_KINDS, THUMBNAIL_HINTS, THUMBNAIL_LABELS, type PersonalKind } from "../thumbnail-kinds";
import { isSyncedToSystem, loadThemePrefs, saveThemePrefs, withSystemSync, type CanvasThemeMode, type ThemePrefs } from "../theme";
import { agentReviewControl } from "./agent-review";
import { authClient } from "./auth-client";
import { loginUrl } from "./menu";
import { api, card, confirmInline, field, h, reveal, roleLabel, rowMain, segmented, statusLine, time, toSlug, toggle, unwrap } from "./ui";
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
  const methods = await api<SignInMethods>("/api/sign-in-methods");
  main.append(h("header", { className: "page-head" }, h("h1", { text: "Settings" })));

  // ---- Profile
  const name = field("Name", { id: "profile-name", value: user.name, maxlength: "100", autocomplete: "name" });
  const profileStatus = statusLine();
  main.append(
    card(
      "Profile",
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
      user.handle ? h("p", { className: "muted small" }, "Your handle is ", h("a", { href: `/${user.handle}`, text: user.handle }), ". People invite you to their organizations with it.") : null,
      profileStatus.el,
    ),
  );

  // ---- Editor appearance: PCB and schematic light/dark modes, and system sync (theme.ts)
  let themePrefs: ThemePrefs = await loadThemePrefs();
  const themeStatus = statusLine();
  const applyThemePrefs = async (next: ThemePrefs) => {
    themePrefs = next;
    pcbTheme.set(next.pcb);
    schTheme.set(next.schematic);
    syncBoth.set(isSyncedToSystem(next));
    try {
      await saveThemePrefs(next);
      themeStatus.set("Saved.");
    } catch (err) {
      themeStatus.set(`Not saved: ${(err as Error).message}`, true);
    }
  };
  const syncBoth = toggle("Sync both editors to system light/dark mode", isSyncedToSystem(themePrefs), (on) => {
    void applyThemePrefs(withSystemSync(on));
  });
  const pcbTheme = segmented<CanvasThemeMode>(
    "PCB editor theme",
    [
      { value: "dark", label: "Dark (darkfield)" },
      { value: "light", label: "Light (brightfield)" },
      { value: "system", label: "System" },
    ],
    themePrefs.pcb,
    (v) => void applyThemePrefs({ ...themePrefs, pcb: v }),
  );
  const schTheme = segmented<CanvasThemeMode>(
    "Schematic editor theme",
    [
      { value: "light", label: "Light (brightfield)" },
      { value: "dark", label: "Dark (darkfield)" },
      { value: "system", label: "System" },
    ],
    themePrefs.schematic,
    (v) => void applyThemePrefs({ ...themePrefs, schematic: v }),
  );
  main.append(
    card(
      "Editor appearance",
      h("p", {
        className: "muted",
        text: "Choose darkfield or brightfield canvases for the PCB and schematic editors. By default, PCBs are dark and schematics are light.",
      }),
      syncBoth.el,
      h(
        "div",
        { className: "theme-grid" },
        h("div", { className: "field" }, h("span", { text: "PCB editor" }), pcbTheme.el),
        h("div", { className: "field" }, h("span", { text: "Schematic editor" }), schTheme.el),
      ),
      themeStatus.el,
    ),
  );

  // ---- Thumbnails: what the lists' project thumbnails show for this user (thumbnail.ts)
  const mine = await personalKind();
  const thumbHint = h("p", { className: "muted small" });
  const thumbStatus = statusLine();
  const sayThumb = (k: PersonalKind | null) =>
    (thumbHint.textContent = k
      ? THUMBNAIL_HINTS[k] + (/^(iso|pcb)-/.test(k) ? " Projects without a PCB show Main part." : "")
      : "Each project shows the thumbnail chosen in its repository settings (Automatic by default).");
  sayThumb(mine);
  main.append(
    card(
      "Thumbnails",
      h("p", { className: "muted", text: "Choose what project thumbnails show in your project lists. Picking a view overrides each project's choice, including uploaded images." }),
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
  );

  // ---- Usage: the quotas of the user's own org (an org's members see its usage on its page)
  const own = me.orgs.find((o) => o.personal);
  if (own) main.append(usageCard(own.slug, "What your personal repos use on this server. Your organizations show theirs on their own pages. Reaching a limit never deletes or locks anything, and downloads always work."));

  // ---- Sign-in: passkeys and linked providers, rendered together (the last one can't go)
  const signIn = h("div");
  const signInStatus = statusLine();
  main.append(card("Signing in", h("p", { className: "muted", text: "Passkeys and linked accounts you can sign in with. You always need at least one way in." }), signIn, signInStatus.el));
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
      keys.append(h("li", { className: "row" }, rowMain(p.name || "Passkey", [h("span", {}, "Added ", time(ms(p.createdAt))), last ? keep : null]), remove));
    }
    if (!passkeys.length) keys.append(h("li", { className: "row muted", text: "No passkeys yet." }));
    const add = h("button", {
      type: "button",
      id: "add-passkey",
      text: "Add a passkey",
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
    });

    const available = [...(methods.github ? ["github"] : []), ...(methods.google ? ["google"] : []), ...methods.oidc.map((p) => p.id)];
    const accounts = h("ul", { className: "rows", id: "linked", "aria-label": "Linked accounts" });
    for (const id of available) {
      const a = providers.find((x) => x.providerId === id);
      if (a) {
        // (better-auth keeps an account's last linked account whatever passkeys it has)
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
        accounts.append(h("li", { className: "row" }, rowMain(providerName(id), [h("span", {}, "Linked ", time(ms(a.createdAt))), held]), unlink));
      } else {
        const link = h("button", {
          type: "button",
          className: "quiet-btn",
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
    // (Passkeys off: PUBLIC_URL isn't set; then nobody has one either)
    signIn.replaceChildren();
    if (methods.passkey || passkeys.length) signIn.append(h("h3", { text: "Passkeys" }), keys);
    if (methods.passkey) signIn.append(add);
    if (available.length) signIn.append(h("h3", { text: "Linked accounts" }), accounts);
  }
  const linkError = new URLSearchParams(location.search).get("error");
  if (linkError) signInStatus.set(`Linking didn't finish (${linkError.replace(/_/g, " ")}).`, true);
  await renderSignIn();

  // ---- Organizations: the user's, and a new shared one (POST /api/orgs: they become its owner)
  const orgList = h("ul", { className: "rows", id: "orgs", "aria-label": "Your organizations" });
  for (const o of me.orgs)
    orgList.append(
      h(
        "li",
        { className: "row" },
        rowMain([h("a", { href: `/${o.slug}`, text: o.name }), h("span", { className: "handle", text: o.slug })], o.personal ? ["Your personal organization"] : []),
        h("span", { className: "badge", text: roleLabel[o.role] }),
      ),
    );
  const orgName = field("Name", { id: "org-name", maxlength: "100", placeholder: "Acme Engineering" });
  const orgSlug = field("Slug", { id: "org-slug", maxlength: "39", placeholder: "acme-eng" });
  const orgStatus = statusLine();
  // The slug follows the name until it's typed in itself
  let slugTyped = false;
  orgName.input.addEventListener("input", () => {
    if (!slugTyped) orgSlug.input.value = toSlug(orgName.input.value);
  });
  orgSlug.input.addEventListener("input", () => (slugTyped = orgSlug.input.value !== ""));
  main.append(
    h(
      "section",
      { className: "card", id: "organizations" },
      h("h2", { text: "Organizations" }),
      orgList,
      h("h3", { text: "New organization" }),
      h("p", { className: "muted", text: "A shared place for repositories, with its own members. You'll be its owner. Its slug is its address: /slug." }),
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
  );
  if (location.hash === "#new-org") orgName.input.focus();

  // ---- API tokens
  const tokens =h("ul", { className: "rows", id: "tokens", "aria-label": "API tokens" });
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
    // Each token's settings (agent review: plans/mcp-agents.md step 5a)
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
          rowMain(k.name ?? "Token", [
            h("code", { text: `${k.start ?? "scp_"}…` }),
            h("span", {}, k.expiresAt ? "Expires " : "Never expires", k.expiresAt ? time(ms(k.expiresAt)) : null),
            h("span", {}, k.lastRequest ? "Last used " : "Not used yet", k.lastRequest ? time(ms(k.lastRequest)) : null),
          ]),
          revoke,
          review.el,
        ),
      );
    }
    if (!r.apiKeys.length) tokens.append(h("li", { className: "row muted", text: "No tokens yet." }));
  }
  main.append(
    card(
      "API tokens",
      h("p", { className: "muted" }, "For Git over HTTPS (the token is the password), scripts (", h("code", { text: "Authorization: Bearer <token>" }), "), and agents over MCP. A token has the same access as your account."),
      h("p", { className: "muted small", text: "With review on, an agent using that token can't change a board directly: each change becomes a proposal that an editor accepts or rejects in the board editor." }),
      tokens,
      shown,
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
  );
  await renderTokens();

  // ---- Connected apps: agents that signed in through the browser (OAuth for MCP: plans/mcp-agents.md step 8)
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
      // Its home page, linked only when it's https (it's the app's own claim)
      const home = httpsUrl(a.uri);
      const from = home ? h("a", { href: home.href, target: "_blank", rel: "noopener noreferrer", text: home.host }) : h("code", { text: a.clientId });
      apps.append(h("li", { className: "row" }, rowMain(a.name, [from, h("span", {}, "Allowed ", time(a.since))]), disconnect, review.el));
    }
    if (!list.length) apps.append(h("li", { className: "row muted" }, "No apps connected yet. ", h("a", { href: "/docs/agents#connect-an-agent", text: "Connect an agent" }), "."));
  }
  const appsCard = card(
    "Connected apps",
    h("p", { className: "muted", text: "Agents you connected by signing in through the browser, such as Claude Code. Each has the same access as your account." }),
    h("p", { className: "muted small", text: "With review on, an app's board edits become proposals for an editor to accept or reject, and its schematic edits are refused. Review turned on for an organization, folder, or repository still applies when this switch is off." }),
    apps,
  );
  appsCard.id = "apps";
  main.append(appsCard);
  await renderApps();
  // Opened at /settings#apps (the consent page's link): bring it into view once it has its height
  if (location.hash === "#apps") appsCard.scrollIntoView({ block: "start" });

  // ---- Server admins: sign-up invites
  if (user.admin) await invitesCard(main);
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

/** A server admin's sign-up invite links (/api/invites): made (the link shown once), listed, deleted. */
async function invitesCard(main: HTMLElement) {
  const list = h("ul", { className: "rows", id: "invites", "aria-label": "Invite links" });
  const shown = h("div", { id: "new-invite", role: "status" });
  const status = statusLine();
  const note = field("Note", { id: "invite-note", maxlength: "200", placeholder: "who it's for" });
  const uses = segmented<"1" | "5" | "25">("Sign-ups", [{ value: "1", label: "1" }, { value: "5", label: "5" }, { value: "25", label: "25" }], "1", () => {});
  const days = segmented<"1" | "7" | "14" | "30">("Valid for", [{ value: "1", label: "1 day" }, { value: "7", label: "7 days" }, { value: "14", label: "14 days" }, { value: "30", label: "30 days" }], "14", () => {});
  async function render() {
    const invites = await api<Invite[]>("/api/invites");
    list.replaceChildren();
    for (const i of invites) {
      const del = h("button", { type: "button", className: "link-btn danger", text: "Delete", "aria-label": `Delete invite ${i.note ?? ""}`.trim() });
      confirmInline(del, {
        prompt: "Delete this invite? Its link stops working.",
        confirm: "Delete invite",
        run: async () => {
          await api(`/api/invites/${encodeURIComponent(i.id)}`, { method: "DELETE" });
          await render();
        },
      });
      list.append(
        h(
          "li",
          { className: "row" },
          rowMain(i.note || "Invite", [`${i.usesLeft} sign-up${i.usesLeft === 1 ? "" : "s"} left`, h("span", {}, "Expires ", time(i.expiresAt))]),
          del,
        ),
      );
    }
    if (!invites.length) list.append(h("li", { className: "row muted", text: "No invites open." }));
  }
  main.append(
    card(
      "Invite people",
      h("p", { className: "muted", text: "Sign-up is invite-only. Send someone a link: they open it and create their account." }),
      list,
      shown,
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
  );
  await render();
}
