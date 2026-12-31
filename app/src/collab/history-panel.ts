// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The History panel (B1, plans/parity.md): every version of a board or a schematic (history-subject.ts),
// newest first (one per op group the server sequenced, with who made it, when and what it did), named
// versions marked, consecutive changes by one person within a few minutes grouped. Clicking a version
// shows the design as it was then, read-only, in place of the live one, with a bar that says so; the live one keeps
// receiving everyone's edits meanwhile (this page's own edits that are still on their way stay
// pending), and nobody else sees anything. From the bar: name the version, restore it (as a new
// change everyone gets, which Ctrl+Z undoes), compare it with the live one, or go back to that.
//
// B1b: each row's menu compares that version with now, reverts it, or starts choosing versions to
// replay; the canvas's context menu restores the area of a box selection, or the selection, to a
// version picked here. Every one of them shows its visual diff first (the design it makes, drawn with
// KiCad's diff colours, removed items as ghosts; the counts, skipped items and conflicts in the panel)
// and asks inline; once its group is sequenced the page runs DRC (or ERC) and the panel says what the
// operation left (dangling tracks, unconnected items, net changes), ringed on the canvas.
//
// Server side: GET /api/boards/<id>/history (pages), PUT/DELETE .../history/names/<seq>, POST
// .../history/plan (every operation's ops and diff), GET .../history/plans/<id>/board (its result)
// (docs/design/collab-protocol.md, "History").

import { iconSvg } from "../icons";
import { conflictText, diffLists, followsText, isHistoryOp, mergedFrom, netChangeText, reportSummary, sourceText, versionsText, type OpMarker, type OpReport } from "./history-report";
import { documentFrom, type HistorySubject, type PlacedItem } from "./history-subject";
import { Segmented } from "./controls";
import { PopupMenu } from "./menu";
import type { Box, HistoryPage, HistoryPlan, PlanRequest, VersionInfo, VersionName } from "./protocol";
import type { CollabSession } from "./session";
import "./history-panel.css";

/** Changes by one person this close together are one row. */
const GROUP_MS = 5 * 60_000;
const PAGE = 50;
/** Items listed per kind of change before "and N more". */
const LIST_MAX = 6;
/** Items listed on one sheet before "and N more". */
const PLACE_MAX = 12;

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

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The undo shortcut as this platform writes it (the page takes Ctrl or Cmd). */
export const UNDO_KEY = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "⌘Z" : "Ctrl+Z";

/** Rows of the list: consecutive versions by one author within GROUP_MS (named versions and history
 *  operations stand alone). Newest first, as the versions are. A version that only filled the zones an edit left goes with
 *  that edit: the row's newest is then the edit with its fills. */
export function groupVersions(versions: VersionInfo[]) {
  const alone = (e: VersionInfo[]) => e.some((v) => !!v.name || sourceText(v.source) !== undefined || v.seq === 0);
  const rows: VersionInfo[][][] = [];
  for (const e of withFills(versions)) {
    const row = rows[rows.length - 1];
    const newer = row?.[row.length - 1];
    if (newer && !alone(e) && !alone(row[0]) && authorOf(editOf(e)) === authorOf(editOf(newer)) && editOf(newer).at - editOf(e).at <= GROUP_MS) row.push(e);
    else rows.push([e]);
  }
  return rows.map((row) => row.flat());
}

/** @a versions (newest first), each edit after the versions that only filled what it left. */
export function withFills(versions: VersionInfo[]) {
  const edits: VersionInfo[][] = [];
  let fills: VersionInfo[] = [];
  for (const v of versions) {
    fills.push(v);
    if (v.follows) continue;
    edits.push(fills);
    fills = [];
  }
  if (fills.length) edits.push(fills); // (their edit is on the next page of the history)
  return edits;
}

/** The newest edit of a row: not the fill that followed it. */
const editOf = (row: VersionInfo[]) => row.find((v) => !v.follows) ?? row[0];

export interface HistoryDeps {
  subject: HistorySubject;
  session: CollabSession;
  /** The canvas's stage: the bar goes over its canvas. */
  stage: HTMLElement;
  /** Where the list goes (the panel's body). */
  root: HTMLElement;
  /** The document as its history names it ("sch:<project>"). */
  doc: string;
  /** This user's name (who named a version). */
  user: string;
  colorFor(name: string): string;
  status(text: string): void;
  /** While a version is shown the page's editing is off (tools, keys, panels). */
  setReadOnly(on: boolean): void;
  /** Open the panel (it may be collapsed) and load it. */
  reveal(): void;
  /** The page that makes a copy of the project as it was at a version. null: this person can't make one. */
  copyUrl(seq: number): string | null;
}

/** The items whose history the canvas's menu shows at once (the server takes as many). */
export const HISTORY_ITEMS = 50;

/** The list showing only the versions that touched some items. */
interface ItemsHistory {
  kiids: string[];
  /** One item's name, once the server said it. */
  label?: string;
  versions: VersionInfo[];
  next: number | null;
  loaded: boolean;
}

/** What a restore picked from the canvas restores: an area, or items. */
export type RestoreScope = { area: Box } | { kiids: string[] };

/**
 * A plan another panel shows with History's preview (the MCAD panel's proposals): its title for the bar and
 * the action that applies it ("Apply 3 for everyone").
 */
export interface ExternalPlan {
  title: string;
  apply: { label: string; run(): void };
}

/** A plan on screen: the request (null: another panel's plan), the server's answer, and the document loaded beside the live one. */
interface PlanView {
  req: PlanRequest | null;
  plan: HistoryPlan | null;
  /** The plan's result (or, comparing, the version) in the core, 0 while loading. */
  board: number;
  external?: ExternalPlan;
}

export type ReportState = (OpReport & { title: string }) | { check: OpReport["check"]; title: string; running: true };

/** The card saying what an operation left (DRC or ERC after it), with its Dismiss button. @a goTo: a marker's row goes
 *  to it. */
