// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The editor's Share & Access dialog (#share-dialog): who can open the project (Private or Public, its organization),
// the people on this project and its invite links for its owners (share-people.ts), and the addresses for whoever has
// access: the project's, the current view's, and the Git remote's.

import type { OrgPage, RepoShare, SignInMethods } from "../account-types";
import type { RepoInfo } from "../repo-urls";
import { icon } from "../icons";
import { loadMe } from "../pages/menu";
import { Segmented } from "./controls";
import { loadShare, membershipSection, peopleSections } from "./share-people";

interface RepoAccess {
  signedIn: boolean;
  admin: boolean;
  /** The viewer's own role in this repo alone, if they have one. */
  member: "editor" | "viewer" | null;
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

/** A button that copies @a value and says so; when the browser won't, it selects @a input to copy from. */
function copyButton(label: string, value: () => string, ariaLabel: string, input?: HTMLInputElement) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "share-copy-btn";
  btn.setAttribute("aria-label", ariaLabel);
  const show = (text: string, ic?: "copy" | "check") => btn.replaceChildren(...(ic ? [icon(ic)] : []), Object.assign(document.createElement("span"), { textContent: text }));
  show(label, "copy");
  let timer: ReturnType<typeof setTimeout> | null = null;
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(value());
      show("Copied", "check");
      btn.classList.add("copied");
    } catch {
      input?.select();
      show(input ? "Select & Copy" : "Couldn't copy");
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      show(label, "copy");
      btn.classList.remove("copied");
    }, 1800);
  });
  return btn;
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

  const btn = copyButton("Copy", () => value, ariaLabel, input);
  const box = document.createElement("div");
  box.className = "share-input-group";
  box.append(input, btn);
  row.append(lbl, box);
  return row;
}

/** What the dialog knows by now. @a access null: nothing yet, or @a failed says why not. */
interface Shown {
  access: RepoAccess | null;
  orgPage?: OrgPage | null;
  share?: RepoShare | null;
  signup?: SignInMethods["signup"];
  /** The viewer's handle. */
  me?: string | null;
  failed?: string;
}

const sectionTitle = (text: string) => Object.assign(document.createElement("h4"), { className: "share-section-title", textContent: text });
const note = (text: string) => Object.assign(document.createElement("p"), { className: "share-note", textContent: text });

export class ShareDialog {
  private readonly dialog: HTMLDialogElement;
  private readonly body: HTMLDivElement;
  private readonly settingsLink: HTMLAnchorElement;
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
    titleWrap.append(icon("share"), Object.assign(document.createElement("h3"), { textContent: "Share & access", id: "share-dialog-title", tabIndex: -1, autofocus: true }));
    this.dialog.setAttribute("aria-labelledby", "share-dialog-title");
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
    const settingsLink = (this.settingsLink = document.createElement("a"));
    settingsLink.hidden = true;
    settingsLink.className = "share-foot-link";
    settingsLink.href = `${repo.url}/-/settings`;
    settingsLink.append(icon("settings"), Object.assign(document.createElement("span"), { textContent: "Settings" }));
    const copyLink = copyButton("Copy Project Link", () => `${location.origin}${this.repo.url}`, `Copy project link for ${repo.name}`);
    const doneBtn = document.createElement("button");
    doneBtn.type = "button";
    doneBtn.className = "primary-btn";
    doneBtn.textContent = "Done";
    doneBtn.addEventListener("click", () => this.dialog.close());
    foot.append(settingsLink, copyLink, doneBtn);

