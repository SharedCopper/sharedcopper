// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The MCAD panel (docs/design/mcad-panel.md; plans/mcad-sync.md): the MCAD tools linked to the board (the
// SolidWorks add-in, IDX 3.0 file tools), each one's waiting proposals merged into one card to decide per
// change, and what each tool doesn't have yet. Accepting puts the checked changes in as one group of this
// page's (one Ctrl+Z, for everyone; the server applies it under the group id the page names, which the
// session takes onto its undo stack); the rest are answered no. Preview shows the checked changes with
// History's diff (HistoryPanel.showExternal); after applying, DRC and History's "what it left" card.
//
// Every page of the board hears of a proposal arriving or being answered (the session's "mcad" notices), so
// the panel, its heading count and the toolbar badge stay current. Server side: server/src/mcad/api.ts.

import type { BoardView } from "../view";
import { Segmented, Switch } from "./controls";
import { localRange, localTime, opDrc, plural, reportCard, UNDO_KEY, utcTime, type HistoryPanel, type ReportState } from "./history-panel";
import { PopupMenu } from "./menu";
import type { Box, DrcMarker, HistoryPlan, McadNotice, McadPeerInfo, McadPeerStatus, McadReview, McadReviewChange } from "./protocol";
import type { CollabSession } from "./session";
import "./mcad-panel.css";

/** A message of the sync log (GET .../mcad/<peer>/messages). */
interface McadMessage {
  n: number;
  direction: "in" | "out";
  kind: "baseline" | "proposal" | "response";
  status: "pending" | "answered" | "done";
  seq: number;
  at: number;
  by: string | null;
  answers: number | null;
}

/** Changes accepted or rejected together: one change, or a transaction the tool sent. */
interface Unit {
  group: string;
  changes: McadReviewChange[];
  /** Every change in it applies to the board now. */
  ok: boolean;
  why?: string;
}