export function reportCard(r: ReportState, dismiss: () => void, goTo?: (m: OpMarker) => void) {
  const sec = el("section", { className: "history-report" });
  sec.setAttribute("aria-label", `${r.check} after the change`);
  sec.setAttribute("aria-live", "polite");
  sec.append(el("h3", {}, r.title));
  if ("running" in r) {
    sec.append(el("p", { className: "empty-note" }, `Running ${r.check}…`));
    return sec;
  }
  sec.append(el("p", { className: "history-report-summary" }, reportSummary(r)));
  const ul = el("ul", { className: "history-report-list" });
  for (const m of [...r.dangling, ...r.unconnected, ...r.other].slice(0, 12))
    ul.append(el("li", { className: m.severity === "error" ? "sev-error" : "sev-warning" }, goTo ? placeButton(m.description, () => goTo(m)) : m.description));
  if (ul.childElementCount) sec.append(ul);
  // Net changes are not DRC violations: the nets KiCad's commit set, listed apart
  if (r.netChanges.length) {
    sec.append(el("h4", {}, plural(r.netChanges.length, "net change")));
    const nets = el("ul", { className: "history-netchanges" });
    for (const n of r.netChanges.slice(0, 6)) nets.append(el("li", {}, netChangeText(n)));
    sec.append(nets);
  }
  const b = el("button", { type: "button" }, "Dismiss");
  b.dataset.focus = "dismiss-report";
  b.addEventListener("click", dismiss);
  sec.append(b);
  return sec;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...children: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

/** Something in a list that is somewhere on the canvas: pressing it goes there. */
function placeButton(label: string, go: () => void) {
  const b = el("button", { type: "button", className: "history-place" }, label);
  b.addEventListener("click", go);
  return b;
}

/** Do the zones have to be filled after @a plan? A version comes back with its own fills, and so does what one last version
 *  changed; the others put items on a board that has changed since. */
const refills = (plan: HistoryPlan) => plan.mode === "merge" || plan.mode === "replay" || (plan.mode === "revert" && plan.target !== plan.seq);

export class HistoryPanel {
  /** The version shown instead of the live document, or null. */
  previewing: number | null = null;
  /** A plan's diff on screen (restore, revert, replay, compare), or null. */
  planView: PlanView | null = null;
  /** Choosing: the version an area or a selection goes back to, or the versions to replay. */
  choosing: { kind: "pick"; scope: RestoreScope } | { kind: "replay"; seqs: Set<number> } | null = null;
  /** What DRC (or ERC) found after the last operation of this page's, until dismissed. */
  report: ReportState | null = null;
  versions: VersionInfo[] = [];
  /** The last diff drawn: shapes, the Worker's time to draw it and the server's to plan it, ms (tests). */
  lastDiff: { shapes: number; ms: number; planMs: number } | null = null;
  private names = new Map<number, VersionName>();
  private namesFrom: VersionName[] | null = null;
  private next: number | null = null;
  /** The list shows only these items' versions (null: all of the document's). */
  only: ItemsHistory | null = null;
  private onlyTimer: ReturnType<typeof setTimeout> | undefined;
  private loaded = false;
  private loading: Promise<void> | null = null;
  private readonly expanded = new Set<number>();
  /** The version the core has beside the live document. */
  private beside = 0;
  private token = 0;
  private readonly bar: HTMLElement;
  private barMode: "view" | "confirm" | "name" = "view";
  private showUtc = false;
  private busy = false;
  private readOnly = false;
  private readonly deps: HistoryDeps;
  readonly subject: HistorySubject;
  private readonly api: string;
  private readonly menu = new PopupMenu(document.body);
  /** What the section over the list showed last: a new one scrolls the panel to it. */
  private headKey = "";

  constructor(deps: HistoryDeps) {
    this.deps = deps;
    this.subject = deps.subject;
    this.api = deps.subject.api;
    this.bar = el("div", { className: "history-bar", hidden: true });
    this.bar.setAttribute("role", "region");
    this.bar.setAttribute("aria-label", "Version preview");
    this.bar.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (this.planView === null && this.barMode !== "view") this.setBarMode("view");
      else void this.backToLive();
    });
    deps.root.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !this.choosing) return;
      e.preventDefault();
      this.stopChoosing();
    });
    deps.stage.append(this.bar);
    deps.root.replaceChildren(el("p", { className: "empty-note" }, "Loading history…"));
    deps.session.onVersion((v) => {
      if (!this.loaded) return;
      if (this.versions.some((x) => x.seq === v.seq)) return;
      const name = this.names.get(v.seq);
      this.versions.unshift(name ? { ...v, name: name.name } : v);
      this.render();
      // (Whether it touched the items listed, and what it did to them, the server knows)
      if (!this.only) return;
      clearTimeout(this.onlyTimer);
      this.onlyTimer = setTimeout(() => void this.loadItems(), 400);
    });
    deps.session.onChange(() => {
      if (deps.session.names === this.namesFrom || !deps.session.names) return;
      this.namesFrom = deps.session.names;
      this.setNames(deps.session.names);
    });
  }

  /** A version or a diff is on screen instead of the live document's editing. */
  get active() {
    return this.previewing !== null || this.planView !== null;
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

  // ---- One item's versions, or a few'

  /** List only the versions that touched @a kiids, each with what it did to them (from the canvas's menu). */
  async showItems(kiids: string[]) {
    if (this.active) await this.backToLive();
    this.choosing = null;
    const only: ItemsHistory = { kiids, versions: [], next: null, loaded: false };
    this.only = only;
    this.deps.reveal();
    await this.open();
    if (this.only !== only) return;
    this.render();
    await this.loadItems();
    if (this.only !== only) return;
    this.deps.root.querySelector<HTMLElement>(".history-row")?.focus({ preventScroll: true });
    // (It opened with less in it)
    this.deps.root.closest(".history-panel")?.scrollIntoView({ block: "nearest" });
  }

  showAll() {
    this.only = null;
    clearTimeout(this.onlyTimer);
    this.render();
  }

  /** The newest page of the items' versions again, or (@a older) the next one. */
  private async loadItems(older = false) {
    const only = this.only;
    if (!only) return;
    let before = older ? only.next : null;
    try {
      // (This page's own edits reach the server first: they are in the list too)
      if (!older) await this.deps.session.settled(5_000).catch(() => undefined);
      for (;;) {
        const res = await fetch(`${this.api}?limit=${PAGE}${only.kiids.map((k) => `&item=${encodeURIComponent(k)}`).join("")}${before !== null ? `&before=${before}` : ""}`);
        const page = (await res.json().catch(() => ({}))) as HistoryPage & { error?: string };
        if (this.only !== only) return;
        if (!res.ok) throw new Error(page.error ?? `HTTP ${res.status}`);
        const got = new Set(page.versions.map((v) => v.seq));
        only.versions = [...only.versions.filter((v) => !got.has(v.seq)), ...page.versions].sort((a, b) => b.seq - a.seq);
        if (older || !only.loaded) only.next = page.next;
        if (page.items) {
          only.kiids = page.items.kiids;
          only.label = page.items.label ?? only.label;
        }
        // (A page can hold nothing but a zone's refills, which aren't listed)
        if (page.versions.length || page.next === null) break;
        before = page.next;
      }
      only.loaded = true;
      this.render();
    } catch (e) {
      if (this.only !== only) return;
      this.deps.status(`Couldn't load this history: ${e instanceof Error ? e.message : e}`);
      if (only.loaded) this.render();
      else this.showAll();
    }
  }

  /** The items listed, as a title or a button names them: "R5", "3 items". */
  private onlyName(only: ItemsHistory) {
    return only.label ?? (only.kiids.length === 1 ? "this item" : `${only.kiids.length} items`);
  }

  private setNames(names: VersionName[]) {
    this.names = new Map(names.map((n) => [n.seq, n]));
    for (const v of [...this.versions, ...(this.only?.versions ?? [])]) {
      const n = this.names.get(v.seq);
      if (n) v.name = n.name;
      else delete v.name;
    }
    this.render();
    if (this.previewing !== null && this.barMode === "view") this.renderBar();
  }

  private version(seq: number) {
    return this.versions.find((v) => v.seq === seq) ?? this.only?.versions.find((v) => v.seq === seq);
  }

  private nameOf = (seq: number) => this.names.get(seq)?.name;

  // ---- The list

  render() {
    if (!this.loaded) return;
    const list = el("ol", { className: "history-list" });
    const { only } = this;
    list.setAttribute("aria-label", only ? `Versions that changed ${this.onlyName(only)}, newest first` : "Versions, newest first");
    const live = this.deps.session.serverSeq;
    for (const row of only ? only.versions.map((v) => [v]) : groupVersions(this.versions)) {
      const head = row[0];
      const li = el("li", { className: "history-item" });
      li.append(this.rowLine(row, head.seq === live));
      const edits = withFills(row);
      if (edits.length > 1) {
        const open = this.expanded.has(head.seq) || (this.choosing?.kind === "replay" && row.some((v) => this.choosing?.kind === "replay" && this.choosing.seqs.has(v.seq) && v !== editOf(row)));
        const toggle = el("button", { type: "button", className: "history-expand" }, open ? "Hide earlier versions" : `Show all ${edits.length} versions`);
        toggle.setAttribute("aria-expanded", String(open));
        toggle.addEventListener("click", () => {
          if (open) this.expanded.delete(head.seq);
          else this.expanded.add(head.seq);
          this.render();
        });
        li.append(toggle);
        if (open) {
          const sub = el("ol", { className: "history-sublist" });
          for (const e of edits) sub.append(el("li", {}, this.rowLine(e, e[0].seq === live)));
          li.append(sub);
        }
      }
      list.append(li);
    }
    const children: Node[] = [];
    const head = this.headSection();
    if (head) children.push(head);
    if (only) {
      children.push(el("div", { className: "history-only" }, el("h3", {}, `History of ${this.onlyName(only)}`), this.button("Show full history", () => this.showAll(), "", "show-all")));
      if (!only.versions.length) children.push(el("p", { className: "empty-note" }, only.loaded ? "No versions yet." : "Loading history…"));
    } else if (!this.versions.length) children.push(el("p", { className: "empty-note" }, "No versions yet."));
    children.push(list);
    if ((only ? only.next : this.next) !== null) {
      const more = el("button", { type: "button", className: "full-btn history-more" }, "Show older versions");
      more.addEventListener("click", () => {
        more.disabled = true;
        void (only ? this.loadItems(true) : this.loadPage());
      });
      children.push(more);
    }
    // Keep the scroll position and the focused control across a re-render
    const focused = document.activeElement as HTMLElement | null;
    const focusKey = focused && this.deps.root.contains(focused) ? focused.dataset.focus : undefined;
    const scroll = this.deps.root.scrollTop;
    this.deps.root.replaceChildren(...children);
    const key = head || only ? `${only?.kiids.join() ?? ""}:${head?.className}:${this.choosing?.kind ?? ""}:${this.planView?.plan?.id ?? ""}:${this.report?.title ?? ""}:${this.report && "running" in this.report}` : "";
    this.deps.root.scrollTop = key && key !== this.headKey ? 0 : scroll;
    this.headKey = key;
    if (focusKey) this.deps.root.querySelector<HTMLElement>(`[data-focus="${focusKey}"]`)?.focus();
  }

  /** One row: its button (a single version, or a group shown by its newest) and its menu button. */
  private rowLine(row: VersionInfo[], live: boolean) {
    const line = el("div", { className: "history-row-line" });
    line.append(this.rowButton(row, live));
    const head = row[0];
    if (this.choosing?.kind !== "replay") {
      const more = el("button", { type: "button", className: "history-row-menu" });
      more.innerHTML = iconSvg("more");
      more.dataset.focus = `menu-${head.seq}`;
      more.setAttribute("aria-label", `More actions for version ${head.seq}`);
      more.setAttribute("aria-haspopup", "menu");
      more.addEventListener("click", (e) => {
        e.stopPropagation();
        this.openRowMenu(row, more);
      });
      line.append(more);
    }
    return line;
  }

  private rowButton(row: VersionInfo[], live: boolean) {
    const head = row[0];
    const oldest = row[row.length - 1];
    const edit = editOf(row);
    const edits = withFills(row).length;
    const author = authorOf(edit);
    const b = el("button", { type: "button", className: "history-row" });
    b.dataset.seq = String(head.seq);
    b.dataset.focus = `row-${head.seq}`;
    const replaying = this.choosing?.kind === "replay" ? this.choosing.seqs : null;
    if (replaying) {
      // Choosing versions to replay: the row is a toggle (the upload is not a change to replay)
      b.setAttribute("aria-pressed", String(replaying.has(edit.seq)));
      b.disabled = head.seq === 0;
    } else if (this.previewing === head.seq || this.planView?.req?.seq === head.seq || this.planView?.req?.seqs?.includes(edit.seq))
      b.setAttribute("aria-current", "true");
    const swatch = el("span", { className: "swatch" });
    swatch.style.background = head.seq === 0 && !head.author ? "var(--muted)" : this.deps.colorFor(author);
    const when = edits > 1 ? localRange(oldest.at, edit.at) : localTime(edit.at);
    const top = el("span", { className: "history-row-top" }, swatch, el("span", { className: "history-author" }, author), el("span", { className: "history-time" }, when));
    if (replaying) top.prepend(el("span", { className: "history-check" }));
    const did = this.summaryOf(edit);
    const summary = edits > 1 ? `${did} · ${edits} versions` : did;
    const parts: Node[] = [top, el("span", { className: "history-summary" }, summary)];
    if (head.name) parts.unshift(el("span", { className: "history-name" }, head.name));
    const meta = el("span", { className: "history-seq" }, live ? `Version ${head.seq} · live` : `Version ${head.seq}`);
    parts.push(meta);
    b.append(...parts);
    b.setAttribute(
      "aria-label",
      `${head.name ? `${head.name}, ` : ""}version ${head.seq}${live ? " (live)" : ""}, ${author}, ${when}: ${summary}`,
    );
    b.addEventListener("click", () => {
      const c = this.choosing;
      if (c?.kind === "replay") {
        if (c.seqs.has(edit.seq)) c.seqs.delete(edit.seq);
        else c.seqs.add(edit.seq);
        this.render();
      } else if (c?.kind === "pick") void this.plan({ mode: "restore", seq: head.seq, ...c.scope });
      else void this.preview(head.seq);
    });
    return b;
  }

  /** What a version did; a history operation names the versions it used ("Restored version 12 (Rev A)"). To the items
   *  listed, when it's their history. */
  private summaryOf(v: VersionInfo) {
    if (this.only) return v.summary;
    return (isHistoryOp(v.source, this.deps.doc) && sourceText(v.source, this.nameOf)) || v.summary;
  }

  /** The menu of a row: of its newest version, whose changes are the edit's. */
  private openRowMenu(row: VersionInfo[], button: HTMLElement) {
    const v = row[0];
    const edit = editOf(row);
    const r = button.getBoundingClientRect();
    button.setAttribute("aria-expanded", "true");
    const done = () => button.setAttribute("aria-expanded", "false");
    const upload = v.seq === 0;
    const actions = this.subject.actions?.(v) ?? [];
    const copy = this.deps.copyUrl(v.seq);
    if (copy) actions.push({ id: "copy", label: "Make a copy from this version", run: () => void (location.href = copy) });
    this.menu.open({
      at: { x: r.left, y: r.bottom + 2 },
      label: `Version ${v.seq}`,
      header: `Version ${v.seq}${v.name ? ` · ${v.name}` : ""}`,
      returnFocus: button,
      items: [
        { id: "compare", label: "Compare with live" },
        { id: "revert", label: "Revert this version's changes…", disabled: upload },
        { id: "replay", label: "Choose versions to replay…", disabled: upload },
        "separator",
        { id: "view", label: "View this version" },
        ...(actions.length ? (["separator", ...actions.map(({ id, label }) => ({ id, label }))] as const) : []),
      ],
      onChoose: (id) => {
        done();
        if (id === "compare") void this.plan({ mode: "compare", seq: v.seq });
        else if (id === "revert") void this.plan({ mode: "revert", seqs: [edit.seq] });
        else if (id === "replay") this.startReplay(edit.seq);
        else if (id === "view") void this.preview(v.seq);
        else void actions.find((a) => a.id === id)?.run();
      },
      onCancel: done,
    });
  }

  /** The section over the list: choosing, the plan on screen (counts, conflicts), or the check's report. */
  private headSection(): HTMLElement | null {
    const c = this.choosing;
    if (c) {
      const box = el("section", { className: "history-mode" });
      box.setAttribute("aria-label", c.kind === "pick" ? "Pick a version" : "Choose versions to replay");
      if (c.kind === "pick") {
        box.append(
          el("p", {}, "area" in c.scope ? "Pick the version to restore the area to." : `Pick the version to restore ${plural(c.scope.kiids.length, "selected item")} to.`),
          this.button("Cancel", () => this.stopChoosing(), "", "cancel-choose"),
        );
      } else {
        const n = c.seqs.size;
        const replay = this.button(n ? `Preview replay (${n})` : "Preview replay", () => void this.plan({ mode: "replay", seqs: [...c.seqs] }), "primary-btn", "replay-go");
        replay.disabled = !n;
        box.append(el("p", {}, `Choose versions to re-apply onto the live ${this.subject.noun}.`), el("div", { className: "history-mode-actions" }, replay, this.button("Cancel", () => this.stopChoosing(), "", "cancel-choose")));
      }
      return box;
    }
    // (another panel's plan: that panel lists its changes)
    if (this.planView && !this.planView.external) return this.changesSection(this.planView);
    const places = this.subject.places;
    if (this.report) return reportCard(this.report, () => this.dismissReport(), places && ((m) => void places.goToMarker(m)));
    return null;
  }

  private button(label: string, onClick: () => void, cls = "", focus?: string) {
    const b = el("button", { type: "button", className: cls }, label);
    if (focus) b.dataset.focus = focus;
    b.addEventListener("click", onClick);
    return b;
  }

  /** The plan's counts and items, its net changes, and what it skips or conflicts with. */
  private changesSection(pv: PlanView) {
    const sec = el("section", { className: "history-changes" });
    sec.setAttribute("aria-label", "Changes");
    sec.setAttribute("aria-live", "polite");
    const p = pv.plan;
    if (!p) {
      sec.append(el("p", { className: "empty-note" }, "Calculating changes…"));
      return sec;
    }
    sec.append(el("h3", {}, p.mode === "compare" ? `Changes from ${p.file ?? `version ${p.target}`} to live` : "What will change"));
    const kinds: [keyof HistoryPlan["counts"], string][] = [
      ["added", "Added"],
      ["removed", "Removed"],
      ["changed", "Changed"],
    ];
    const counts = el("ul", { className: "history-counts" });
    for (const [k, label] of kinds) {
      const items = p.diff.filter((d) => d.change === k && !d.follows);
      const li = el("li", { className: `diff-${k}` }, el("span", { className: "diff-swatch" }), el("strong", {}, `${label}: ${items.length}`));
      if (items.length && !this.subject.places) {
        const names = items.slice(0, LIST_MAX).map((d) => d.label + (d.side ? " (net from connected pads)" : ""));
        li.append(el("span", { className: "history-count-items" }, items.length > LIST_MAX ? `${names.join(", ")}, and ${items.length - LIST_MAX} more` : names.join(", ")));
      }
      counts.append(li);
    }
    sec.append(counts);
    if (this.subject.places) sec.append(...this.placesList(p));
    if (p.mode === "merge") sec.append(el("p", { className: "empty-note" }, "Libraries, 3D models, and other project files aren't merged."));
    const follows = followsText(p);
    if (follows) sec.append(el("p", { className: "empty-note" }, `Also ${follows}.`));
    if (p.netChanges.length) {
      sec.append(el("h4", {}, plural(p.netChanges.length, "net change")));
      const ul = el("ul", { className: "history-netchanges" });
      for (const n of p.netChanges) ul.append(el("li", {}, netChangeText(n)));
      sec.append(ul);
    }
    if (p.conflicts.length) {
      const merge = p.mode === "merge";
      const choose = merge || p.mode === "replay";
      const take = merge ? `Use ${p.from}` : "Apply replay";
      sec.append(el("h4", {}, choose ? plural(p.conflicts.length, "conflict") : `${plural(p.conflicts.length, "item")} skipped`));
      const ul = el("ul", { className: "history-conflicts" });
      for (const c of p.conflicts) {
        const li = el("li", { className: "diff-conflict" }, el("span", { className: "diff-swatch" }), this.placed(c), el("span", {}, conflictText(c, localTime, merge)));
        if (choose) {
          // Skip it or take it anyway
          const seg = new Segmented<"skip" | "take">(`${c.label}: keep live or ${take[0].toLowerCase()}${take.slice(1)}`, [["skip", "Keep live"], ["take", take]], c.taken ? "take" : "skip", (v) =>
            void this.setTaken(c.kiid, v === "take"),
          );
          seg.el.classList.add("compact");
          seg.el.dataset.kiid = c.kiid;
          for (const b of seg.el.querySelectorAll("button")) {
            b.dataset.focus = `${b.dataset.value}-${c.kiid}`;
            b.disabled = this.busy;
          }
          li.append(seg.el);
        }
        ul.append(li);
      }
      sec.append(ul);
    }
    return sec;
  }

  /** An item's name, which goes to it where the canvas has it. */
  private placed(item: PlacedItem & { label: string }) {
    const { places } = this.subject;
    return places && item.sheet ? placeButton(item.label, () => void places.goTo(item)) : el("strong", {}, item.label);
  }

  /** A plan's items by where they are, each a button that goes there. */
  private placesList(p: HistoryPlan): HTMLElement[] {
    const by = new Map<string, HistoryPlan["diff"]>();
    for (const d of p.diff) {
      if (d.follows) continue;
      const at = this.subject.places!.of(d);
      by.set(at, [...(by.get(at) ?? []), d]);
    }
    return [...by].flatMap(([at, items]) => {
      const ul = el("ul", { className: "history-places" });
      for (const d of items.slice(0, PLACE_MAX)) {
        const li = el("li", { className: `diff-${d.change}` }, el("span", { className: "diff-swatch" }), this.placed(d));
        li.dataset.kiid = d.kiid;
        ul.append(li);
      }
      if (items.length > PLACE_MAX) ul.append(el("li", { className: "empty-note" }, `and ${items.length - PLACE_MAX} more`));
      return [el("h4", {}, at), ul];
    });
  }

  dismissReport() {
    this.report = null;
    this.subject.focusMarkers([]);
    this.render();
  }

  // ---- Choosing versions

  /** Restore only an area or some items (from the canvas's menu): pick the version in the list. */
  async pickVersion(scope: RestoreScope) {
    if (this.active) await this.backToLive();
    this.only = null;
    this.deps.reveal();
    await this.open();
    this.choosing = { kind: "pick", scope };
    this.render();
    this.deps.root.querySelector<HTMLElement>(".history-row")?.focus();
    this.deps.status("area" in scope ? "Pick a version in History to restore the area to." : "Pick a version in History to restore the selection to.");
  }

  /** Choose versions to replay, starting with @a seq. */
  startReplay(seq?: number) {
    this.choosing = { kind: "replay", seqs: new Set(seq ? [seq] : []) };
    this.render();
    this.deps.root.querySelector<HTMLElement>('[data-focus="replay-go"]')?.focus();
  }

  stopChoosing() {
    this.choosing = null;
    this.render();
  }

  // ---- Preview

  /** Read-only on (the page's editing off) while a version or a diff is on screen. */
  private setReadOnly(on: boolean) {
    if (on === this.readOnly) return;
    this.readOnly = on;
    const what = () => (this.previewing !== null ? `version ${this.previewing}` : "changes");
    this.deps.session.viewing = on ? () => `You're viewing ${what()}. Go back to live to edit.` : null;
    this.deps.setReadOnly(on);
  }

  /** Show version @a seq read-only in place of the live document. */
  async preview(seq: number) {
    const token = ++this.token;
    await this.leavePlan();
    this.previewing = seq;
    this.barMode = "view";
    this.renderBar(true);
    this.render();
    this.setReadOnly(true);
    try {
      const version = await this.subject.open(seq);
      if (token !== this.token) {
        await this.subject.close(version);
        return;
      }
      const old = this.beside;
      // (Before it is on the canvas: whoever leaves it in the meantime closes it)
      this.beside = version;
      await this.subject.show(version);
      if (old) await this.subject.close(old);
      if (token === this.token) this.renderBar();
    } catch (e) {
      if (token !== this.token) return;
      this.deps.status(`Couldn't load version ${seq}: ${e instanceof Error ? e.message : e}`);
      await this.backToLive();
    }
  }

  /** Back to the live document (the page's editing comes back). */
  async backToLive() {
    if (!this.active) return;
    ++this.token;
    this.previewing = null;
    this.planView = null;
    this.bar.hidden = true;
    await this.leave();
    this.setReadOnly(false);
    this.render();
  }

  /** Leave a plan's diff (to show something else): the live document on the canvas, read-only as it is. */
  private async leavePlan() {
    if (!this.planView) return;
    this.planView = null;
    await this.leave();
  }

  /** The live document on the canvas again, with no diff, and the other one closed. */
  private async leave() {
    const old = this.beside;
    this.beside = 0;
    void this.subject.planned?.(null);
    if (this.subject.shown !== this.subject.live) await this.subject.show(this.subject.live);
    // Closing what a diff was drawn from clears that diff (the Worker's CloseVersion)
    if (old) await this.subject.close(old);
    else await this.subject.showChanges(0);
  }

  private setBarMode(mode: HistoryPanel["barMode"]) {
    this.barMode = mode;
    this.renderBar();
  }

  /** The time of a version as the bar shows it: local first, UTC one tap away. */
  private timeButton(at: number) {
    const time = el("button", { type: "button", className: "history-time-btn" }, this.showUtc ? `${localTime(at)} (${utcTime(at)})` : localTime(at));
    time.setAttribute("aria-pressed", String(this.showUtc));
    time.setAttribute("aria-label", this.showUtc ? `${localTime(at)}, ${utcTime(at)}: hide UTC` : `${localTime(at)}: show UTC`);
    time.addEventListener("click", () => {
      this.showUtc = !this.showUtc;
      this.renderBar();
      this.bar.querySelector<HTMLElement>(".history-time-btn")?.focus();
    });
    return time;
  }

  private barButton(label: string, onClick: () => void, cls = "", disabled = false) {
    const b = el("button", { type: "button", className: cls }, label);
    b.addEventListener("click", onClick);
    b.disabled = this.busy || disabled;
    return b;
  }

  /** The bar over the canvas: which version is shown, and what can be done with it. */
  private renderBar(loading = false) {
    if (this.planView) return this.renderPlanBar(this.planView);
    const seq = this.previewing;
    if (seq === null) return;
    const v = this.version(seq);
    const name = this.names.get(seq)?.name;
    this.bar.hidden = false;
    const text = el("div", { className: "history-bar-text" });
    text.setAttribute("aria-live", "polite");
    text.append(el("strong", {}, loading ? `Loading version ${seq}…` : `Viewing version ${seq} (read-only, only you see this)`));
    if (v) text.append(" · ", this.timeButton(v.at), ` · ${authorOf(v)}`);
    if (name) text.append(el("span", { className: "history-bar-name" }, name));
    const actions = el("div", { className: "history-bar-actions" });
    if (this.barMode === "confirm") {
      actions.append(
        el("span", { className: "history-bar-question" }, `Replace the live ${this.subject.noun} with version ${seq} for everyone? This adds a new version. Undo with ${UNDO_KEY}.`),
        this.barButton("Restore for everyone", () => void this.restore(seq), "primary-btn", loading),
        this.barButton("Cancel", () => this.setBarMode("view"), "", loading),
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
      actions.append(input, this.barButton("Save", save, "primary-btn", loading), this.barButton("Cancel", () => this.setBarMode("view"), "", loading));
      queueMicrotask(() => input.focus());
    } else {
      if (name) actions.append(this.barButton("Rename", () => this.setBarMode("name"), "", loading), this.barButton("Remove name", () => void this.removeName(seq), "", loading));
      else actions.append(this.barButton("Add name", () => this.setBarMode("name"), "", loading));
      const { only } = this;
      actions.append(
        this.barButton("Compare with live", () => void this.plan({ mode: "compare", seq }), "", loading),
        // (Looking at an item's versions, what goes back is that item)
        only
          ? this.barButton(`Restore ${this.onlyName(only)}…`, () => void this.plan({ mode: "restore", seq, kiids: only.kiids }), "primary-btn", loading)
          : this.barButton("Restore", () => this.setBarMode("confirm"), "primary-btn", loading),
        this.barButton("Back to live", () => void this.backToLive(), "", loading),
      );
    }
    this.bar.replaceChildren(text, actions);
    if (this.barMode === "confirm") this.bar.querySelector<HTMLButtonElement>(".primary-btn")?.focus();
  }

  /** What the plan on screen is, as the bar's question. */
  private planTitle(req: PlanRequest, p: HistoryPlan) {
    const v = (seq: number) => `version ${seq}${this.nameOf(seq) ? ` (${this.nameOf(seq)})` : ""}`;
    switch (req.mode) {
      case "compare":
        return `Changes from ${p.file ?? v(req.seq!)} to live`;
      case "restore":
        return req.area ? `Restore this area to ${v(req.seq!)}?` : req.kiids ? `Restore ${this.only?.kiids === req.kiids ? this.onlyName(this.only) : plural(req.kiids.length, "selected item")} to ${v(req.seq!)}?` : `Restore ${v(req.seq!)}?`;
      case "revert":
        return `Revert changes from ${v(req.seqs![0])}?`;
      case "replay": {
        const seqs = [...(req.seqs ?? [])].sort((a, b) => a - b);
        return `Replay changes from ${versionsText(seqs, this.nameOf)} onto the live ${this.subject.noun}?`;
      }
      case "merge":
        return `Merge changes from ${mergedFrom(p.source) ?? "the other project"} into the live ${this.subject.noun}?`;
    }
  }

  private renderPlanBar(pv: PlanView) {
    this.bar.hidden = false;
    const p = pv.plan;
    if (pv.external) return this.renderExternalBar(pv.external, p);
    const text = el("div", { className: "history-bar-text" });
    text.setAttribute("aria-live", "polite");
    text.append(el("strong", {}, p && pv.req ? this.planTitle(pv.req, p) : "Calculating changes…"));
    const actions = el("div", { className: "history-bar-actions" });
    if (p) {
      const counts = el("span", { className: "history-bar-counts" });
      for (const k of ["added", "removed", "changed"] as const) {
        if (!p.counts[k]) continue;
        counts.append(el("span", { className: `diff-${k}` }, el("span", { className: "diff-swatch" }), `${p.counts[k]} ${k}`));
      }
      const follows = followsText(p);
      if (!counts.childElementCount && follows) counts.append(el("span", {}, `Only ${follows}`));
      if (!counts.childElementCount) counts.append(p.mode === "compare" ? (p.file ? "No differences" : `No changes since version ${p.target}`) : "Nothing to change");
      const skipped = p.conflicts.filter((c) => !c.taken).length;
      if (skipped) counts.append(el("span", { className: "diff-conflict" }, el("span", { className: "diff-swatch" }), p.mode === "replay" || p.mode === "merge" ? `${skipped === p.conflicts.length ? "" : `${skipped} of `}${plural(p.conflicts.length, "conflict")} kept live` : `${skipped} skipped`));
      if (p.netChanges.length) counts.append(el("span", {}, plural(p.netChanges.length, "net change")));
      text.append(counts);
      text.append(el("span", { className: "history-bar-note" }, p.mode === "compare" ? "Only you see this." : "Only you see this preview."));
    }
    const zoom = this.barButton("Zoom to changes", () => void this.zoomToChanges(), "", !p?.bbox);
    if (!p || p.mode === "compare") {
      actions.append(zoom, this.barButton("Back to live", () => void this.backToLive()));
    } else {
      const verb = { restore: "Restore", revert: "Revert", replay: "Replay", merge: "Merge", mcad: "Apply" }[p.mode];
      const go = this.barButton(`${verb} for everyone`, () => void this.applyPlan(), "primary-btn", !p.ops.length);
      actions.append(
        el("span", { className: "history-bar-question" }, p.ops.length ? `Applies to the live ${this.subject.noun} for everyone as a new version. Undo with ${UNDO_KEY}.` : ""),
        go,
        zoom,
        this.barButton("Cancel", () => void this.backToLive()),
      );
    }
    this.bar.replaceChildren(text, actions);
    this.bar.querySelector<HTMLButtonElement>(".primary-btn:not(:disabled)")?.focus();
  }

  /** Another panel's plan: its title, the counts, and its own apply ("Apply 3 for everyone"). */
  private renderExternalBar(ext: ExternalPlan, p: HistoryPlan | null) {
    const text = el("div", { className: "history-bar-text" });
    text.setAttribute("aria-live", "polite");
    text.append(el("strong", {}, p ? ext.title : "Calculating changes…"));
    if (p) {
      const counts = el("span", { className: "history-bar-counts" });
      for (const k of ["added", "removed", "changed"] as const)
        if (p.counts[k]) counts.append(el("span", { className: `diff-${k}` }, el("span", { className: "diff-swatch" }), `${p.counts[k]} ${k}`));
      if (p.conflicts.length) counts.append(el("span", { className: "diff-conflict" }, el("span", { className: "diff-swatch" }), `${p.conflicts.length} skipped`));
      if (p.netChanges.length) counts.append(el("span", {}, plural(p.netChanges.length, "net change")));
      if (counts.childElementCount) {
        const dot = el("span", { className: "history-bar-sep" }, "·");
        dot.setAttribute("aria-hidden", "true");
        text.append(counts, dot);
      }
      text.append(el("span", { className: "history-bar-note" }, "Only you see this."));
    }
    const actions = el("div", { className: "history-bar-actions" });
    actions.append(
      this.barButton("Zoom to changes", () => void this.zoomToChanges(), "", !p?.bbox),
      this.barButton(ext.apply.label, () => ext.apply.run(), "primary-btn", !p?.ops.length),
      this.barButton("Back to live", () => void this.backToLive()),
    );
    this.bar.replaceChildren(text, actions);
    this.bar.querySelector<HTMLButtonElement>(".primary-btn:not(:disabled)")?.focus();
  }

  /**
   * Show another panel's @a plan (the MCAD panel's proposal) as History shows its own: the design it makes on the
   * canvas, read-only, drawn with the diff colours, under History's bar with @a ext's title and apply.
   */
  async showExternal(plan: HistoryPlan, ext: ExternalPlan) {
    const token = ++this.token;
    this.choosing = null;
    this.barMode = "view";
    if (this.previewing !== null) {
      this.previewing = null;
      await this.leave();
    }
    if (token !== this.token) return;
    // A plan on screen already: the new one replaces it once loaded (no flash of the live board between)
    if (this.planView && !this.planView.external) await this.leavePlan();
    this.planView = this.planView ? { ...this.planView, external: ext } : { req: null, plan: null, board: 0, external: ext };
    if (this.report) this.dismissReport();
    this.setReadOnly(true);
    this.renderBar();
    this.render();
    try {
      await this.showPlan(plan, token);
    } catch (e) {
      if (token !== this.token) return;
      this.deps.status(`Couldn't show the changes: ${e instanceof Error ? e.message : e}`);
      await this.backToLive();
    }
  }

  /** Another panel's plan is on screen. */
  get showingExternal() {
    return !!this.planView?.external;
  }

  /** Fit the canvas to what the plan changes. */
  async zoomToChanges() {
    const { plan } = this.planView ?? {};
    if (plan) await this.subject.zoomToChanges(plan);
  }

  // ---- Plans: restore an area or a selection, revert, replay, compare

  private async fetchPlan(req: PlanRequest) {
    const res = await fetch(`${this.api}/plan`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(req) });
    return this.answered(res);
  }

  /** The plan in @a res, or its error thrown. */
  private async answered(res: Response) {
    const body = (await res.json().catch(() => ({}))) as HistoryPlan & { error?: string };
    if (!res.ok) throw Object.assign(new Error(body.error ?? `HTTP ${res.status}`), { status: res.status });
    return body;
  }

  /** This page's own edits have reached the server. */
  sent() {
    return this.deps.session.settled(15_000);
  }

  /** How the live document differs from @a files (a zip, or files). Nothing is shown. An error with `status` 404: none of them is this document's. */
  async filePlan(files: File[]) {
    await this.sent();
    const form = new FormData();
    if (files.length === 1 && /\.zip$/i.test(files[0].name)) form.append("zip", files[0]);
    else for (const f of files) form.append("files", f, f.name);
    return this.answered(await fetch(`${this.api}/compare`, { method: "POST", body: form }));
  }

  /** What the project in repository @a repo (a copy of this one, or what this is a copy of) would bring in. Nothing is shown. */
  async mergePlan(repo: string) {
    await this.sent();
    return this.fetchPlan({ mode: "merge", repo });
  }

  /**
   * Work out @a req on the server (@a made: it has been) and show its diff: the canvas shows the design it makes
   * (comparing: the live one) with KiCad's diff colours, the bar its question, the panel its counts and conflicts.
   */
  async plan(req: PlanRequest, made?: HistoryPlan) {
    const token = ++this.token;
    this.choosing = null;
    this.barMode = "view";
    if (this.previewing !== null) {
      this.previewing = null;
      await this.leave();
    } else await this.leavePlan();
    if (token !== this.token) return;
    this.planView = { req, plan: null, board: 0 };
    // A new operation: the last one's report goes
    if (this.report) this.dismissReport();
    this.setReadOnly(true);
    this.renderBar();
    this.render();
    try {
      // This page's own edits reach the server first: the plan is computed against them
      if (!made) await this.sent();
      const plan = made ?? (await this.fetchPlan(req));
      if (token !== this.token) return;
      await this.showPlan(plan, token);
    } catch (e) {
      if (token !== this.token) return;
      this.deps.status(`Couldn't calculate changes: ${e instanceof Error ? e.message : e}`);
      await this.backToLive();
    }
  }

  /** Put @a plan on screen (the other document loaded, the diff drawn). */
  private async showPlan(plan: HistoryPlan, token: number) {
    const lists = diffLists(plan);
    const { subject } = this;
    const comparing = plan.mode === "compare";
    // Comparing, before is version N or the file, and after the live document, which the canvas shows. Else before is the live
    // document, and after what the plan makes, which the canvas shows.
    const other = comparing && !plan.file ? await subject.open(plan.target!) : await subject.openResult(await documentFrom(`${this.api}/plans/${plan.id}/board`));
    if (token !== this.token) return void (await subject.close(other));
    const [before, after] = comparing ? [other, subject.live] : [subject.live, other];
    if (subject.shown !== after) await subject.show(after);
    this.lastDiff = { ...(await subject.showChanges(before, lists)), planMs: plan.ms };
    await subject.planned?.(plan);
    const old = this.beside;
    this.beside = other;
    if (old && old !== other) await subject.close(old);
    const req = this.planView!.req;
    this.planView = { ...this.planView!, req: req && (plan.mode === "replay" || plan.mode === "merge") ? { ...req, take: plan.conflicts.filter((c) => c.taken).map((c) => c.kiid) } : req, plan, board: other };
    this.renderBar();
    this.render();
  }

  /** Replay, merge: take a conflicting item anyway, or skip it again; the plan is worked out again. */
  private async setTaken(kiid: string, take: boolean) {
    const pv = this.planView;
    if (!pv?.plan || !pv.req || this.busy) return;
    const taken = new Set(pv.req.take ?? []);
    if (take) taken.add(kiid);
    else taken.delete(kiid);
    const req = { ...pv.req, take: [...taken] };
    const token = ++this.token;
    this.busy = true;
    this.render();
    try {
      await this.deps.session.settled(15_000);
      const plan = await this.fetchPlan(req);
      if (token !== this.token) return;
      this.planView = { ...pv, req };
      await this.showPlan(plan, token);
    } catch (e) {
      this.deps.status(`Couldn't calculate changes: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.busy = false;
      if (token === this.token) {
        this.render();
        this.renderBar();
      }
    }
  }

  /** What a plan does, to tell whether a plan made again is still the one the user saw. */
  private static signature(p: HistoryPlan) {
    return JSON.stringify([p.diff.map((d) => `${d.change}:${d.kiid}`).sort(), p.conflicts.map((c) => `${c.taken}:${c.kiid}`).sort()]);
  }

  /** Apply the plan on screen for everyone: one group of this page's (one Ctrl+Z), then the check. */
  async applyPlan() {
    const pv = this.planView;
    let plan = pv?.plan;
    const req = pv?.req;
    if (!pv || !req || !plan || plan.mode === "compare" || plan.mode === "mcad" || !plan.source || this.busy) return;
    const seen = HistoryPanel.signature(plan);
    const what = plan.mode;
    this.busy = true;
    this.renderBar();
    this.deps.status(`Applying the ${what}…`);
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        await this.deps.session.settled(15_000);
        if (attempt > 0) {
          // The document moved on: the same change still, or the user looks again
          plan = await this.fetchPlan(req);
          if (HistoryPanel.signature(plan) !== seen) {
            this.busy = false;
            await this.showPlan(plan, this.token);
            this.deps.status(`Nothing was applied — the live ${this.subject.noun} changed. Review the changes again.`);
            return;
          }
        }
        const r = await this.deps.session.applyHistory(plan.source!, plan.seq, plan.ops, { refill: refills(plan) });
        if (r.ok) {
          this.busy = false;
          const title = this.doneTitle(plan);
          await this.backToLive();
          this.deps.status(`${title} for everyone (${plural(r.ops, "item")} changed). Press ${UNDO_KEY} to undo.`);
          void this.checkAfter(plan, title);
          return;
        }
        if (!r.stale) throw new Error(r.error);
      }
      throw new Error(`the ${this.subject.noun} kept changing. Try again`);
    } catch (e) {
      this.busy = false;
      this.renderBar();
      this.deps.status(`Couldn't apply the ${what}: ${e instanceof Error ? e.message : e}`);
    }
  }

  private doneTitle(p: HistoryPlan) {
    return sourceText(p.source, this.nameOf) ?? "Done";
  }

  /**
   * Once the operation's group is sequenced: DRC or ERC (the server's job, everyone gets the result), then
   * what it found where the operation made changes, in the panel and ringed on the canvas.
   */
  private async checkAfter(plan: HistoryPlan, title: string) {
    const { check } = this.subject;
    const t = `${check} — ${title}`;
    this.report = { check, title: t, running: true };
    this.subject.focusMarkers([]);
    this.render();
    const r = await this.subject.runCheck(plan);
    if (!this.report || !("running" in this.report) || this.report.title !== t) return;
    if (!r || "error" in r) {
      this.report = null;
      this.render();
      if (r) this.deps.status(`${check} after the change failed${r.error ? `: ${r.error}` : ""}.`);
      return;
    }
    this.report = { ...r, title: t };
    this.subject.focusMarkers([...r.dangling, ...r.unconnected, ...r.other]);
    this.render();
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

  /** Restore all of version @a seq for everyone: one new change of this user's (Ctrl+Z undoes it). */
  async restore(seq: number) {
    this.busy = true;
    this.renderBar();
    this.deps.status(`Restoring version ${seq}…`);
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        // This page's own edits reach the server first: the restore is computed against them
        await this.deps.session.settled(15_000);
        const plan = await this.fetchPlan({ mode: "restore", seq });
        const r = await this.deps.session.applyHistory(plan.source!, plan.seq, plan.ops);
        if (r.ok) {
          this.busy = false;
          await this.backToLive();
          this.deps.status(
            r.ops
              ? `Restored version ${seq} for everyone (${plural(r.ops, "item")} changed). Press ${UNDO_KEY} to undo.`
              : `The live ${this.subject.noun} already matches version ${seq}.`,
          );
          if (r.ops) void this.checkAfter(plan, this.doneTitle(plan));
          return;
        }
        if (!r.stale) throw new Error(r.error);
      }
      throw new Error(`the ${this.subject.noun} kept changing. Try again`);
    } catch (e) {
      this.busy = false;
      this.barMode = "view";
      this.renderBar();
      this.deps.status(`Couldn't restore version ${seq}: ${e instanceof Error ? e.message : e}`);
    }
  }
}