    const wrap = document.createElement("div");
    wrap.className = "share-shell";
    wrap.append(head, this.body, foot);
    this.dialog.append(wrap);
    this.dialog.addEventListener("click", (e) => {
      if (e.target === this.dialog) this.dialog.close();
    });
    document.body.append(this.dialog);
  }

  /** The project can't be opened anymore: what the dialog says would be wrong. */
  close() {
    this.dialog.close();
  }

  async open() {
    this.renderBase({ access: null });
    if (!this.dialog.open) this.dialog.showModal();
    const apiBase = `/api/repos/${encodePath(this.repo.path)}`;
    try {
      const [freshRepo, access] = await Promise.all([fetchJson<RepoInfo>(apiBase), fetchJson<RepoAccess>(`${apiBase}/-/access`)]);
      this.repo = freshRepo;
      const [orgPage, share, methods, me] = await Promise.all([
        // (An organization's page is only its members')
        access.signedIn ? fetchJson<OrgPage>(`/api/orgs/${encodeURIComponent(this.repo.org)}`).catch(() => null) : null,
        access.admin ? loadShare(this.repo) : null,
        access.admin ? fetchJson<SignInMethods>("/api/sign-in-methods") : null,
        access.member ? loadMe() : null,
      ]);
      this.renderBase({ access, orgPage, share, signup: methods?.signup, me: me?.user?.handle ?? null });
    } catch (e) {
      this.renderBase({ access: null, failed: (e as Error).message });
    }
  }

  private renderBase({ access, orgPage = null, share = null, signup, me = null, failed }: Shown) {
    this.settingsLink.hidden = !access?.admin;
    const repo = this.repo;
    const projectUrl = `${location.origin}${repo.url}`;
    const gitUrl = `${location.origin}${repo.gitUrl}`;
    const currentUrl = location.href;
    const showCurrent = currentUrl !== projectUrl;

    const linksSection = document.createElement("div");
    linksSection.className = "share-section";
    linksSection.append(
      sectionTitle("Direct links"),
      note(repo.visibility === "public" ? "Opening these doesn't change who has access." : "Only people who have access can open these."),
      copyRow("Project link", projectUrl, `Copy project link for ${repo.name}`),
      ...(showCurrent ? [copyRow("Current view", currentUrl, "Copy link to current view")] : []),
      copyRow("Git remote", gitUrl, `Copy Git remote URL for ${repo.name}`),
    );

    const accessSection = document.createElement("div");
    accessSection.className = "share-section";
    accessSection.append(sectionTitle("Who has access"));
    const orgName = orgPage?.org.name ?? repo.org;

    if (failed !== undefined) {
      const again = Object.assign(document.createElement("button"), { type: "button", textContent: "Try Again" });
      again.addEventListener("click", () => void this.open());
      const bar = document.createElement("div");
      bar.className = "share-people-bar";
      bar.setAttribute("role", "alert");
      bar.append(note(`Couldn't load who has access: ${failed}`), again);
      accessSection.append(bar);
    } else if (!access) {
      accessSection.append(note("Loading access details…"));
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
              visStatus.textContent = isPub ? "Public: anyone with the link can view." : `Private: only members of ${orgName} and people on this project can open it.`;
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
          Object.assign(document.createElement("span"), { className: "share-vis-label", textContent: "Visibility" }),
          visControl.el,
        );
        accessSection.append(visRow);
        if (why) accessSection.append(note(why));
        accessSection.append(visStatus);
      } else {
        const pill = document.createElement("div");
        pill.className = "share-vis-readonly";
        pill.append(
          icon(effectivePublic ? "globe" : "lock"),
          Object.assign(document.createElement("span"), {
            textContent: effectivePublic
              ? "Public: anyone with the link can view this project."
              : `Private: only members of ${orgName}${repo.folder ? ` (or folder ${repo.folder})` : ""} and people on this project can open it.`,
          }),
        );
        accessSection.append(pill);
      }

      // The organization's members and the folder's, with where to change them
      const peopleBar = document.createElement("div");
      peopleBar.className = "share-people-bar";
      const count = orgPage?.members?.length;
      const says = [
        ...(count === undefined ? [] : [`${count === 1 ? "The one member" : `All ${count} members`} of ${orgName} can open this project.`]),
        ...(repo.folder && access.admin ? [`So can the members of the folder ${repo.folder}.`] : []),
      ];
      const orgLink = document.createElement("a");
      orgLink.className = "share-inline-link";
      orgLink.href = `/${encodeURIComponent(repo.org)}#members`;
      orgLink.textContent = "Manage members";
      peopleBar.append(note(says.join(" ")), ...(orgPage?.role === "owner" ? [orgLink] : []));
      if (repo.folder && access.admin) {
        const folderLink = document.createElement("a");
        folderLink.className = "share-inline-link";
        folderLink.href = `/${encodePath(`${repo.org}/${repo.folder}`)}#members`;
        folderLink.textContent = "Folder access";
        peopleBar.append(folderLink);
      }
      if (says.length) accessSection.append(peopleBar);
    }

    const people = share ? peopleSections(repo, orgPage, share, copyRow, signup) : access?.member && me ? [membershipSection(repo, access.member, me)] : [];
    this.body.replaceChildren(accessSection, ...people, linksSection);
  }
}
