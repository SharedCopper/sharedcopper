// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Assistant panel (plans/ai-allowance.md): ask Claude about the open design, in the right dock under Agent
// proposals. It reads the board and its project's schematic, runs DRC and ERC, and looks at renders with the user's
// own access (the server's MCP tools, read-only), and answers as it goes. A follow-up continues the conversation.
//
// Shown only where the server has AI on and the signed-in user may ask about this document (GET /api/ai?doc=). Each
// question is charged to the user's own allowance (their personal org's Usage card), and the panel's head says what's
// left; with their own API key saved (Settings), it's asked with that instead and takes no credits. The answer streams from POST /api/ai/chat as server-sent events (server/src/ai/http.ts); Stop drops the
// stream, and the server finishes (and charges) the model call it's in, then stops.

import { creditsNumber, creditsText } from "../credits";
import { answerNodes, parseAnswer } from "./assistant-text";
import type { AiStatus, AiStreamEvents } from "./protocol";
import "./assistant-panel.css";

export interface AssistantDeps {
  /** The dock section, shown while the assistant is on here. */
  section: HTMLElement;
  /** Where the panel goes (the section's body). */
  root: HTMLElement;
  doc: string;
  status(text: string): void;
}

type EndLink = "usage" | "key";

/** One question and its answer, as the panel shows them. */
interface Exchange {
  question: string;
  answer: string;
  /** Tools run for it, in order; ok is null while one runs. */
  tools: { name: string; ok: boolean | null }[];
  credits: number;
  /** Set when it's over; link: the note ends with a link to the Usage card, or to their API key's settings. */
  end: { note: string | null; error: boolean; link?: EndLink } | null;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { className?: string } = {}, ...children: (Node | string)[]) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children);
  return e;
};

/** Each tool in the answer's progress: while it runs, once it's done, and when it failed. */
const TOOL_LABELS: Record<string, [string, string, string]> = {
  board_summary: ["Reading the board…", "Read the board", "Couldn't read the board"],
  find_items: ["Searching the board…", "Searched the board", "Couldn't search the board"],
  get_item: ["Inspecting an item…", "Inspected an item", "Couldn't inspect an item"],
  run_drc: ["Running DRC…", "Ran DRC", "Couldn't run DRC"],
  run_erc: ["Running ERC…", "Ran ERC", "Couldn't run ERC"],
  render_board: ["Rendering the board…", "Rendered the board", "Couldn't render the board"],
  schematic_summary: ["Reading the schematic…", "Read the schematic", "Couldn't read the schematic"],
};

function toolLabel(t: Exchange["tools"][number]): string {
  const [running, done, failed] = TOOL_LABELS[t.name] ?? [`${t.name}…`, t.name, `${t.name} failed`];
  return t.ok === null ? running : t.ok ? done : failed;
}

/** Questions to start from. */
const STARTERS = ["Review this board", "Check decoupling", "Explain DRC errors"];

/** The longest question (the server's limit). */
const MAX_QUESTION = 8000;

/** A moment, in the viewer's time zone ("Dec 31, 4:00 PM PST": the month resets at 00:00 UTC, the day before in the
 *  Americas). */
const day = (ms: number) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });

/** What the end of an answer says, by how it stopped (null: nothing to add). */
function endNote(stop: AiStreamEvents["done"]["stop"]): string | null {
  switch (stop) {
    case "max_tokens":
      return "The answer hit the length limit. Ask Claude to continue, or narrow your question.";
    case "turns":
      return "Claude hit the step limit for one question. Ask it to continue, or narrow your question.";
    case "spend":
      return "Claude stopped: your credits are used up, or this server reached its shared monthly limit.";
    case "refusal":
      return "Claude declined to answer that.";
    default:
      return null;
  }
}

export class AssistantPanel {
  private state: AiStatus | null = null;
  private conversation: string | null = null;
  private exchanges: Exchange[] = [];
  private asking: AbortController | null = null;
  private loadToken = 0;
  /** The current answer's element, redrawn as text arrives (once a frame). */
  private answerEl: HTMLElement | null = null;
  private redraw = 0;

