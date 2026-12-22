// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A library's history: its versions, newest first (one per op group, consecutive ones by one person together, as the
// board's History panel groups them), and Restore, which brings a version back as a change of this user's: everyone gets
// it, and one undo takes it back.
//
// Server side: /api/projects/<id>/library/history?path=<library>, or /api/me/libraries/history?path=<library> for one of
// the user's own (server/src/main.ts historyApi()).

import { authorOf, groupVersions, localRange, localTime, plural, utcTime } from "../collab/history-panel";
import type { ApplyOp, HistoryPage, VersionInfo } from "../collab/protocol";
import type { CollabSession } from "../collab/session";
import { api, h } from "../pages/ui";

export class LibraryHistory {
  private versions: VersionInfo[] = [];
  private next: number | null = null;
  private loaded = false;
  private confirming: number | null = null;
  private cancel: HTMLButtonElement | null = null;
  private readonly list = h("ol", { className: "lib-versions" });
  private readonly more = h("button", { type: "button", text: "Show older", hidden: true, onclick: () => void this.load(true) });
  private readonly note = h("p", { className: "empty-note", role: "status", hidden: true });

  constructor(
    private readonly session: CollabSession,
    /** The history's address on the server, the library's path, and whether it's the user's own (nobody else's too). */
    private readonly where: { history: string; path: string; own: boolean },
    host: HTMLDetailsElement,
    private readonly status: (text: string) => void,
  ) {
    host.append(this.note, this.list, this.more);
    host.addEventListener("toggle", () => host.open && !this.loaded && void this.load(false));
    session.onVersion((v) => {
      // (Also before the first page is here: load() puts them together)
      this.versions.unshift(v);
      this.render();
    });
    let readOnly = session.readOnly;
    session.onChange(() => {
      if (session.readOnly === readOnly) return;
      readOnly = session.readOnly;
      this.render();
    });
  }

  private url(rest = "", query: Record<string, string> = {}) {
    return `${this.where.history}${rest}?${new URLSearchParams({ path: this.where.path, ...query })}`;
  }

  private say(text: string) {
    this.note.textContent = text;
    this.note.hidden = !text;
  }

  private async load(older: boolean) {
    this.more.disabled = true;
    if (!older) this.say("Loading history…");
    try {
      const page = await api<HistoryPage>(this.url("", older && this.next !== null ? { before: String(this.next) } : {}));
      const have = new Set(this.versions.map((v) => v.seq));
      this.versions = [...this.versions, ...page.versions.filter((v) => !have.has(v.seq))].sort((a, b) => b.seq - a.seq);
      this.next = page.next;
      this.loaded = true;
      this.say("");
      this.render();
    } catch (e) {
      this.say(`The history didn't load: ${(e as Error).message}`);
    } finally {
      this.more.disabled = false;
    }
  }

  private render() {
    if (!this.loaded) return;
    this.more.hidden = this.next === null;
    this.list.replaceChildren(...groupVersions(this.versions).map((g, i) => this.row(g, i === 0)));
  }

  /** Versions by one person, newest first; @a latest: the library as it is now. */
  private row(group: VersionInfo[], latest: boolean) {
    const v = group[0];
    const oldest = group[group.length - 1];
    const what = v.name ?? (group.length > 1 ? `${v.summary}, and ${plural(group.length - 1, "more change")}` : v.summary);
    const item = h(
      "li",
      { className: "lib-version" },
      h("div", { className: "lib-version-what", text: what }),
      h("div", { className: "lib-version-who" }, `${authorOf(v)}, `, h("span", { "aria-label": `${localRange(oldest.at, v.at)} (${utcTime(v.at)})`, text: localRange(oldest.at, v.at) }), latest && " (now)"),
    );
    if (latest || this.session.readOnly || this.session.ended) return item;
    if (this.confirming !== v.seq) {
      item.append(h("button", { type: "button", "aria-label": `Restore the version of ${localTime(v.at)}: ${what}`, text: "Restore…", onclick: () => this.confirm(v.seq) }));
      return item;
    }
    const no = h("button", { type: "button", text: "Cancel", onclick: () => this.confirm(null) });
    const yes = h("button", { type: "button", className: "primary-btn", text: "Restore", onclick: () => void this.restore(v.seq) });
    item.append(h("div", { className: "lib-actions", role: "group", "aria-label": "Restore this version" }, h("p", { className: "lib-confirm", text: `Bring this version back${this.where.own ? "" : " for everyone"}? You can undo this.` }), no, yes));
    this.cancel = no;
    return item;
  }

  private confirm(seq: number | null) {
    this.confirming = seq;
    this.render();
    // (Focus on the safe answer: Enter right after the first click mustn't confirm)
    if (seq !== null) this.cancel?.focus();
  }

  private async restore(seq: number) {
    this.confirm(null);
    try {
      // (Someone may edit between the server's answer and here: ask again)
      for (let tries = 0; tries < 5; tries++) {
        await this.session.settled();
        const plan = await api<{ seq: number; ops: ApplyOp[] }>(this.url(`/${seq}/restore`));
        const r = await this.session.restore(seq, plan.seq, plan.ops);
        if (r.ok) return this.status(r.ops ? "Version restored" : "Nothing changed since that version");
        if (!r.stale) throw new Error(r.error);
      }
      throw new Error("the library keeps changing: try again in a moment");
    } catch (e) {
      this.status(`Restore failed: ${(e as Error).message}`);
    }
  }
}
