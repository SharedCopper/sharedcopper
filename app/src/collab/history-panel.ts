// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The History panel (B1, plans/parity.md): every version of the board, newest first (one per op group
// the server sequenced, with who made it, when and what it did), named versions marked, consecutive
// changes by one person within a few minutes grouped. Clicking a version shows the board as it was
// then, read-only, in place of the live board, with a bar that says so; the live board keeps
// receiving everyone's edits meanwhile (this page's own edits that are still on their way stay
// pending), and nobody else sees anything. From the bar: name the version, restore it (as a new
// change everyone gets, which Ctrl+Z undoes), or go back to the live board.
//
// Server side: GET /api/boards/<id>/history (pages), PUT/DELETE .../history/names/<seq>, GET
// .../history/<seq>/restore; a version's board is .../download?format=native&seq=<seq>
// (docs/design/collab-protocol.md, "History").

import type { CoreClient } from "../client";
import type { BoardView } from "../view";
import type { HistoryPage, VersionInfo, VersionName } from "./protocol";
import type { CollabSession } from "./session";
import "./history-panel.css";

/** Changes by one person this close together are one row. */
const GROUP_MS = 5 * 60_000;
const PAGE = 50;

// ---- Times: local first, 12-hour with the zone; UTC one tap away

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short" });
const dateFmt = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" });

function timeParts(t: number) {
  const parts = timeFmt.formatToParts(new Date(t));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return { hm: `${get("hour")}:${get("minute")}`, period: get("dayPeriod").toUpperCase(), zone: get("timeZoneName") };
}

/** "2:41 PM PST", with the date ("2026-11-24 2:41 PM PST") when it is not today. */
export function localTime(t: number, now = Date.now()) {
  const p = timeParts(t);
  const day = dateFmt.format(new Date(t));
  return `${day === dateFmt.format(new Date(now)) ? "" : `${day} `}${p.hm} ${p.period} ${p.zone}`;
}

/** "2:41–2:44 PM PST" (newest last), with the date when it is not today. */
export function localRange(from: number, to: number, now = Date.now()) {
  const a = timeParts(from);
  const b = timeParts(to);
  if (a.hm === b.hm && a.period === b.period) return localTime(to, now);
  const day = dateFmt.format(new Date(to));
  const date = day === dateFmt.format(new Date(now)) ? "" : `${day} `;
  return a.period === b.period && a.zone === b.zone
    ? `${date}${a.hm}–${b.hm} ${b.period} ${b.zone}`
    : `${date}${a.hm} ${a.period}–${b.hm} ${b.period} ${b.zone}`;
}

/** "21:41Z" */
export const utcTime = (t: number) => `${new Date(t).toISOString().slice(11, 16)}Z`;

/** Who made a version: their name then; the client's id for changes from before names were kept. */
export function authorOf(v: VersionInfo) {
  if (v.author) return v.author;
  return v.clientId ? `Unnamed user (${v.clientId.slice(0, 8)})` : "Unnamed user";
}

const isRestore = (v: VersionInfo) => v.source?.what === "Restore";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Rows of the list: consecutive versions by one author within GROUP_MS (named versions and
 *  restores stand alone). Newest first, as the versions are. */
export function groupVersions(versions: VersionInfo[]) {
  const rows: VersionInfo[][] = [];
  for (const v of versions) {
    const row = rows[rows.length - 1];
    const oldest = row?.[row.length - 1];
    if (
      row &&
      oldest &&
      !v.name &&
      !row[0].name &&
      !isRestore(v) &&
      !isRestore(row[0]) &&
      v.seq > 0 &&
      authorOf(v) === authorOf(row[0]) &&
      oldest.at - v.at <= GROUP_MS
    )
      row.push(v);
    else rows.push([v]);
  }
  return rows;
}

