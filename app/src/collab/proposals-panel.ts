// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Proposals panel (plans/mcp-agents.md step 5d): agents' edits held for review (an MCP edit tool called with
// propose: true), and plugins' (app/src/plugins/design.ts), one card each: who, their note, what it does. Preview shows it with History's diff
// (HistoryPanel.showExternal); Accept applies it on the server as one group by "<agent> (accepted by <name>)", or
// says the board changed under it (409); Reject keeps an optional reason the agent reads (list_proposals).
//
// Every page of the board hears of a proposal arriving or being answered (the session's "proposals" messages), so
// the cards, the heading count and the toolbar badge stay current. Server side: DocSession.agentEdit,
// planProposal, answerProposal, and the /api/boards/<id>/proposals routes in server/src/main.ts.

import { localTime, plural, utcTime, type HistoryPanel } from "./history-panel";
import type { AgentProposal, HistoryPlan } from "./protocol";
import type { CollabSession } from "./session";
import "./proposals-panel.css";
import { reveal } from "../phone-panes";

export interface ProposalsDeps {
  session: CollabSession;
  history: HistoryPanel;
  /** The dock section, shown while a proposal waits. */
  section: HTMLElement;
  /** Where the cards go (the section's body). */
  root: HTMLElement;
  /** The toolbar button that shows while a proposal waits; its `.drc-badge` holds the count. */
  badge: HTMLButtonElement;
  doc: string;
  status(text: string): void;
  /** Open the section (it may be collapsed). */
  reveal(): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...children: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class ProposalsPanel {
  private waiting: AgentProposal[] = [];
  private loaded = false;
  private loadToken = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private busy: string | null = null;
  /** The proposal whose Reject asks "why?" inline, and the reason typed so far. */
  private rejecting: { id: string; reason: string } | null = null;
  private previewing: string | null = null;
  /** Proposals this page answered: their "answered" message is this page's own. */
  private readonly answeredHere = new Set<string>();
  private showUtc = false;
  private readOnly: boolean;
  private readonly api: string;

  constructor(private readonly deps: ProposalsDeps) {
    this.api = `/api/boards/${encodeURIComponent(deps.doc)}/proposals`;
    this.readOnly = deps.session.readOnly;
    deps.badge.addEventListener("click", () => void this.show());
    deps.root.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !this.rejecting) return;
      e.preventDefault();
      e.stopPropagation();
      this.rejecting = null;
      this.render();
    });
    deps.session.onProposals((id, status) => this.heard(id, status));
    deps.session.onChange(() => {
      if (deps.session.readOnly === this.readOnly) return;
      this.readOnly = deps.session.readOnly;
      this.render();
    });
    void this.load();
  }

  /** Open the section on its first card (the toolbar badge). */
  async show() {
    this.deps.section.hidden = false;
    this.deps.reveal();
    await this.load();
    reveal(this.deps.section, "start");
    this.deps.root.querySelector<HTMLElement>(".proposal-card button")?.focus();
  }

  // ---- Loading

  private async call<T>(path: string, json?: unknown): Promise<T> {
    const res = await fetch(`${this.api}${path}`, {
      method: json === undefined ? "GET" : "POST",
      headers: json === undefined ? undefined : { "Content-Type": "application/json" },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new HttpError(res.status, body.error ?? `HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  private schedule(ms = 150) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.load();
    }, ms);
  }

  /** The waiting proposals, oldest first (the order they were made in). */
  async load() {
    const token = ++this.loadToken;
    try {
      const all = await this.call<AgentProposal[]>("");
      if (token !== this.loadToken) return;
      this.waiting = all.filter((p) => p.status === "pending").sort((a, b) => a.at - b.at);
      if (this.rejecting && !this.waiting.some((p) => p.id === this.rejecting?.id)) this.rejecting = null;
      this.loaded = true;
      this.render();
    } catch (e) {
      if (token !== this.loadToken) return;
      this.loaded = true;
      this.deps.root.replaceChildren(el("p", { className: "empty-note" }, `Couldn't load the proposals: ${e instanceof Error ? e.message : e}`));
    }
  }

  /** A proposal arrived, or a page (this one or another) answered one. */
  private heard(id: string, status: AgentProposal["status"]) {
    if (status !== "pending" && !this.answeredHere.has(id)) {
      const p = this.waiting.find((x) => x.id === id);
      if (p) this.deps.status(`Someone ${status} the proposal from ${p.author}.`);
      if (this.previewing === id) void this.exitPreview();
      if (this.rejecting?.id === id) this.rejecting = null;
    }
    this.schedule();
  }

  // ---- Rendering

  render() {
    if (!this.loaded) return;
    this.deps.section.hidden = !this.waiting.length;
    this.renderCounts();
    const children: Node[] = this.waiting.map((p) => this.card(p));
    // Keep the scroll position and the focused control across a re-render
    const focused = document.activeElement as HTMLElement | null;
    const focusKey = focused && this.deps.root.contains(focused) ? focused.dataset.focus : undefined;
    const scroll = this.deps.root.scrollTop;
    this.deps.root.replaceChildren(...children);
    this.deps.root.scrollTop = scroll;
    if (focusKey) this.deps.root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus();
  }

  /** The heading's count and the toolbar badge. */
  private renderCounts() {
    const n = this.waiting.length;
    const toggle = this.deps.section.querySelector<HTMLElement>(".dock-head .panel-toggle");
    if (toggle) {
      let count = toggle.querySelector<HTMLElement>(".proposals-count");
      if (n && !count) toggle.append((count = el("span", { className: "drc-badge proposals-count" })));
      if (count) {
        count.hidden = !n;
        count.textContent = String(n);
      }
      if (n) toggle.setAttribute("aria-label", `Proposals, ${n} waiting`);
      else toggle.removeAttribute("aria-label");
    }
    const b = this.deps.badge;
    b.hidden = !n;
    const badge = b.querySelector<HTMLElement>(".drc-badge");
    if (badge) badge.textContent = String(n);
    b.setAttribute("aria-label", `Proposals, ${n} waiting`);
  }

  private button(label: string, onClick: () => void, cls: string, focus: string, disabled = false) {
    const b = el("button", { type: "button", className: cls }, label);
    b.dataset.focus = focus;
    b.disabled = disabled;
    b.addEventListener("click", onClick);
    return b;
  }

  /** When it was made: local first, UTC one tap away (one setting for the panel). */
  private timeButton(at: number, focus: string) {
    const local = localTime(at);
    const utc = utcTime(at);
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

  private card(p: AgentProposal) {
    const sec = el("section", { className: "proposal-card" });
    sec.setAttribute("aria-label", `Proposal from ${p.author}`);
    sec.append(
      el("p", { className: "proposal-head" }, el("strong", {}, "Proposal"), " · ", this.timeButton(p.at, `time-${p.id}`)),
      el("p", { className: "proposal-author" }, p.author),
    );
    if (p.note) sec.append(el("blockquote", { className: "proposal-note" }, `“${p.note}”`));
    sec.append(el("p", { className: "proposal-summary" }, `${p.summary} · ${plural(p.changed.length, "item")}`));

    const busy = !!this.busy;
    const actions = el("div", { className: "proposal-actions" });
    const previewing = this.previewing === p.id && this.deps.history.showingExternal;
    const preview = this.button(previewing ? "Exit preview" : "Preview", () => void (previewing ? this.exitPreview() : this.preview(p)), "full-btn proposal-preview", `preview-${p.id}`, busy);
    preview.setAttribute("aria-pressed", String(previewing));
    actions.append(preview);
    if (this.readOnly) {
      actions.append(el("p", { className: "proposal-why" }, "You can view this board only. An editor or owner can accept or reject the proposal."));
    } else if (this.rejecting?.id === p.id) {
      const q = el("p", { className: "proposal-question" }, `Reject the proposal from ${p.author}?`);
      // (a native text input: the one control the browser has for it)
      const reason = document.createElement("input");
      reason.type = "text";
      reason.className = "proposal-reason";
      reason.value = this.rejecting.reason;
      reason.placeholder = "Reason (optional)";
      reason.dataset.focus = `reason-${p.id}`;
      reason.setAttribute("aria-label", "Reason for rejecting (optional; an agent reads it)");
      reason.maxLength = 2000;
      reason.addEventListener("input", () => {
        if (this.rejecting) this.rejecting.reason = reason.value;
      });
      reason.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        e.preventDefault();
        void this.answer(p, false);
      });
      actions.append(
        q,
        reason,
        el(
          "div",
          { className: "proposal-row" },
          this.button("Reject", () => void this.answer(p, false), "danger-btn", `reject-yes-${p.id}`, busy),
          this.button("Cancel", () => this.setRejecting(null), "", `reject-no-${p.id}`, busy),
        ),
      );
    } else {
      const accept = this.button("Accept", () => void this.answer(p, true), "primary-btn proposal-accept", `accept-${p.id}`, busy);
      actions.append(el("div", { className: "proposal-row" }, accept, this.button("Reject…", () => this.setRejecting(p.id), "", `reject-${p.id}`, busy)));
    }
    sec.append(actions);
    return sec;
  }

  private setRejecting(id: string | null) {
    this.rejecting = id ? { id, reason: "" } : null;
    this.render();
    if (id) this.deps.root.querySelector<HTMLElement>(`[data-focus="reason-${CSS.escape(id)}"]`)?.focus();
    else this.deps.root.querySelector<HTMLElement>(".proposal-card button")?.focus();
  }

  // ---- Preview, accept, reject

  async preview(p: AgentProposal) {
    if (this.busy) return;
    try {
      await this.deps.session.settled(15_000);
      const plan = await this.call<HistoryPlan>(`/${encodeURIComponent(p.id)}/plan`, {});
      this.previewing = p.id;
      await this.deps.history.showExternal(plan, {
        title: `Previewing ${p.author}'s proposal`,
        apply: { label: this.readOnly ? "Exit preview" : "Accept for everyone", run: () => void (this.readOnly ? this.exitPreview() : this.answer(p, true)) },
      });
    } catch (e) {
      this.deps.status(`Couldn't preview the proposal: ${e instanceof Error ? e.message : e}`);
      if (e instanceof HttpError && e.status === 409) void this.load();
    }
    this.render();
  }

  private async exitPreview() {
    this.previewing = null;
    if (this.deps.history.showingExternal) await this.deps.history.backToLive();
    this.render();
  }

  /** Accept (the server applies it as one group) or reject it, with the reason typed. */
  async answer(p: AgentProposal, accept: boolean) {
    if (this.busy) return;
    const reason = accept ? undefined : this.rejecting?.reason.trim() || undefined;
    this.busy = p.id;
    this.answeredHere.add(p.id);
    this.render();
    try {
      if (accept) await this.deps.session.settled(15_000);
      await this.call<AgentProposal>(`/${encodeURIComponent(p.id)}/answer`, { accept, ...(reason ? { reason } : {}) });
      this.rejecting = null;
      if (this.previewing === p.id) await this.exitPreview();
      this.deps.status(accept ? `Accepted the proposal from ${p.author}.` : `Rejected the proposal from ${p.author}.`);
    } catch (e) {
      this.answeredHere.delete(p.id);
      this.deps.status(e instanceof HttpError && e.status === 409 ? `Couldn't accept the proposal: ${e.message}` : `Couldn't ${accept ? "accept" : "reject"} the proposal: ${e instanceof Error ? e.message : e}`);
    }
    this.busy = null;
    await this.load();
  }
}
