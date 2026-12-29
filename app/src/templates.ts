// SPDX-License-Identifier: AGPL-3.0-or-later
// The New repository page's project templates: KiCad's own (GET /api/templates, server/src/templates.ts), a picture and
// a name each, one of them chosen, and what it is and who made it below them.

import { api, h } from "./pages/ui";

export interface Template {
  id: string;
  title: string;
  description: string;
  credits: string[];
  image: string | null;
}

export class TemplatePicker {
  readonly el = h("div", { className: "templates", role: "radiogroup" });
  readonly about = h("div", { className: "template-about muted small", role: "status" });
  chosen: Template | null = null;
  private list: Template[] = [];
  private source = "";
  private cards: HTMLButtonElement[] = [];
  private asked: Promise<void> | null = null;

  constructor(private readonly onChoose: (t: Template) => void) {
    this.el.addEventListener("keydown", (e) => this.key(e));
  }

  /** Read the templates, once; again after it failed. */
  load(): Promise<void> {
    return (this.asked ??= this.read().catch((err: Error) => {
      this.asked = null;
      const retry = h("button", { type: "button", text: "Try again" });
      retry.addEventListener("click", () => void this.load());
      this.el.replaceChildren(h("p", { className: "error", role: "alert", text: `Couldn't load the templates: ${err.message}` }), retry);
    }));
  }

  private async read() {
    this.el.replaceChildren(h("p", { className: "muted", text: "Loading…" }));
    ({ templates: this.list, source: this.source } = await api<{ templates: Template[]; source: string }>("/api/templates"));
    this.cards = this.list.map((t) => {
      const card = h(
        "button",
        { type: "button", role: "radio", className: "template", "aria-checked": "false", "data-template": t.id },
        h("span", { className: "template-picture" }, ...(t.image ? [h("img", { src: `/api/templates/images/${encodeURIComponent(t.image)}`, alt: "", loading: "lazy" })] : [])),
        h("span", { text: t.title }),
      );
      card.addEventListener("click", () => this.choose(t));
      return card;
    });
    this.el.replaceChildren(...this.cards);
    this.show();
  }

  private choose(t: Template, focus = false) {
    this.chosen = t;
    this.show();
    if (focus) this.cards[this.list.indexOf(t)].focus();
    this.onChoose(t);
  }

  private show() {
    const at = this.chosen ? this.list.indexOf(this.chosen) : -1;
    this.cards.forEach((c, i) => {
      c.setAttribute("aria-checked", String(i === at));
      c.tabIndex = i === Math.max(at, 0) ? 0 : -1;
    });
    const t = this.chosen;
    if (!t) return this.about.replaceChildren(h("p", { className: "muted", text: "Choose a template to see what it includes." }));
    const library = h("a", { href: this.source, target: "_blank", rel: "noopener", text: "KiCad's template library" });
    this.about.replaceChildren(h("p", { text: t.description }), h("p", {}, "From ", library, ` (CC BY-SA 4.0).${t.credits.length ? ` ${t.credits.join(", ")}.` : ""}`));
  }

  /** Arrow keys go to the next one, and up and down to the one above or below. */
  private key(e: KeyboardEvent) {
    const at = this.cards.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    const top = this.cards[0].offsetTop;
    const columns = Math.max(1, this.cards.filter((c) => c.offsetTop === top).length);
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[e.key];
    const to = e.key === "Home" ? 0 : e.key === "End" ? this.cards.length - 1 : step === undefined ? -1 : at + step;
    if (step === undefined && to < 0) return;
    e.preventDefault();
    if (this.list[to]) this.choose(this.list[to], true);
  }
}
