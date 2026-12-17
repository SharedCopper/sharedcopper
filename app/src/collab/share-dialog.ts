// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The editor's Share & Access dialog (#share-dialog): one-click copy for the project link, current view link,
// and Git remote URL; live Private / Public visibility toggle for repository owners; inline invite-by-handle
// for organization owners; and direct links to Manage members and Repository settings.

import type { OrgPage, OrgRole } from "../account-types";
import type { RepoInfo } from "../repo-urls";
import { icon } from "../pages/icons";
import { Segmented } from "./controls";

interface RepoAccess {
  signedIn: boolean;
  admin: boolean;
}

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { accept: "application/json", ...(init?.body ? { "content-type": "application/json" } : {}), ...(init?.headers ?? {}) },
  });
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(body?.error ?? `${res.status} ${res.statusText}`);
  return body as T;
}

function copyRow(label: string, value: string, ariaLabel: string) {
  const row = document.createElement("div");
  row.className = "share-row";
  const lbl = document.createElement("span");
  lbl.className = "share-row-label";
  lbl.textContent = label;
  const input = document.createElement("input");
  input.type = "text";
  input.readOnly = true;
  input.value = value;
  input.className = "share-url-input mono";
  input.setAttribute("aria-label", label);
  input.addEventListener("focus", () => input.select());

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "share-copy-btn";
  btn.setAttribute("aria-label", ariaLabel);
  btn.append(icon("copy"), Object.assign(document.createElement("span"), { textContent: "Copy" }));
  let timer: ReturnType<typeof setTimeout> | null = null;
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(value);
      btn.replaceChildren(icon("check"), Object.assign(document.createElement("span"), { textContent: "Copied" }));
      btn.classList.add("copied");
    } catch {
      input.select();
      btn.replaceChildren(Object.assign(document.createElement("span"), { textContent: "Select & copy" }));
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      btn.replaceChildren(icon("copy"), Object.assign(document.createElement("span"), { textContent: "Copy" }));
      btn.classList.remove("copied");
    }, 1800);
  });

  const box = document.createElement("div");
  box.className = "share-input-group";
  box.append(input, btn);
  row.append(lbl, box);
  return row;
}

export class ShareDialog {
  private readonly dialog: HTMLDialogElement;
  private readonly body: HTMLDivElement;
  private repo: RepoInfo;

  constructor(
    repo: RepoInfo,
    private readonly onVisibilityChange: (isPublic: boolean) => void,
  ) {
    this.repo = repo;
    this.dialog = document.createElement("dialog");
    this.dialog.id = "share-dialog";
    this.dialog.className = "share-dialog";

    const head = document.createElement("div");
    head.className = "dialog-head";
    const titleWrap = document.createElement("div");
    titleWrap.className = "share-head-title";
    titleWrap.append(icon("share"), Object.assign(document.createElement("h3"), { textContent: "Share & access" }));
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "icon-btn share-close";
    closeBtn.setAttribute("aria-label", "Close share dialog");
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", () => this.dialog.close());
    head.append(titleWrap, closeBtn);

    this.body = document.createElement("div");
    this.body.className = "share-body";

    const foot = document.createElement("div");
    foot.className = "share-foot";
    const settingsLink = document.createElement("a");
    settingsLink.className = "share-foot-link";
    settingsLink.href = `${repo.url}/-/settings`;
    settingsLink.append(icon("settings"), Object.assign(document.createElement("span"), { textContent: "Repository settings" }));
    const doneBtn = document.createElement("button");
    doneBtn.type = "button";
    doneBtn.className = "primary-btn";
    doneBtn.textContent = "Done";
    doneBtn.addEventListener("click", () => this.dialog.close());
    foot.append(settingsLink, doneBtn);

    const wrap = document.createElement("div");
    wrap.className = "share-shell";
    wrap.append(head, this.body, foot);
    this.dialog.append(wrap);
    this.dialog.addEventListener("click", (e) => {
      if (e.target === this.dialog) this.dialog.close();
    });
    document.body.append(this.dialog);
  }