export interface McadDeps {
  session: CollabSession;
  view: BoardView;
  history: HistoryPanel;
  /** The board's stage (zooming fits its size). */
  stage: HTMLElement;
  /** The dock section, shown once the board has a linked tool (or the board menu opens it). */
  section: HTMLElement;
  /** Where the panel goes (the section's body). */
  root: HTMLElement;
  /** The toolbar button that shows while a proposal waits; its `.drc-badge` holds the count. */
  badge: HTMLButtonElement;
  doc: string;
  /** This user's name (who answered). */
  user: string;
  status(text: string): void;
  /** Ring a box on the live canvas (the change under the pointer or focus), or none. */
  ring(box: Box | null): void;
  /** Ring these DRC markers on the canvas (what the accepted changes left), or none. */
  focusMarkers(markers: DrcMarker[]): void;
  /** Open the section (it may be collapsed). */
  reveal(): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...children: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

/** A text or file input (native: the one control the browser has for each). */
function input(props: { type: string; className?: string; value?: string; accept?: string; placeholder?: string }) {
  const i = document.createElement("input");
  i.type = props.type;
  if (props.className) i.className = props.className;
  if (props.value !== undefined) i.value = props.value;
  if (props.accept) i.accept = props.accept;
  if (props.placeholder) i.placeholder = props.placeholder;
  if (props.type === "text") {
    i.maxLength = 100;
    i.spellcheck = false;
  }
  return i;
}

const MORE_ICON = `<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="12.5" cy="8" r="1.4"/></svg>`;

/** "a, b, and c" */
function listText(items: string[]) {
  if (items.length <= 2) return items.join(" and ");
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

/** A signed number as the delta line writes it: "+2.40", "−1.10" (a real minus sign), "0.00". */
function signed(v: number, digits: number) {
  const t = Math.abs(v).toFixed(digits);
  return Number(t) === 0 ? t : `${v < 0 ? "−" : "+"}${t}`;
}

/** The change's numbers, one line: "+2.40, −1.10 mm · +90°", "Flipped to bottom", "Outline: 3 edges changed", "Net: GND". */
export function deltaText(c: McadReviewChange): (string | Node)[] {
  const d = c.delta;
  if (!d) return [];
  const parts: (string | Node)[][] = [];
  if (d.dx || d.dy) {
    const unit = el("span", { className: "unit" }, "mm");
    parts.push([`${signed((d.dx ?? 0) / 1e6, 2)}, ${signed((d.dy ?? 0) / 1e6, 2)} `, unit]);
  }
  const rot = Math.round((d.drot ?? 0) * 10) / 10;
  if (rot) parts.push([`${signed(rot, rot % 1 ? 1 : 0)}°`]);
  if (d.flipped) parts.push([`Flipped to ${d.flipped}`]);
  if (d.edges) parts.push([`Outline: ${plural(d.edges, "edge")} changed`]);
  if (d.layer && c.change !== "removed") parts.push([d.layer]);
  if (d.net !== undefined && c.change !== "removed") parts.push([d.net ? `Net: ${d.net}` : "No net"]);
  return parts.flatMap((p, i) => (i ? [" · ", ...p] : p));
}

const MARK = { added: "+", removed: "−", changed: "~" } as const;

/** The tool a peer is, in "SolidWorks pulls on its next sync". */
const toolOf = (p: McadPeerInfo) => (p.link === "api" ? "SolidWorks" : p.name);

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class McadPanel {
  peers: McadPeerInfo[] = [];
  /** Each peer's waiting proposals, merged (peers with none have none here). */
  readonly reviews = new Map<string, McadReview>();
  readonly statuses = new Map<string, string[] | null>();
  /** A teammate answered what this page showed: the card is this notice until dismissed. */
  readonly notices = new Map<string, string>();
  /** What DRC found after this page's last apply, until dismissed. */
  report: ReportState | null = null;
  /** The peer whose proposal History's preview shows, with its plan. */
  previewing: { peer: string; plan: HistoryPlan } | null = null;
  private loaded = false;
  /** Units the user unchecked ("<n>:<group>"), per peer. */
  private readonly unchecked = new Map<string, Set<string>>();
  private readonly refusedOpen = new Set<string>();
  private readonly pendingOpen = new Set<string>();
  private readonly logs = new Map<string, McadMessage[] | null>();
  private confirm: { kind: "reject" | "unlink"; peer: string } | null = null;
  private renaming: string | null = null;
  private linking: { format: "api" | "file"; name: string; done?: { peer: McadPeerInfo; token?: string } } | null = null;
  /** The board menu opened the section (it stays shown with no tool linked). */
  private opened = false;
  /** Proposals this page answered ("<peer>:<n>"): their "answered" notice is this page's own, whenever it comes. */
  private readonly answeredHere = new Set<string>();
  private busy: string | null = null;
  private showUtc = false;
  private loadToken = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private seenSeq = -1;
  private readonly deps: McadDeps;
  private readonly api: string;
  private readonly menu = new PopupMenu(document.body);
  private readonly fileInput: HTMLInputElement;
  private uploadFor: string | null = null;

  constructor(deps: McadDeps) {
    this.deps = deps;
    this.api = `/api/boards/${encodeURIComponent(deps.doc)}/mcad`;
    this.fileInput = input({ type: "file", accept: ".idx,.xml,text/xml,application/xml" });
    this.fileInput.hidden = true;
    this.fileInput.addEventListener("change", () => void this.uploadChosen());
    deps.section.append(this.fileInput);
    deps.badge.addEventListener("click", () => void this.show());
    deps.root.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !(this.confirm || this.renaming || this.linking)) return;
      e.preventDefault();
      e.stopPropagation();
      this.confirm = null;
      this.renaming = null;
      if (this.linking && !this.linking.done) this.linking = null;
      this.render();
    });
    deps.session.onMcad((n) => this.notice(n));
    deps.session.onChange(() => {
      const seq = deps.session.serverSeq;
      if (seq === this.seenSeq) return;
      this.seenSeq = seq;
      // The board moved: what applies and what each tool lacks may have changed
      if (this.loaded && this.peers.length) this.schedule(800);
    });
    void this.load();
  }

  /** Waiting proposals, over every peer. */
  get waiting() {
    return this.peers.reduce((n, p) => n + (p.waiting ? 1 : 0), 0);
  }

  /** Open the section on its first card (the toolbar badge). */
  async show() {
    this.deps.section.hidden = false;
    this.deps.reveal();
    await this.load();
    this.deps.section.scrollIntoView({ block: "start" });
    this.deps.root.querySelector<HTMLElement>(".mcad-card [role=checkbox]:not([aria-disabled=true]), .mcad-card button")?.focus();
  }

  /** The board menu's "Link MCAD tool…": the section with the link form open. */
  openLink() {
    this.opened = true;
    this.linking ??= { format: "api", name: "" };
    this.deps.section.hidden = false;
    this.deps.reveal();
    this.render();
    void this.load();
    this.deps.root.querySelector<HTMLInputElement>(".mcad-link-name")?.focus();
  }

  // ---- Loading

  private async call<T>(path: string, init?: { method?: string; json?: unknown; body?: string }): Promise<T> {
    const res = await fetch(`${this.api}${path}`, {
      method: init?.method ?? (init?.json !== undefined || init?.body !== undefined ? "POST" : "GET"),
      headers: init?.json !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body,
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new HttpError(res.status, body.error ?? `HTTP ${res.status}`);
    }
    return (res.status === 204 ? null : await res.json()) as T;
  }

  private schedule(ms = 250) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.load();
    }, ms);
  }

  /**
   * The peers, and while the section is open each one's waiting proposals (reviewed against the board now: the
   * server checks them again for every board version, so a collapsed section asks only for the counts) and status.
   */
  async load() {
    const token = ++this.loadToken;
    try {
      const peers = await this.call<McadPeerInfo[]>("");
      const open = !this.deps.section.classList.contains("collapsed");
      const [reviews, statuses] = open
        ? await Promise.all([
            Promise.all(peers.filter((p) => p.waiting).map((p) => this.call<McadReview>(`/${encodeURIComponent(p.id)}/review`))),
            peers.length ? this.call<McadPeerStatus[]>("/status") : Promise.resolve([]),
          ])
        : [null, null];
      if (token !== this.loadToken) return;
      this.peers = peers;
      if (reviews) {
        this.reviews.clear();
        for (const r of reviews) if (r.proposals.length) this.reviews.set(r.peer.id, r);
      } else for (const id of [...this.reviews.keys()]) if (!peers.some((p) => p.id === id && p.waiting)) this.reviews.delete(id);
      if (statuses) {
        this.statuses.clear();
        for (const s of statuses) this.statuses.set(s.peer, s.pending);
      }
      for (const id of [...this.notices.keys()]) if (!peers.some((p) => p.id === id)) this.notices.delete(id);
      this.loaded = true;
      this.render();
    } catch (e) {
      if (token !== this.loadToken) return;
      this.loaded = true;
      this.deps.root.replaceChildren(el("p", { className: "empty-note" }, `Couldn't load the MCAD tools: ${e instanceof Error ? e.message : e}`));
    }
  }

  /** Another page's (or the tool's) MCAD event. */
  private notice(n: McadNotice) {
    const own = n.proposals?.length && n.proposals.every((x) => this.answeredHere.has(`${n.peer}:${x}`));
    if (n.event === "answered" && !own) {
      const shown = this.reviews.get(n.peer);
      const text = n.accepted
        ? `${n.by ?? "Someone"} accepted ${plural(n.accepted, "MCAD change")} from ${n.name}.`
        : `${n.by ?? "Someone"} rejected ${plural(n.rejected ?? 0, "MCAD change")} from ${n.name}.`;
      // The card this page shows becomes a notice, not a card vanishing mid-click
      if (shown && shown.proposals.some((p) => n.proposals?.includes(p.n))) {
        this.notices.set(n.peer, text);
        this.confirm = null;
        if (this.previewing?.peer === n.peer && this.deps.history.showingExternal) void this.deps.history.backToLive();
        this.previewing = null;
      }
      this.deps.status(text);
    }
    // Something new from the tool: its card again, not the last answer's notice
    if (n.event === "proposal") this.notices.delete(n.peer);
    this.schedule(n.event === "proposal" ? 100 : 250);
  }

  // ---- Choosing

  private units(r: McadReview): Unit[] {
    const units = new Map<string, Unit>();
    for (const c of r.changes) {
      let u = units.get(c.group);
      if (!u) units.set(c.group, (u = { group: c.group, changes: [], ok: true }));
      u.changes.push(c);
      if (!c.ok) {
        u.ok = false;
        u.why ??= c.why;
      }
    }
    return [...units.values()];
  }

  private checked(peer: string, u: Unit) {
    return u.ok && !this.unchecked.get(peer)?.has(u.group);
  }

  /** What the answer names: the checked changes' keys, and how many applicable changes it rejects. */
  private choice(r: McadReview) {
    const accept: string[] = [];
    let reject = 0;
    for (const u of this.units(r)) {
      if (this.checked(r.peer.id, u)) accept.push(...u.changes.map((c) => c.key));
      else if (u.ok) reject += u.changes.length;
    }
    return { accept, reject, proposals: r.proposals.map((p) => p.n) };
  }

  /** What rejecting everything rejects: the changes that apply (a skipped one isn't the user's to reject); all of
   *  them when none applies. */
  private rejectable(r: McadReview) {
    return r.changes.filter((c) => c.ok).length || r.changes.length;
  }

  private toggle(peer: string, u: Unit) {
    if (!u.ok || this.busy) return;
    let set = this.unchecked.get(peer);
    if (!set) this.unchecked.set(peer, (set = new Set()));
    if (set.has(u.group)) set.delete(u.group);
    else set.add(u.group);
    this.render();
    // Previewing it: the preview follows
    if (this.previewing?.peer === peer && this.deps.history.showingExternal) void this.preview(peer);
  }

  // ---- Canvas: ring on hover or focus, zoom on Enter or click

  private ringed = false;

  private ringOn(box: Box | null | undefined) {
    this.ringed = !!box;
    this.deps.ring(box ?? null);
  }

  private async zoom(box: Box | null | undefined) {
    if (!box) return;
    const r = this.deps.stage.getBoundingClientRect();
    const margin = 1.6;
    const nm = Math.max((box[2] * margin) / Math.max(1, r.width), (box[3] * margin) / Math.max(1, r.height), 15_000);
    await this.deps.view.setViewport(box[0] + box[2] / 2 - (r.width / 2) * nm, box[1] + box[3] / 2 - (r.height / 2) * nm, nm);
  }

  // ---- Rendering

  render() {
    if (!this.loaded) return;
    const s = this.deps.section;
    s.hidden = !this.peers.length && !this.opened && !this.linking;
    this.renderCounts();
    const children: Node[] = [];
    if (this.report) {
      const card = reportCard(this.report, () => this.dismissReport());
      // Nothing found: a plain card, not an alert's colours
      const r = this.report;
      if (!("running" in r) && !r.dangling.length && !r.unconnected.length && !r.other.length) card.classList.add("mcad-report-clean");
      children.push(card);
    }
    for (const p of this.peers) {
      const notice = this.notices.get(p.id);
      const review = this.reviews.get(p.id);
      if (review) children.push(this.card(p, review));
      else if (notice) children.push(this.noticeCard(p, notice));
    }
    if (this.peers.length) {
      const list = el("ul", { className: "mcad-peers" });
      list.setAttribute("aria-label", "Linked MCAD tools");
      for (const p of this.peers) list.append(this.peerRow(p));
      children.push(list);
    } else if (!this.linking) {
      children.push(
        el("p", { className: "empty-note" }, "No MCAD tools linked yet. Link SolidWorks or an IDX 3.0 tool to sync outlines, footprints, and keepouts."),
        this.button("Link MCAD tool…", () => this.openLink(), "", "link-open"),
      );
    }
    if (this.linking) children.push(this.linkForm());
    else if (this.peers.length) children.push(this.button("+ Link MCAD tool…", () => this.openLink(), "full-btn mcad-link-btn", "link-open"));
    // Keep the scroll position and the focused control across a re-render
    const focused = document.activeElement as HTMLElement | null;
    const focusKey = focused && this.deps.root.contains(focused) ? focused.dataset.focus : undefined;
    const scroll = this.deps.root.scrollTop;
    // (the control that rang something is replaced: its leave or blur won't come)
    if (this.ringed) this.ringOn(null);
    this.deps.root.replaceChildren(...children);
    this.deps.root.scrollTop = scroll;
    if (focusKey) this.deps.root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus();
  }

  /** The heading's count and the toolbar badge. */
  private renderCounts() {
    const n = this.waiting;
    // (in the heading's disclosure button, once CollapsiblePanels has made it)
    const toggle = this.deps.section.querySelector<HTMLElement>(".dock-head .panel-toggle");
    if (toggle) {
      let count = toggle.querySelector<HTMLElement>(".mcad-count");
      if (n && !count) toggle.append((count = el("span", { className: "drc-badge mcad-count" })));
      if (count) {
        count.hidden = !n;
        count.textContent = String(n);
      }
      if (n) toggle.setAttribute("aria-label", `MCAD, ${plural(n, "proposal")} waiting`);
      else toggle.removeAttribute("aria-label");
    }
    const b = this.deps.badge;
    b.hidden = !n;
    const badge = b.querySelector<HTMLElement>(".drc-badge");
    if (badge) {
      badge.hidden = !n;
      badge.textContent = String(n);
    }
    b.setAttribute("aria-label", `MCAD: ${plural(n, "proposal")} waiting`);
  }

  private button(label: string, onClick: () => void, cls = "", focus?: string, disabled = false) {
    const b = el("button", { type: "button", className: cls }, label);
    if (focus) b.dataset.focus = focus;
    b.disabled = disabled;
    b.addEventListener("click", onClick);
    return b;
  }

  /** A time: local first, UTC one tap away (one setting for the panel). */
  private timeButton(from: number, to: number, focus: string) {
    const local = from === to ? localTime(to) : localRange(from, to);
    const utc = from === to || utcTime(from) === utcTime(to) ? utcTime(to) : `${utcTime(from)}–${utcTime(to)}`;
    const b = el("button", { type: "button", className: "history-time-btn" }, this.showUtc ? `${local} (${utc})` : local);
    b.dataset.focus = focus;
    b.setAttribute("aria-pressed", String(this.showUtc));
    b.setAttribute("aria-label", this.showUtc ? `${local}, ${utc}: hide UTC` : `${local}: show UTC`);
    b.addEventListener("click", () => {
      this.showUtc = !this.showUtc;
      this.render();
    });
    return b;
  }

  /** A peer's waiting proposals, merged: the changes to decide, and the answer. */
  private card(p: McadPeerInfo, r: McadReview) {
    const sec = el("section", { className: "mcad-card" });
    sec.setAttribute("aria-label", `Proposal from ${p.name}`);
    const props = r.proposals;
    const head = el("p", { className: "mcad-card-head" });
    head.append(
      el("strong", {}, props.length > 1 ? `Merged ${props.length} proposals` : "Proposal"),
      " · ",
      this.timeButton(props[0].at, props[props.length - 1].at, `time-card-${p.id}`),
    );
    sec.append(head, el("p", { className: "mcad-card-peer" }, p.name));
    for (const c of [...new Set(props.map((x) => x.comment).filter((x): x is string => !!x))]) sec.append(el("blockquote", { className: "mcad-comment" }, `“${c}”`));

    const busy = !!this.busy;
    const list = el("ul", { className: "mcad-changes" });
    list.setAttribute("aria-label", `Changes from ${p.name}`);
    for (const u of this.units(r)) list.append(this.unitRow(p, u, busy));
    sec.append(list);

    if (r.refused.length) {
      const open = this.refusedOpen.has(p.id);
      const t = this.button(`${r.refused.length} refused automatically`, () => {
        if (open) this.refusedOpen.delete(p.id);
        else this.refusedOpen.add(p.id);
        this.render();
      }, "mcad-disclosure", `refused-${p.id}`);
      t.prepend(el("span", { className: "mcad-chevron" }, "▸"));
      t.setAttribute("aria-expanded", String(open));
      sec.append(t);
      if (open) {
        const ul = el("ul", { className: "history-sublist mcad-refused" });
        for (const x of r.refused) ul.append(el("li", {}, el("span", {}, x.what), el("span", { className: "mcad-why" }, x.why)));
        sec.append(ul);
      }
    }

    const { accept, reject } = this.choice(r);
    const actions = el("div", { className: "mcad-actions" });
    if (this.confirm?.kind === "reject" && this.confirm.peer === p.id) {
      const n = this.rejectable(r);
      const q = el("p", { className: "mcad-question" }, n === 1 ? `Reject this change from ${p.name}?` : `Reject all ${plural(n, "change")} from ${p.name}?`);
      q.setAttribute("role", "alert");
      const yes = this.button(n === 1 ? "Reject" : "Reject all", () => void this.answer(p.id, true), "danger-btn", `reject-yes-${p.id}`, busy);
      actions.append(q, el("div", { className: "mcad-row" }, yes, this.button("Keep", () => this.setConfirm(null), "", `reject-no-${p.id}`, busy)));
    } else {
      const previewing = this.previewing?.peer === p.id && this.deps.history.showingExternal;
      const preview = this.button(
        previewing ? "Exit preview" : "Preview",
        () => void (previewing ? this.exitPreview() : this.preview(p.id)),
        "full-btn mcad-preview",
        `preview-${p.id}`,
        busy || (!previewing && !accept.length),
      );
      preview.setAttribute("aria-pressed", String(previewing));
      const n = accept.length;
      const apply = this.button(reject ? `Apply ${n} · reject ${reject}` : `Apply ${n}`, () => void this.answer(p.id, false), "primary-btn", `apply-${p.id}`, busy || !n);
      apply.classList.add("mcad-apply");
      actions.append(preview, el("div", { className: "mcad-row" }, apply, this.button("Reject all", () => this.setConfirm({ kind: "reject", peer: p.id }), "", `reject-${p.id}`, busy)));
    }
    sec.append(actions);
    return sec;
  }

  /** One checkbox: a change, or a transaction's changes under one. */
  private unitRow(p: McadPeerInfo, u: Unit, busy: boolean) {
    const li = el("li", { className: "mcad-change" });
    const one = u.changes.length === 1 ? u.changes[0] : null;
    const what = one ? one.what : `Transaction · ${plural(u.changes.length, "change")}`;
    const on = this.checked(p.id, u);
    const box = el("button", { type: "button", className: "mcad-check" });
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(on));
    box.setAttribute("aria-label", `Accept: ${what}`);
    box.dataset.focus = `check-${u.group}`;
    if (!u.ok || busy) box.setAttribute("aria-disabled", "true");
    box.addEventListener("click", () => this.toggle(p.id, u));
    const bbox = unionBox(u.changes.map((c) => c.bbox));
    box.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      void this.zoom(bbox);
    });
    const change = one?.change ?? (u.changes.every((c) => c.change === u.changes[0].change) ? u.changes[0].change : "changed") ?? "changed";
    const swatch = el("span", { className: `diff-swatch diff-${change}` });
    const label = this.itemButton(what, one ? deltaText(one) : [], bbox, `label-${u.group}`, () => this.toggle(p.id, u));
    li.append(box, swatch, label);
    if (!u.ok) {
      li.classList.add("skipped");
      const why = el("p", { className: "mcad-why", id: `mcad-why-${u.group.replace(/[^\w-]/g, "_")}` }, `Skipped: ${u.why ?? "it doesn't apply now"}`);
      box.setAttribute("aria-describedby", why.id);
      li.append(why);
    }
    if (!one) {
      const sub = el("ul", { className: "history-sublist mcad-sublist" });
      for (const c of u.changes) {
        const mark = el("span", { className: `mcad-mark diff-${c.change ?? "changed"}` }, MARK[c.change ?? "changed"]);
        mark.setAttribute("aria-hidden", "true");
        sub.append(el("li", {}, this.itemButton(c.what, deltaText(c), c.bbox, `label-${c.key}`, () => this.toggle(p.id, u), mark)));
      }
      li.append(sub);
    }
    return li;
  }

  /** A change's label and numbers: rings it on hover or focus, zooms there on Enter or click; Space toggles. */
  private itemButton(what: string, delta: (string | Node)[], bbox: Box | null | undefined, focus: string, toggle: () => void, mark?: Node) {
    const b = el("button", { type: "button", className: "mcad-item" });
    b.dataset.focus = focus;
    const top = el("span", { className: "mcad-what" }, what);
    if (mark) top.prepend(mark, " ");
    b.append(top);
    if (delta.length) b.append(el("span", { className: "mcad-delta mono" }, ...delta));
    b.addEventListener("pointerenter", () => this.ringOn(bbox));
    b.addEventListener("pointerleave", () => this.ringOn(null));
    b.addEventListener("focus", () => this.ringOn(bbox));
    b.addEventListener("blur", () => this.ringOn(null));
    b.addEventListener("click", () => void this.zoom(bbox));
    b.addEventListener("keydown", (e) => {
      if (e.key !== " ") return;
      e.preventDefault();
      toggle();
    });
    return b;
  }

  private noticeCard(p: McadPeerInfo, text: string) {
    const sec = el("section", { className: "mcad-card mcad-notice" });
    sec.setAttribute("role", "status");
    sec.append(el("p", {}, text));
    sec.append(this.button("Dismiss", () => {
      this.notices.delete(p.id);
      this.render();
    }, "", `notice-${p.id}`));
    return sec;
  }

  private setConfirm(c: McadPanel["confirm"]) {
    const was = this.confirm;
    this.confirm = c;
    this.render();
    // Kept or cancelled: back to the button that asked
    if (!c && was) this.deps.root.querySelector<HTMLElement>(`[data-focus="${was.kind === "reject" ? "reject" : "menu"}-${CSS.escape(was.peer)}"]`)?.focus();
    if (c?.kind === "reject") this.deps.root.querySelector<HTMLElement>(`[data-focus="reject-yes-${CSS.escape(c.peer)}"]`)?.focus();
    else if (c?.kind === "unlink") this.deps.root.querySelector<HTMLElement>(`[data-focus="unlink-yes-${CSS.escape(c.peer)}"]`)?.focus();
  }

  // ---- Peers

  private peerRow(p: McadPeerInfo) {
    const li = el("li", { className: "mcad-peer" });
    const more = el("button", { type: "button", className: "history-row-menu" });
    more.innerHTML = MORE_ICON;
    more.dataset.focus = `menu-${p.id}`;
    more.setAttribute("aria-label", `More actions for ${p.name}`);
    more.setAttribute("aria-haspopup", "menu");
    more.addEventListener("click", (e) => {
      e.stopPropagation();
      this.openPeerMenu(p, more);
    });
    li.append(el("div", { className: "mcad-peer-line" }, el("span", { className: "mcad-peer-name" }, p.name), more));

    const status = el("p", { className: "mcad-peer-status" });
    const pending = this.statuses.get(p.id);
    if (!this.statuses.has(p.id)) status.append("Checking…");
    else if (pending === null || p.syncedSeq === null) status.append(p.link === "api" ? "Waiting for first sync" : "Waiting for baseline download");
    else if (!pending?.length) status.append("In sync");
    else {
      const open = this.pendingOpen.has(p.id);
      const t = this.button(`${plural(pending.length, "board change")} pending`, () => {
        if (open) this.pendingOpen.delete(p.id);
        else this.pendingOpen.add(p.id);
        this.render();
      }, "mcad-disclosure", `pending-${p.id}`);
      t.prepend(el("span", { className: "mcad-chevron" }, "▸"));
      t.setAttribute("aria-expanded", String(open));
      status.append(t);
    }
    if (p.lastSeen !== null) status.append(" · ", this.timeButton(p.lastSeen, p.lastSeen, `seen-${p.id}`));
    li.append(status);
    if (pending?.length && this.pendingOpen.has(p.id)) {
      const shown = pending.length > 3 ? [...pending.slice(0, 2), `${pending.length - 2} more`] : pending;
      const tool = toolOf(p);
      li.append(
        el(
          "p",
          { className: "mcad-pending" },
          `Not in ${tool} yet: ${listText(shown)}. ${p.link === "api" ? `${tool} pulls on its next sync.` : "Download changes (.idx) to update it."}`,
        ),
      );
    }

    if (p.link === "api") {
      // Live sync: what the tool drew itself goes in without review (plans/mcad-sync.md step 6)
      const auto = new Switch(`Apply copper and keepouts drawn in ${toolOf(p)} without review`, p.autoApply, (on) => void this.setAutoApply(p, on, auto));
      auto.el.dataset.focus = `auto-${p.id}`;
      auto.el.classList.add("mcad-auto");
      li.append(auto.el);
    }

    if (p.link === "file") {
      const busy = !!this.busy;
      li.append(
        el(
          "div",
          { className: "mcad-files" },
          this.button("Download baseline (.idx)", () => void this.download(p, "baseline"), "", `baseline-${p.id}`, busy),
          this.button("Download changes (.idx)", () => void this.download(p, "pull"), "", `pull-${p.id}`, busy || p.syncedSeq === null),
          this.button("Upload proposal or answer (.idx)", () => this.chooseUpload(p.id), "", `upload-${p.id}`, busy),
        ),
      );
    }

    if (this.renaming === p.id) li.append(this.renameForm(p));
    if (this.confirm?.kind === "unlink" && this.confirm.peer === p.id) {
      const q = el("p", { className: "mcad-question" }, `Unlink ${p.name}? Existing board items stay.`);
      q.setAttribute("role", "alert");
      li.append(
        el(
          "div",
          { className: "mcad-actions" },
          q,
          el(
            "div",
            { className: "mcad-row" },
            this.button("Unlink", () => void this.unlink(p), "danger-btn", `unlink-yes-${p.id}`),
            this.button("Cancel", () => this.setConfirm(null), "", `unlink-no-${p.id}`),
          ),
        ),
      );
    }
    if (this.logs.has(p.id)) li.append(this.logList(p));
    return li;
  }

  private openPeerMenu(p: McadPeerInfo, button: HTMLElement) {
    const r = button.getBoundingClientRect();
    button.setAttribute("aria-expanded", "true");
    const done = () => button.setAttribute("aria-expanded", "false");
    this.menu.open({
      at: { x: r.left, y: r.bottom + 2 },
      label: p.name,
      header: p.name,
      returnFocus: button,
      items: [
        { id: "rename", label: "Rename…" },
        { id: "log", label: "Sync log and IDX files…" },
        "separator",
        { id: "unlink", label: "Unlink…", danger: true },
      ],
      onChoose: (id) => {
        done();
        if (id === "rename") {
          this.renaming = p.id;
          this.render();
          this.deps.root.querySelector<HTMLInputElement>(".mcad-rename-input")?.focus();
        } else if (id === "log") void this.openLog(p);
        else this.setConfirm({ kind: "unlink", peer: p.id });
      },
      onCancel: done,
    });
  }

  private renameForm(p: McadPeerInfo) {
    const field = input({ type: "text", className: "mcad-rename-input", value: p.name });
    field.setAttribute("aria-label", `New name for ${p.name}`);
    field.dataset.focus = `rename-${p.id}`;
    const save = () => void this.rename(p, field.value);
    field.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      save();
    });
    return el(
      "div",
      { className: "mcad-form" },
      field,
      el(
        "div",
        { className: "mcad-row" },
        this.button("Save", save, "primary-btn", `rename-save-${p.id}`),
        this.button("Cancel", () => {
          this.renaming = null;
          this.render();
        }, "", `rename-cancel-${p.id}`),
      ),
    );
  }

  private async rename(p: McadPeerInfo, name: string) {
    const clean = name.replace(/\s+/g, " ").trim();
    if (!clean) return this.deps.status("Enter a name for the MCAD tool.");
    try {
      await this.call(`/${encodeURIComponent(p.id)}`, { method: "PATCH", json: { name: clean } });
      this.renaming = null;
      await this.load();
    } catch (e) {
      this.deps.status(`Couldn't rename ${p.name}: ${e instanceof Error ? e.message : e}`);
    }
  }

  private async setAutoApply(p: McadPeerInfo, on: boolean, sw: Switch) {
    try {
      await this.call(`/${encodeURIComponent(p.id)}`, { method: "PATCH", json: { autoApply: on } });
      await this.load();
    } catch (e) {
      sw.set(!on);
      this.deps.status(`Couldn't change ${p.name}: ${e instanceof Error ? e.message : e}`);
    }
  }

  private async unlink(p: McadPeerInfo) {
    try {
      await this.call(`/${encodeURIComponent(p.id)}`, { method: "DELETE" });
      this.confirm = null;
      this.logs.delete(p.id);
      this.notices.delete(p.id);
      this.deps.status(`Unlinked ${p.name}.`);
      await this.load();
    } catch (e) {
      this.deps.status(`Couldn't unlink ${p.name}: ${e instanceof Error ? e.message : e}`);
    }
  }

  // ---- The sync log

  private async openLog(p: McadPeerInfo) {
    this.logs.set(p.id, null);
    this.render();
    try {
      const rows = await this.call<McadMessage[]>(`/${encodeURIComponent(p.id)}/messages`);
      this.logs.set(p.id, [...rows].sort((a, b) => b.n - a.n));
    } catch (e) {
      this.logs.delete(p.id);
      this.deps.status(`Couldn't load the sync log: ${e instanceof Error ? e.message : e}`);
    }
    this.render();
    this.deps.root.querySelector<HTMLElement>(`[data-focus="log-close-${CSS.escape(p.id)}"]`)?.focus();
  }

  private logList(p: McadPeerInfo) {
    const rows = this.logs.get(p.id);
    const sec = el("section", { className: "mcad-log" });
    sec.setAttribute("aria-label", `Sync log of ${p.name}`);
    sec.append(
      el(
        "div",
        { className: "mcad-log-head" },
        el("h3", {}, "Sync log and IDX files"),
        this.button("Close", () => {
          this.logs.delete(p.id);
          this.render();
          this.deps.root.querySelector<HTMLElement>(`[data-focus="menu-${CSS.escape(p.id)}"]`)?.focus();
        }, "", `log-close-${p.id}`),
      ),
    );
    if (!rows) sec.append(el("p", { className: "empty-note" }, "Loading…"));
    else if (!rows.length) sec.append(el("p", { className: "empty-note" }, "Nothing sent or received yet."));
    else {
      const ul = el("ul", { className: "mcad-log-list" });
      for (const m of rows) {
        const a = el("a", { href: `${this.api}/${encodeURIComponent(p.id)}/messages/${m.n}`, download: `${fileStem(p.name)}-${m.n}.idx`, className: "mcad-download" }, "Download");
        a.setAttribute("aria-label", `Download message ${m.n}`);
        const text = el("span", { className: "mcad-log-text" }, el("span", {}, `${m.n} · ${messageText(m)}`), this.timeButton(m.at, m.at, `log-time-${p.id}-${m.n}`));
        ul.append(el("li", {}, text, a));
      }
      sec.append(ul);
    }
    return sec;
  }

  // ---- File peers: their files through the page

  private async download(p: McadPeerInfo, what: "baseline" | "pull") {
    this.busy = p.id;
    this.render();
    try {
      const res = await fetch(`${this.api}/${encodeURIComponent(p.id)}/${what}?by=${encodeURIComponent(this.deps.user)}`, { method: "POST" });
      if (res.status === 204) return this.deps.status(`${p.name} has every board change already.`);
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      const n = res.headers.get("X-SharedCopper-Message") ?? "";
      const blob = await res.blob();
      const a = el("a", { href: URL.createObjectURL(blob), download: `${fileStem(p.name)}-${what === "baseline" ? "baseline" : "changes"}-${n}.idx` });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
    } catch (e) {
      this.deps.status(`Couldn't make the ${what === "baseline" ? "baseline" : "changes"} file: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.busy = null;
      void this.load();
    }
  }

  private chooseUpload(peer: string) {
    this.uploadFor = peer;
    this.fileInput.value = "";
    this.fileInput.click();
  }

  private async uploadChosen() {
    const peer = this.uploadFor;
    const file = this.fileInput.files?.[0];
    if (!peer || !file) return;
    const p = this.peers.find((x) => x.id === peer);
    try {
      await this.call(`/${encodeURIComponent(peer)}/upload`, { body: await file.text() });
      this.deps.status(`Received ${file.name} from ${p?.name ?? "the MCAD tool"}.`);
    } catch (e) {
      this.deps.status(`Couldn't read ${file.name}: ${e instanceof Error ? e.message : e}`);
    }
    void this.load();
  }

  // ---- Linking a tool

  private linkForm() {
    const l = this.linking!;
    const sec = el("section", { className: "mcad-link" });
    sec.setAttribute("aria-label", "Link MCAD tool");
    if (l.done) {
      const { peer, token } = l.done;
      if (token) {
        const link = `${location.origin}${this.api}/${encodeURIComponent(peer.id)}`;
        sec.append(
          el("p", {}, "Paste this link and code into the SolidWorks add-in."),
          el("div", { className: "mcad-field" }, el("span", { className: "mcad-label" }, "Link"), el("p", { className: "mcad-secret mono" }, link)),
          el("div", { className: "mcad-field" }, el("span", { className: "mcad-label" }, "Code"), el("p", { className: "mcad-secret mono" }, token)),
          el("p", { className: "mcad-note" }, "Save this code now — it won't be shown again."),
          el(
            "div",
            { className: "mcad-row" },
            this.button("Copy link", () => void this.copy(link, "Link copied."), "", "copy-link"),
            this.button("Copy code", () => void this.copy(token, "Code copied."), "", "copy-code"),
          ),
          this.button("Done", () => this.closeLink(), "primary-btn full-btn", "link-done"),
        );
      } else {
        sec.append(
          el("p", {}, `Linked ${peer.name}. Download its baseline (.idx) from its row and open it in the MCAD tool.`),
          this.button("Done", () => this.closeLink(), "primary-btn", "link-done"),
        );
      }
      return sec;
    }
    const field = input({ type: "text", className: "mcad-link-name", value: l.name, placeholder: "e.g. SolidWorks — Sam" });
    field.id = "mcad-link-name";
    field.dataset.focus = "link-name";
    field.addEventListener("input", () => (l.name = field.value));
    field.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      void this.link();
    });
    const nameLabel = el("label", { htmlFor: "mcad-link-name", className: "mcad-label" }, "Name");
    const formatLabel = el("span", { className: "mcad-label", id: "mcad-link-format" }, "Format");
    const seg = new Segmented<"api" | "file">("Format", [["api", "SolidWorks"], ["file", "IDX 3.0 file"]], l.format, (v) => (l.format = v));
    seg.el.setAttribute("aria-labelledby", "mcad-link-format");
    seg.el.removeAttribute("aria-label");
    for (const b of seg.el.querySelectorAll<HTMLElement>("button")) b.dataset.focus = `format-${b.dataset.value}`;
    sec.append(
      el("div", { className: "mcad-field" }, nameLabel, field),
      el("div", { className: "mcad-field" }, formatLabel, seg.el),
      el(
        "div",
        { className: "mcad-row" },
        this.button("Link", () => void this.link(), "primary-btn", "link-go", !!this.busy),
        this.button("Cancel", () => this.closeLink(), "", "link-cancel"),
      ),
    );
    return sec;
  }

  private closeLink() {
    this.linking = null;
    this.render();
    this.deps.root.querySelector<HTMLElement>('[data-focus="link-open"]')?.focus();
  }

  private async link() {
    const l = this.linking;
    if (!l || l.done || this.busy) return;
    const name = l.name.replace(/\s+/g, " ").trim();
    if (!name) return this.deps.status("Enter a name for the MCAD tool.");
    this.busy = "link";
    this.render();
    try {
      const peer = await this.call<McadPeerInfo & { token?: string }>("", {
        json: l.format === "api" ? { name, format: "idx-4.5", link: "api", by: this.deps.user } : { name, format: "idx-3.0", link: "file", by: this.deps.user },
      });
      const { token, ...info } = peer;
      l.done = { peer: info, token };
      this.deps.status(`Linked ${info.name}.`);
    } catch (e) {
      this.deps.status(`Couldn't link the MCAD tool: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.busy = null;
    }
    await this.load();
    this.deps.root.querySelector<HTMLElement>('[data-focus="copy-link"], [data-focus="link-done"]')?.focus();
  }

  private async copy(text: string, done: string) {
    try {
      await navigator.clipboard.writeText(text);
      this.deps.status(done);
    } catch (e) {
      this.deps.status(`Couldn't copy: ${e instanceof Error ? e.message : e}`);
    }
  }

  // ---- Preview, apply, reject

  /** Leave the preview (the live board again). */
  async exitPreview() {
    this.previewing = null;
    if (this.deps.history.showingExternal) await this.deps.history.backToLive();
    this.render();
  }

  /** History's preview of the checked changes (never automatic: it makes the board read-only). */
  async preview(peer: string) {
    const r = this.reviews.get(peer);
    if (!r || this.busy) return;
    const { accept, proposals } = this.choice(r);
    if (!accept.length) {
      if (this.previewing?.peer === peer && this.deps.history.showingExternal) await this.deps.history.backToLive();
      this.previewing = null;
      this.render();
      return;
    }
    try {
      await this.deps.session.settled(15_000);
      const plan = await this.call<HistoryPlan>(`/${encodeURIComponent(peer)}/review/plan`, { json: { accept, proposals } });
      this.previewing = { peer, plan };
      const n = accept.length;
      await this.deps.history.showExternal(plan, {
        title: `Previewing MCAD proposal (${r.peer.name})`,
        apply: { label: `Apply ${n} for everyone`, run: () => void this.answer(peer, false) },
      });
    } catch (e) {
      if (e instanceof HttpError && e.status === 409) {
        this.deps.status("The proposal changed meanwhile. Review it again.");
        void this.load();
      } else this.deps.status(`Couldn't preview the changes: ${e instanceof Error ? e.message : e}`);
    }
    this.render();
  }

  /** Answer the peer's waiting proposals: the checked changes go in as one group of this page's, or none. */
  async answer(peer: string, rejectAll: boolean) {
    const r = this.reviews.get(peer);
    if (!r || this.busy) return;
    const choice = this.choice(r);
    const accept = rejectAll ? [] : choice.accept;
    const name = r.peer.name;
    this.busy = peer;
    this.confirm = null;
    for (const x of choice.proposals) this.answeredHere.add(`${peer}:${x}`);
    this.render();
    const gid = crypto.randomUUID();
    const adopted = accept.length ? this.deps.session.adopt(gid) : null;
    try {
      await this.deps.session.settled(15_000);
      // The plan, for DRC after it (the preview's, when it shows these changes)
      let plan = this.previewing?.peer === peer && this.deps.history.showingExternal ? this.previewing.plan : null;
      if (accept.length && !plan) plan = await this.call<HistoryPlan>(`/${encodeURIComponent(peer)}/review/plan`, { json: { accept, proposals: choice.proposals } });
      const res = await this.call<{ seq: number; accepted: number; rejected: number; proposals: number[] }>(`/${encodeURIComponent(peer)}/review/answer`, {
        json: { accept, proposals: choice.proposals, by: this.deps.user, ...(accept.length ? { gid } : {}) },
      });
      if (!res.accepted) adopted?.drop();
      if (this.deps.history.showingExternal) await this.deps.history.backToLive();
      this.previewing = null;
      this.unchecked.delete(peer);
      this.refusedOpen.delete(peer);
      this.reviews.delete(peer);
      this.deps.status(
        res.accepted
          ? `Applied ${plural(res.accepted, "MCAD change")} for everyone. Press ${UNDO_KEY} to undo.`
          : `Rejected ${plural(this.rejectable(r), "MCAD change")} from ${name}.`,
      );
      this.busy = null;
      await this.load();
      if (res.accepted && plan) void this.drcAfter(plan, name);
    } catch (e) {
      adopted?.drop();
      for (const x of choice.proposals) this.answeredHere.delete(`${peer}:${x}`);
      if (e instanceof HttpError && e.status === 409) {
        if (this.deps.history.showingExternal) await this.deps.history.backToLive();
        this.previewing = null;
        this.deps.status("Nothing was applied — the live board changed. Review the updated proposal.");
        this.busy = null;
        await this.load();
      } else this.deps.status(`Couldn't answer ${name}: ${e instanceof Error ? e.message : e}`);
    } finally {
      this.busy = null;
      this.render();
    }
  }

  /** Once the group is sequenced: DRC, and what it left where the changes went (History's card). */
  private async drcAfter(plan: HistoryPlan, name: string) {
    const t = `DRC: ${name}`;
    this.report = { title: t, running: true };
    this.deps.focusMarkers([]);
    this.render();
    const r = await opDrc(this.deps.session, plan);
    if (!this.report || !("running" in this.report) || this.report.title !== t) return;
    if (!r || "error" in r) {
      this.report = null;
      this.render();
      if (r) this.deps.status(`DRC after the change failed${r.error ? `: ${r.error}` : ""}.`);
      return;
    }
    this.report = { ...r, title: t };
    this.deps.focusMarkers([...r.dangling, ...r.unconnected, ...r.other]);
    this.render();
  }

  dismissReport() {
    this.report = null;
    this.deps.focusMarkers([]);
    this.render();
  }
}

/** The box around every change's box. */
function unionBox(boxes: (Box | null | undefined)[]): Box | null {
  const bs = boxes.filter((b): b is Box => !!b);
  if (!bs.length) return null;
  const x0 = Math.min(...bs.map((b) => b[0]));
  const y0 = Math.min(...bs.map((b) => b[1]));
  const x1 = Math.max(...bs.map((b) => b[0] + b[2]));
  const y1 = Math.max(...bs.map((b) => b[1] + b[3]));
  return [x0, y0, x1 - x0, y1 - y0];
}

/** A file name from a peer's name ("SolidWorks — Sam" -> "SolidWorks-Sam"). */
const fileStem = (name: string) => name.replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "mcad";

/** A sync log row's line. */
function messageText(m: McadMessage) {
  const waiting = m.status === "pending" ? " · waiting for an answer" : "";
  if (m.kind === "baseline") return "Baseline sent";
  if (m.kind === "proposal") return m.direction === "in" ? `Proposal received${waiting}` : `Board changes sent${waiting}`;
  return m.direction === "in" ? `Answer received${m.answers !== null ? ` (to ${m.answers})` : ""}` : `Answer sent${m.answers !== null ? ` (to ${m.answers})` : ""}`;
}