  private readonly meter = el("p", { className: "assistant-meter" });
  private readonly log = el("div", { className: "assistant-log" });
  private readonly input: HTMLTextAreaElement;
  private readonly askBtn = el("button", { type: "button", className: "primary-btn" }, "Ask");
  private readonly newBtn = el("button", { type: "button" }, "New chat");
  private readonly note = el("p", { className: "assistant-note" });

  constructor(private readonly deps: AssistantDeps) {
    // (a native textarea: the one control the browser has for typing a question)
    this.input = document.createElement("textarea");
    this.input.className = "assistant-input";
    this.input.rows = 3;
    this.input.maxLength = MAX_QUESTION;
    this.input.placeholder = "Ask about this design";
    this.input.setAttribute("aria-label", "Question for Claude");
    this.input.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
      e.preventDefault();
      void this.ask();
    });
    this.input.addEventListener("input", () => this.renderControls());
    this.askBtn.addEventListener("click", () => (this.asking ? this.stop() : void this.ask()));
    this.newBtn.addEventListener("click", () => this.reset());
    this.log.setAttribute("role", "log");
    this.log.setAttribute("aria-label", "Conversation with Claude");
    const controls = el("div", { className: "assistant-row" }, this.askBtn, this.newBtn);
    deps.root.replaceChildren(this.meter, this.log, this.input, controls, this.note);
    void this.load();
  }

  /** Whether the assistant is on here, and the allowance left. */
  async load() {
    const token = ++this.loadToken;
    try {
      const res = await fetch(`/api/ai?doc=${encodeURIComponent(this.deps.doc)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const s = (await res.json()) as AiStatus;
      if (token !== this.loadToken) return;
      this.state = s;
    } catch (e) {
      if (token !== this.loadToken) return;
      // (the server is there, since the board is: say so in the panel rather than hide it)
      console.error("assistant: couldn't load its status", e);
      if (!this.state) return;
    }
    this.render();
  }

  // ---- Rendering

  render() {
    const s = this.state;
    this.deps.section.hidden = !s?.on;
    if (!s?.on) return;
    this.renderMeter(s);
    this.renderNote(s);
    this.renderLog();
    this.renderControls();
  }

  /** A link to the user's Usage card. */
  private usageLink(text = "Usage") {
    return el("a", { href: `/${encodeURIComponent(this.state?.on ? this.state.org : "")}#usage` }, text);
  }

  /** A link to the user's own API key's settings. */
  private keyLink(text: string) {
    return el("a", { href: "/settings#assistant" }, text);
  }

  /** Whether the user asks with their own API key: credits and the server's limit don't matter. */
  private ownKey() {
    return !!this.state?.on && this.state.ownKey;
  }

  /** Whether the user's allowance is used up for the month. */
  private spent() {
    const s = this.state;
    return !!s?.on && !s.ownKey && s.limitCredits !== null && s.usedCredits >= s.limitCredits;
  }

  /** Whether the user can't ask now: their allowance is used up, or the assistant is paused for everyone. */
  private blocked() {
    const s = this.state;
    return !!s?.on && !s.ownKey && (s.paused || this.spent());
  }

  /** Whether the user's account gets no credits at all (an admin's limit of 0), so there's nothing to wait for. */
  private none() {
    return !!this.state?.on && !this.state.ownKey && this.state.limitCredits === 0;
  }

  private renderNote(s: Extract<AiStatus, { on: true }>) {
    this.note.replaceChildren("Claude is read-only and can be wrong: check its answers against the design.");
    if (s.creditTerms && !s.ownKey) this.note.append(" By asking, you agree to the ", el("a", { href: s.creditTerms, target: "_blank", rel: "noopener" }, "credit terms"), ".");
    if (this.blocked()) this.note.append(" To keep asking now, ", this.keyLink("add your own Claude API key"), ".");
  }

  private renderMeter(s: Extract<AiStatus, { on: true }>) {
    const paused = this.blocked();
    this.meter.classList.toggle("paused", paused);
    if (s.ownKey) this.meter.replaceChildren("Using your Claude API key · ", this.keyLink("Settings"));
    else if (this.none()) this.meter.replaceChildren("Your account doesn't get Assistant credits · ", this.usageLink());
    else if (s.paused) this.meter.replaceChildren(`Paused for everyone until ${day(s.resets)}: this server reached its shared monthly limit · `, this.usageLink());
    else if (s.limitCredits === null) this.meter.replaceChildren(`${creditsText(s.usedCredits)} used this month · `, this.usageLink());
    else if (paused) this.meter.replaceChildren(`All ${creditsText(s.limitCredits)} used · resets ${day(s.resets)} · `, this.usageLink());
    else this.meter.replaceChildren(`${creditsNumber(s.usedCredits)} of ${creditsText(s.limitCredits)} used · resets ${day(s.resets)} · `, this.usageLink());
  }

  private renderLog() {
    if (!this.exchanges.length) {
      const intro = el("p", { className: "assistant-intro" }, "Ask Claude about this design. It reads the board and schematic, and runs DRC and ERC." + (this.state?.on && !this.state.ownKey && this.state.limitCredits ? " Questions use your free monthly credits." : ""));
      const starters = el("div", { className: "assistant-starters" });
      starters.setAttribute("role", "group");
      starters.setAttribute("aria-label", "Questions to start from");
      for (const q of STARTERS) {
        const b = el("button", { type: "button", className: "chip" }, q);
        b.addEventListener("click", () => void this.ask(q));
        starters.append(b);
      }
      this.log.replaceChildren(intro, starters);
      this.answerEl = null;
      return;
    }
    this.log.replaceChildren(...this.exchanges.map((x, i) => this.exchange(x, i === this.exchanges.length - 1)));
  }

  private exchange(x: Exchange, last: boolean) {
    const sec = el("section", { className: "assistant-exchange" });
    sec.append(el("p", { className: "assistant-question" }, x.question));
    if (x.tools.length) {
      const steps = el("ul", { className: "assistant-steps" });
      steps.setAttribute("aria-label", "What Claude did");
      for (const t of x.tools) steps.append(el("li", { className: t.ok === false ? "failed" : "" }, toolLabel(t)));
      sec.append(steps);
    }
    const answer = el("div", { className: "assistant-answer" }, ...answerNodes(parseAnswer(x.answer)));
    if (!x.answer && !x.end) answer.append(el("p", { className: "assistant-thinking" }, "Thinking…"));
    sec.append(answer);
    if (last) this.answerEl = answer;
    if (x.end?.note) sec.append(el("p", { className: x.end.error ? "assistant-error" : "assistant-end" }, x.end.note, ...(x.end.link === "usage" ? [" ", this.usageLink("View usage")] : x.end.link === "key" ? [" ", this.keyLink("API key settings")] : [])));
    if (x.end && x.credits > 0) sec.append(el("p", { className: "assistant-cost" }, `This answer: ${creditsText(x.credits)}`));
    return sec;
  }

  private renderControls() {
    const s = this.state;
    const paused = this.blocked();
    const asking = !!this.asking;
    this.askBtn.textContent = asking ? "Stop" : "Ask";
    this.askBtn.className = asking ? "" : "primary-btn";
    this.askBtn.disabled = !asking && (paused || !this.input.value.trim());
    this.input.disabled = paused;
    this.input.placeholder = this.none() ? "You need credits to ask" : s?.on && paused ? `You can ask again after ${day(s.resets)}` : "Ask about this design";
    this.newBtn.hidden = !this.exchanges.length;
    this.newBtn.disabled = asking;
    for (const b of this.log.querySelectorAll<HTMLButtonElement>(".assistant-starters button")) b.disabled = asking || paused;
  }

  /** The current answer's text again, once a frame. */
  private scheduleAnswer() {
    if (this.redraw) return;
    this.redraw = requestAnimationFrame(() => {
      this.redraw = 0;
      const x = this.exchanges.at(-1);
      if (!x || !this.answerEl) return;
      const pinned = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 24;
      this.answerEl.replaceChildren(...answerNodes(parseAnswer(x.answer)));
      if (pinned) this.log.scrollTop = this.log.scrollHeight;
    });
  }

  // ---- Asking

  /** Ask @a question (or what's typed), going on from the conversation so far. */
  async ask(question = this.input.value.trim()) {
    if (this.asking || !question || !this.state?.on || this.blocked()) return;
    const x: Exchange = { question, answer: "", tools: [], credits: 0, end: null };
    this.exchanges.push(x);
    if (question === this.input.value.trim()) this.input.value = "";
    const abort = (this.asking = new AbortController());
    this.render();
    this.log.scrollTop = this.log.scrollHeight;
    const finish = (note: string | null, error = false, link?: EndLink) => {
      x.end ??= { note, error, link };
    };
    try {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ doc: this.deps.doc, question, ...(this.conversation ? { conversation: this.conversation } : {}) }),
        signal: abort.signal,
      });
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      await readEvents(res.body, (event, data) => this.heard(x, event, data, finish));
      finish(null);
    } catch (e) {
      if (abort.signal.aborted) finish(this.ownKey() ? "Stopped. Anthropic bills you for the work done, including the step in progress." : "Stopped. The step Claude was on still uses credits.");
      else finish(`Claude couldn't answer: ${e instanceof Error ? e.message : e}`, true);
    }
    this.asking = null;
    this.deps.status(abort.signal.aborted ? "Claude stopped." : x.end?.error ? "Claude couldn't answer." : "Claude answered.");
    this.render();
    void this.load();
  }

  private heard(x: Exchange, event: string, data: unknown, finish: (note: string | null, error?: boolean, link?: EndLink) => void) {
    const e = data as AiStreamEvents[keyof AiStreamEvents];
    switch (event as keyof AiStreamEvents) {
      case "conversation":
        this.conversation = (e as AiStreamEvents["conversation"]).id;
        return;
      case "text":
        x.answer += (e as AiStreamEvents["text"]).text;
        this.scheduleAnswer();
        return;
      case "tool": {
        const name = (e as AiStreamEvents["tool"]).name;
        // (a paragraph break between what it said before a tool and after)
        if (x.answer && !x.answer.endsWith("\n\n")) x.answer += "\n\n";
        x.tools.push({ name, ok: null });
        this.renderLog();
        return;
      }
      case "tool_done": {
        const t = x.tools.findLast((t) => t.ok === null);
        if (t) t.ok = (e as AiStreamEvents["tool_done"]).ok;
        this.renderLog();
        return;
      }
      case "used":
        x.credits = (e as AiStreamEvents["used"]).credits;
        return;
      case "done":
        finish(endNote((e as AiStreamEvents["done"]).stop));
        return;
      case "error": {
        const err = e as AiStreamEvents["error"];
        const s = this.state?.on ? this.state : null;
        // (the page's own words where it knows more: dates in the viewer's time zone, a link to Usage)
        if (err.kind === "allowance" && s?.limitCredits === 0) finish("Your account doesn't get Assistant credits. A server admin can change that.", true, "usage");
        else if (err.kind === "allowance" && s?.limitCredits != null) finish(`You've used your ${creditsText(s.limitCredits)} for this month. They reset ${day(s.resets)}.`, true, "usage");
        else if (err.kind === "paused" && err.resets) finish(`The assistant is paused for everyone until ${day(err.resets)}: this server reached its shared monthly limit.`, true);
        else finish(err.message, true, err.kind === "key" ? "key" : undefined);
        return;
      }
    }
  }

  /** Stop listening: the server finishes the model call it's in, charges it, and stops. */
  private stop() {
    this.asking?.abort();
  }

  /** A new conversation (the old one is forgotten by the server after a while). */
  private reset() {
    if (this.asking) return;
    this.conversation = null;
    this.exchanges = [];
    this.render();
    this.input.focus();
  }
}

/** Read server-sent events from @a body, calling @a on for each (named event, JSON data). */
async function readEvents(body: ReadableStream<Uint8Array>, on: (event: string, data: unknown) => void) {
  const reader = body.getReader();
  const text = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += text.decode(value, { stream: true });
    let end: number;
    while ((end = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, end);
      buf = buf.slice(end + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event: ")) event = line.slice(7);
        else if (line.startsWith("data: ")) data.push(line.slice(6));
      }
      if (data.length) on(event, JSON.parse(data.join("\n")));
    }
  }
}