export interface HistoryDeps {
  client: CoreClient;
  session: CollabSession;
  view: BoardView;
  /** The board's stage: the bar goes over its canvas. */
  stage: HTMLElement;
  /** Where the list goes (the panel's body). */
  root: HTMLElement;
  doc: string;
  /** The board's file stem, and its project file, to load a version as the live board was. */
  name: string;
  pro?: ArrayBuffer;
  /** This user's name (who named a version). */
  user: string;
  colorFor(name: string): string;
  status(text: string): void;
  /** While a version is shown the page's editing is off (tools, keys, panels). */
  setReadOnly(on: boolean): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...children: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

export class HistoryPanel {
  /** The version shown instead of the live board, or null. */
  previewing: number | null = null;
  versions: VersionInfo[] = [];
  private names = new Map<number, VersionName>();
  private namesFrom: VersionName[] | null = null;
  private next: number | null = null;
  private loaded = false;
  private loading: Promise<void> | null = null;
  private readonly expanded = new Set<number>();
  /** The version board the canvas shows, and the live one to go back to. */
  private versionBoard = 0;
  private readonly liveBoard: number;
  private token = 0;
  private readonly bar: HTMLElement;
  private barMode: "view" | "confirm" | "name" = "view";
  private showUtc = false;
  private busy = false;
  private readonly deps: HistoryDeps;
  private readonly api: string;