  async open() {
    this.renderBase(null, null);
    if (!this.dialog.open) this.dialog.showModal();
    const apiBase = `/api/repos/${encodePath(this.repo.path)}`;
    try {
      const [freshRepo, access] = await Promise.all([
        fetchJson<RepoInfo>(apiBase).catch(() => this.repo),
        fetchJson<RepoAccess>(`${apiBase}/-/access`).catch(() => ({ signedIn: false, admin: false })),
      ]);
      this.repo = freshRepo;
      const orgPage = access.signedIn ? await fetchJson<OrgPage>(`/api/orgs/${encodeURIComponent(this.repo.org)}`).catch(() => null) : null;
      this.renderBase(access, orgPage);
    } catch {
      // Base links stay usable even if access details fail
    }
  }

  private renderBase(access: RepoAccess | null, orgPage: OrgPage | null) {
    const repo = this.repo;
    const projectUrl = `${location.origin}${repo.url}`;
    const gitUrl = `${location.origin}${repo.gitUrl}`;
    const currentUrl = location.href;
    const showCurrent = currentUrl !== projectUrl;

    const linksSection = document.createElement("div");
    linksSection.className = "share-section";
    linksSection.append(
      Object.assign(document.createElement("div"), { className: "share-section-title", textContent: "Links" }),
      copyRow("Project link", projectUrl, `Copy project link for ${repo.name}`),
      ...(showCurrent ? [copyRow("Current view", currentUrl, "Copy link to current view")] : []),
      copyRow("Git remote", gitUrl, `Copy Git remote URL for ${repo.name}`),
    );

    const accessSection = document.createElement("div");
    accessSection.className = "share-section";
    accessSection.append(Object.assign(document.createElement("div"), { className: "share-section-title", textContent: "Visibility & access" }));

    if (!access) {
      accessSection.append(Object.assign(document.createElement("p"), { className: "share-note", textContent: "Loading access details…" }));
    } else {
      const apiBase = `/api/repos/${encodePath(repo.path)}`;
      const why =
        orgPage && !orgPage.publicRepos
          ? "This server doesn't allow public repositories."
          : orgPage && !orgPage.org.allowPublicRepos
            ? `${orgPage.org.name} doesn't allow public repositories.`
            : undefined;
      const effectivePublic = repo.visibility === "public" && !why;

      const visStatus = document.createElement("div");
      visStatus.className = "share-status";
      visStatus.setAttribute("role", "status");

      if (access.admin && orgPage) {
        const visControl = new Segmented<"private" | "public">(
          "Repository visibility",
          [
            ["private", "Private"],
            ["public", "Public"],
          ],
          repo.visibility,
          async (next) => {
            visStatus.textContent = "Saving…";
            visStatus.classList.remove("error");
            try {
              this.repo = await fetchJson<RepoInfo>(apiBase, { method: "PATCH", body: JSON.stringify({ visibility: next }) });
              const isPub = this.repo.visibility === "public" && !why;
              this.onVisibilityChange(isPub);
              visStatus.textContent = isPub ? "Public: anyone with the link can view." : `Private: only ${repo.org}'s members can access.`;
            } catch (err) {
              visControl.set(this.repo.visibility);
              visStatus.textContent = `Not changed: ${(err as Error).message}`;
              visStatus.classList.add("error");
            }
          },
        );
        if (why) visControl.disable("public", true);
        const visRow = document.createElement("div");
        visRow.className = "share-vis-row";
        visRow.append(
          Object.assign(document.createElement("span"), { className: "share-vis-label", textContent: "Who can view" }),
          visControl.el,
        );
        accessSection.append(visRow);
        if (why) {
          const note = document.createElement("p");
          note.className = "share-note";
          note.textContent = why;
          accessSection.append(note);
        }
        accessSection.append(visStatus);
      } else {
        const pill = document.createElement("div");
        pill.className = "share-vis-readonly";
        pill.append(
          icon(effectivePublic ? "globe" : "lock"),
          Object.assign(document.createElement("span"), {
            textContent: effectivePublic
              ? "Public — anyone with the link can view this project."
              : `Private — only members of ${repo.org}${repo.folder ? ` (or folder ${repo.folder})` : ""} can access.`,
          }),
        );
        accessSection.append(pill);
      }

      // Org / Folder links + inline quick invite for org owners
      const peopleBar = document.createElement("div");
      peopleBar.className = "share-people-bar";
      const memberCount = orgPage?.members?.length;
      const peopleSummary = document.createElement("span");
      peopleSummary.className = "share-note";
      peopleSummary.textContent =
        memberCount !== undefined
          ? `${orgPage!.org.name} · ${memberCount} member${memberCount === 1 ? "" : "s"}`
          : `Organization: ${repo.org}`;
      const orgLink = document.createElement("a");
      orgLink.className = "share-inline-link";
      orgLink.href = `/${encodeURIComponent(repo.org)}#members`;
      orgLink.textContent = "Manage members";
      peopleBar.append(peopleSummary, orgLink);
      if (repo.folder) {
        const folderLink = document.createElement("a");
        folderLink.className = "share-inline-link";
        folderLink.href = `/${encodePath(`${repo.org}/${repo.folder}`)}#members`;
        folderLink.textContent = "Folder access";
        peopleBar.append(folderLink);
      }
      accessSection.append(peopleBar);

      if (orgPage?.role === "owner") {
        const inviteForm = document.createElement("form");
        inviteForm.className = "share-invite-form";
        const handleInput = document.createElement("input");
        handleInput.type = "text";
        handleInput.placeholder = "Invite by handle (e.g. alice)";
        handleInput.maxLength = 40;
        handleInput.spellcheck = false;
        handleInput.autocomplete = "off";
        handleInput.setAttribute("aria-label", "Invite member by handle");

        let role: OrgRole = "editor";
        const roleSeg = new Segmented<OrgRole>(
          "Invite role",
          [
            ["viewer", "Viewer"],
            ["editor", "Editor"],
            ["owner", "Owner"],
          ],
          role,
          (r) => (role = r),
        );

        const inviteBtn = document.createElement("button");
        inviteBtn.type = "submit";
        inviteBtn.className = "primary-btn";
        inviteBtn.textContent = "Invite";

        const inviteStatus = document.createElement("div");
        inviteStatus.className = "share-status";
        inviteStatus.setAttribute("role", "status");

        inviteForm.addEventListener("submit", async (e) => {
          e.preventDefault();
          const who = handleInput.value.trim().replace(/^@/, "");
          if (!who) {
            inviteStatus.textContent = "Type a teammate's handle.";
            inviteStatus.classList.add("error");
            return;
          }
          inviteBtn.disabled = true;
          inviteStatus.textContent = "Sending invitation…";
          inviteStatus.classList.remove("error");
          try {
            await fetchJson(`/api/orgs/${encodeURIComponent(repo.org)}/invitations`, {
              method: "POST",
              body: JSON.stringify({ handle: who, role }),
            });
            handleInput.value = "";
            inviteStatus.textContent = `Invited @${who} as ${role}. They can accept on their home page or in Settings.`;
          } catch (err) {
            inviteStatus.textContent = `Couldn't invite: ${(err as Error).message}`;
            inviteStatus.classList.add("error");
          } finally {
            inviteBtn.disabled = false;
          }
        });

        const inviteRow = document.createElement("div");
        inviteRow.className = "share-invite-row";
        inviteRow.append(handleInput, roleSeg.el, inviteBtn);
        inviteForm.append(
          Object.assign(document.createElement("div"), { className: "share-section-title", textContent: `Invite to ${orgPage.org.name}` }),
          inviteRow,
          inviteStatus,
        );
        accessSection.append(inviteForm);
      }
    }

    this.body.replaceChildren(linksSection, accessSection);
  }
}