  constructor(deps: HistoryDeps) {
    this.deps = deps;
    this.api = `/api/boards/${encodeURIComponent(deps.doc)}/history`;
    this.liveBoard = deps.view.shownBoard;
    this.bar = el("div", { className: "history-bar", hidden: true });
    this.bar.setAttribute("role", "region");
    this.bar.setAttribute("aria-label", "Version preview");
    this.bar.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (this.barMode !== "view") this.setBarMode("view");
      else void this.backToLive();
    });
    deps.stage.append(this.bar);
    deps.root.replaceChildren(el("p", { className: "empty-note" }, "Loading history…"));
    deps.session.onVersion((v) => {
      if (!this.loaded) return;
      if (this.versions.some((x) => x.seq === v.seq)) return;
      const name = this.names.get(v.seq);
      this.versions.unshift(name ? { ...v, name: name.name } : v);
      this.render();
    });
    deps.session.onChange(() => {
      if (deps.session.names === this.namesFrom || !deps.session.names) return;
      this.namesFrom = deps.session.names;
      this.setNames(deps.session.names);
    });
  }

  /** The panel was opened: load the newest page once. */
  open() {
    if (!this.loaded && !this.loading) this.loading = this.loadPage().finally(() => (this.loading = null));
    return this.loading ?? Promise.resolve();
  }

  private async loadPage() {
    const before = this.loaded ? this.next : null;
    if (this.loaded && before === null) return;
    const res = await fetch(`${this.api}?limit=${PAGE}${before !== null ? `&before=${before}` : ""}`);
    if (!res.ok) {
      this.deps.root.replaceChildren(el("p", { className: "empty-note" }, `Couldn't load history (error ${res.status}).`));
      return;
    }
    const page = (await res.json()) as HistoryPage;
    const known = new Set(this.versions.map((v) => v.seq));
    this.versions.push(...page.versions.filter((v) => !known.has(v.seq)));
    this.versions.sort((a, b) => b.seq - a.seq);
    this.next = page.next;
    this.loaded = true;
    this.setNames(this.namesFrom ?? page.names);
  }

  private setNames(names: VersionName[]) {
    this.names = new Map(names.map((n) => [n.seq, n]));
    for (const v of this.versions) {
      const n = this.names.get(v.seq);
      if (n) v.name = n.name;
      else delete v.name;
    }
    this.render();
    if (this.previewing !== null && this.barMode === "view") this.renderBar();
  }

  private version(seq: number) {
    return this.versions.find((v) => v.seq === seq);
  }

  // ---- The list

  render() {
    if (!this.loaded) return;
    const list = el("ol", { className: "history-list" });
    list.setAttribute("aria-label", "Versions, newest first");
    const live = this.deps.session.serverSeq;
    for (const row of groupVersions(this.versions)) {
      const head = row[0];
      const li = el("li", { className: "history-item" });
      li.append(this.rowButton(row, head.seq === live));
      if (row.length > 1) {
        const open = this.expanded.has(head.seq);
        const toggle = el("button", { type: "button", className: "history-expand" }, open ? "Hide earlier versions" : `Show all ${row.length} versions`);
        toggle.setAttribute("aria-expanded", String(open));
        toggle.addEventListener("click", () => {
          if (open) this.expanded.delete(head.seq);
          else this.expanded.add(head.seq);
          this.render();
        });
        li.append(toggle);
        if (open) {
          const sub = el("ol", { className: "history-sublist" });
          for (const v of row) sub.append(el("li", {}, this.rowButton([v], v.seq === live)));
          li.append(sub);
        }
      }
      list.append(li);
    }
    const children: Node[] = [list];
    if (!this.versions.length) children.unshift(el("p", { className: "empty-note" }, "No versions yet."));
    if (this.next !== null) {
      const more = el("button", { type: "button", className: "full-btn history-more" }, "Show older versions");
      more.addEventListener("click", () => {
        more.disabled = true;
        void this.loadPage();
      });
      children.push(more);
    }
    // Keep the scroll position and the focused row across a re-render
    const focusedSeq = (document.activeElement as HTMLElement | null)?.dataset?.seq;
    const scroll = this.deps.root.scrollTop;
    this.deps.root.replaceChildren(...children);
    this.deps.root.scrollTop = scroll;
    if (focusedSeq) this.deps.root.querySelector<HTMLElement>(`[data-seq="${focusedSeq}"]`)?.focus();
  }

  /** One row: a single version, or a group (shown by its newest). */
  private rowButton(row: VersionInfo[], live: boolean) {
    const head = row[0];
    const oldest = row[row.length - 1];
    const author = authorOf(head);
    const b = el("button", { type: "button", className: "history-row" });
    b.dataset.seq = String(head.seq);
    if (this.previewing === head.seq) b.setAttribute("aria-current", "true");
    const swatch = el("span", { className: "swatch" });
    swatch.style.background = head.seq === 0 && !head.author ? "var(--muted)" : this.deps.colorFor(author);
    const when = row.length > 1 ? localRange(oldest.at, head.at) : localTime(head.at);
    const top = el("span", { className: "history-row-top" }, swatch, el("span", { className: "history-author" }, author), el("span", { className: "history-time" }, when));
    const summary = row.length > 1 ? `${this.summaryOf(head)} · ${row.length} versions` : this.summaryOf(head);
    const parts: Node[] = [top, el("span", { className: "history-summary" }, summary)];
    if (head.name) parts.unshift(el("span", { className: "history-name" }, head.name));
    const meta = el("span", { className: "history-seq" }, live ? `Version ${head.seq} · live` : `Version ${head.seq}`);
    parts.push(meta);
    b.append(...parts);
    b.setAttribute(
      "aria-label",
      `${head.name ? `${head.name}, ` : ""}version ${head.seq}${live ? " (live)" : ""}, ${author}, ${when}: ${summary}`,
    );
    b.addEventListener("click", () => void this.preview(head.seq));
    return b;
  }

  /** What a version did; a restore names the version it restored ("Restored version 12 (Rev A)"). */
  private summaryOf(v: VersionInfo) {
    if (!isRestore(v) || !v.source) return v.summary;
    const name = this.names.get(v.source.seq)?.name;
    return `Restored version ${v.source.seq}${name ? ` (${name})` : ""}`;
  }

  // ---- Preview

  /** Show version @a seq read-only in place of the live board. */
  async preview(seq: number) {
    const token = ++this.token;
    const first = this.previewing === null;
    this.previewing = seq;
    this.barMode = "view";
    this.renderBar(true);
    this.render();
    if (first) this.deps.setReadOnly(true);
    try {
      const res = await fetch(`/api/boards/${encodeURIComponent(this.deps.doc)}/download?format=native&seq=${seq}`);
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      const pcb = await res.arrayBuffer();
      if (token !== this.token) return;
      // A copy of the project file: the request hands its buffers over to the Worker
      const pro = this.deps.pro?.slice(0);
      const { board } = await this.deps.client.request("kicadweb.board.v1.OpenVersion", { name: this.deps.name, pcb, pro });
      if (token !== this.token) {
        await this.deps.client.request("kicadweb.board.v1.CloseVersion", { board });
        return;
      }
      const old = this.versionBoard;
      await this.deps.view.showBoard(board);
      this.versionBoard = board;
      if (old) await this.deps.client.request("kicadweb.board.v1.CloseVersion", { board: old });
      if (token === this.token) this.renderBar();
    } catch (e) {
      if (token !== this.token) return;
      this.deps.status(`Couldn't load version ${seq}: ${e instanceof Error ? e.message : e}`);
      await this.backToLive();
    }
  }

  /** Back to the live board (the page's editing comes back). */
  async backToLive() {
    if (this.previewing === null) return;
    ++this.token;
    this.previewing = null;
    this.bar.hidden = true;
    const old = this.versionBoard;
    this.versionBoard = 0;
    if (this.deps.view.shownBoard !== this.liveBoard) await this.deps.view.showBoard(this.liveBoard);
    if (old) await this.deps.client.request("kicadweb.board.v1.CloseVersion", { board: old });
    this.deps.setReadOnly(false);
    this.render();
  }

  private setBarMode(mode: HistoryPanel["barMode"]) {
    this.barMode = mode;
    this.renderBar();
  }

  /** The bar over the canvas: which version is shown, and what can be done with it. */
  private renderBar(loading = false) {
    const seq = this.previewing;
    if (seq === null) return;
    const v = this.version(seq);
    const name = this.names.get(seq)?.name;
    this.bar.hidden = false;
    const text = el("div", { className: "history-bar-text" });
    text.setAttribute("aria-live", "polite");
    text.append(el("strong", {}, loading ? `Loading version ${seq}…` : `Viewing version ${seq} (read-only, only you see this)`));
    if (v) {
      const time = el("button", { type: "button", className: "history-time-btn" }, this.showUtc ? `${localTime(v.at)} (${utcTime(v.at)})` : localTime(v.at));
      time.setAttribute("aria-pressed", String(this.showUtc));
      time.setAttribute("aria-label", this.showUtc ? `${localTime(v.at)}, ${utcTime(v.at)}: hide UTC` : `${localTime(v.at)}: show UTC`);
      time.addEventListener("click", () => {
        this.showUtc = !this.showUtc;
        this.renderBar();
        this.bar.querySelector<HTMLElement>(".history-time-btn")?.focus();
      });
      text.append(" · ", time, ` · ${authorOf(v)}`);
    }
    if (name) text.append(el("span", { className: "history-bar-name" }, name));
    const actions = el("div", { className: "history-bar-actions" });
    const button = (label: string, onClick: () => void, cls = "") => {
      const b = el("button", { type: "button", className: cls }, label);
      b.addEventListener("click", onClick);
      b.disabled = this.busy || loading;
      return b;
    };
    if (this.barMode === "confirm") {
      actions.append(
        el("span", { className: "history-bar-question" }, `Replace the live board with version ${seq} for everyone? This adds a new version and can be undone with Ctrl+Z.`),
        button("Restore for everyone", () => void this.restore(seq), "primary-btn"),
        button("Cancel", () => this.setBarMode("view")),
      );
    } else if (this.barMode === "name") {
      const input: HTMLInputElement = document.createElement("input");
      input.type = "text";
      input.value = name ?? "";
      input.maxLength = 100;
      input.className = "history-name-input";
      input.placeholder = "e.g. Sent to fab";
      input.setAttribute("aria-label", `Name for version ${seq}`);
      input.spellcheck = false;
      const save = () => void this.saveName(seq, input.value);
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          save();
        }
      });
      actions.append(input, button("Save", save, "primary-btn"), button("Cancel", () => this.setBarMode("view")));
      queueMicrotask(() => input.focus());
    } else {
      if (name) {
        actions.append(button("Rename", () => this.setBarMode("name")), button("Remove name", () => void this.removeName(seq)));
      } else actions.append(button("Add name", () => this.setBarMode("name")));
      actions.append(button("Restore", () => this.setBarMode("confirm"), "primary-btn"), button("Back to live", () => void this.backToLive()));
    }
    this.bar.replaceChildren(text, actions);
    if (this.barMode === "confirm") this.bar.querySelector<HTMLButtonElement>(".primary-btn")?.focus();
  }

  // ---- Names and restore

  private async saveName(seq: number, name: string) {
    const clean = name.replace(/\s+/g, " ").trim();
    if (!clean) {
      this.deps.status("Enter a version name.");
      return;
    }
    this.busy = true;
    try {
      const res = await fetch(`${this.api}/names/${seq}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: clean, by: this.deps.user }),
      });
      const body = (await res.json().catch(() => ({}))) as { names?: VersionName[]; error?: string };
      if (!res.ok || !body.names) throw new Error(body.error ?? `HTTP ${res.status}`);
      this.namesFrom = body.names;
      this.busy = false;
      this.barMode = "view";
      this.setNames(body.names);
      this.deps.status(`Named version ${seq} "${clean}".`);
    } catch (e) {
      this.busy = false;
      this.deps.status(`Couldn't name version ${seq}: ${e instanceof Error ? e.message : e}`);
      this.renderBar();
    }
  }

  private async removeName(seq: number) {
    this.busy = true;
    try {
      const res = await fetch(`${this.api}/names/${seq}`, { method: "DELETE" });
      const body = (await res.json().catch(() => ({}))) as { names?: VersionName[]; error?: string };
      if (!res.ok || !body.names) throw new Error(body.error ?? `HTTP ${res.status}`);
      this.namesFrom = body.names;
      this.busy = false;
      this.setNames(body.names);
      this.deps.status(`Removed name from version ${seq}.`);
    } catch (e) {
      this.busy = false;
      this.deps.status(`Couldn't remove the name from version ${seq}: ${e instanceof Error ? e.message : e}`);
      this.renderBar();
    }
  }

  /** Restore version @a seq for everyone: one new change of this user's (Ctrl+Z undoes it). */
  async restore(seq: number) {
    this.busy = true;
    this.renderBar();
    this.deps.status(`Restoring version ${seq}…`);
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        // This page's own edits reach the server first: the restore is computed against them
        await this.deps.session.settled(15_000);
        const res = await fetch(`${this.api}/${seq}/restore`);
        const body = (await res.json().catch(() => ({}))) as { seq?: number; ops?: Parameters<CollabSession["restore"]>[2]; error?: string };
        if (!res.ok || !body.ops || body.seq === undefined) throw new Error(body.error ?? `HTTP ${res.status}`);
        const r = await this.deps.session.restore(seq, body.seq, body.ops);
        if (r.ok) {
          this.busy = false;
          await this.backToLive();
          this.deps.status(
            r.ops
              ? `Restored version ${seq} for everyone (${plural(r.ops, "item")} changed). Press Ctrl+Z to undo.`
              : `The live board already matches version ${seq}.`,
          );
          return;
        }
        if (!r.stale) throw new Error(r.error);
      }
      throw new Error("the board kept changing. Try again");
    } catch (e) {
      this.busy = false;
      this.barMode = "view";
      this.renderBar();
      this.deps.status(`Couldn't restore version ${seq}: ${e instanceof Error ? e.message : e}`);
    }
  }
}
