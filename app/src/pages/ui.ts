// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The account pages' controls (plans/accounts-phase2.md step 6), plain DOM as the rest of the app: segmented
// controls and switches instead of native selects, radios and checkboxes; deletions confirmed inline (never
// alert/confirm/prompt); times in the viewer's zone with UTC one tap away; no title= tooltips (what a control
// does is in its text or its aria-label).

import { icon, type IconName } from "../icons";

type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined | ((e: Event) => void)>;

/** An element @a tag with @a attrs (on<event>: a listener; false/null/undefined: left out) and @a children. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "className") el.className = String(v);
    else if (k === "text") el.textContent = String(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

/** Go to the server's terms to accept them (server/src/terms.ts), and come back here after. */
export function toTerms() {
  location.assign(`/terms?next=${encodeURIComponent(location.pathname + location.search + location.hash)}`);
}

/** An answer's error message (the server's {error} or better-auth's {message}), or its status, with all it says (`body`).
 *  A refusal until the user accepts the server's terms (code terms_required) also goes to them. */
async function problem(r: Response): Promise<Error & { status: number; body?: Record<string, unknown> }> {
  const failed = (message: string, body?: Record<string, unknown>) => Object.assign(new Error(message), { status: r.status, body });
  const text = await r.text();
  try {
    const b = JSON.parse(text) as { error?: string; message?: string; code?: string; [k: string]: unknown };
    if (r.status === 403 && b.code === "terms_required") toTerms();
    return failed(b.error ?? b.message ?? `${r.status} ${r.statusText}`, b);
  } catch {
    return failed(text.trim() || `${r.status} ${r.statusText}`);
  }
}

/** JSON from the server's @a path (@a body: sent as JSON); throws the server's reason. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { accept: "application/json", ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (!r.ok) throw await problem(r);
  // (204 No Content: nothing to parse, e.g. POST /api/legal/accept)
  return (r.status === 204 ? undefined : await r.json()) as T;
}

/** better-auth client's { data, error } answer: the data, or throws its message. */
export function unwrap<T>(r: { data: T | null; error: { message?: string; status?: number; statusText?: string } | null }): T {
  if (r.error) throw new Error(r.error.message || `${r.error.status ?? ""} ${r.error.statusText ?? ""}`.trim() || "refused");
  return r.data as T;
}

export interface Option<T extends string> {
  value: T;
  label: string;
  /** More about it, on a line of its own (a list of them: `.segmented.stacked`). */
  detail?: string;
  /** Why it can't be chosen (shown beside the control when it's focused or picked): disabled when set. */
  disabled?: string;
}

/**
 * A segmented control (role radiogroup): one of a few options, arrow keys move between them (skipping the
 * disabled ones). @a onChange gets each choice the user makes.
 */
export function segmented<T extends string>(label: string, options: Option<T>[], value: T, onChange: (v: T) => void) {
  const group = h("div", { className: "segmented", role: "radiogroup", "aria-label": label });
  let current = value;
  const buttons = options.map((o) =>
    h("button", { type: "button", role: "radio", "data-value": o.value, disabled: !!o.disabled, "aria-disabled": o.disabled ? "true" : null }, h("span", { text: o.label }), ...(o.detail ? [h("span", { className: "option-detail", text: o.detail })] : [])),
  );
  const set = (v: T, focus = false) => {
    current = v;
    buttons.forEach((b, i) => {
      const on = options[i].value === v;
      b.setAttribute("aria-checked", String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focus) b.focus();
    });
    // (A checked option that's disabled, like a public repo the org no longer allows, can't take focus: the
    // first enabled one is the group's tab stop instead)
    if (buttons.every((b) => b.tabIndex < 0 || b.disabled)) {
      const first = buttons.find((b) => !b.disabled);
      if (first) first.tabIndex = 0;
    }
  };
  buttons.forEach((b, i) => {
    b.addEventListener("click", () => {
      if (options[i].disabled || options[i].value === current) return;
      set(options[i].value);
      onChange(options[i].value);
    });
    b.addEventListener("keydown", (e) => {
      const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
      if (!step) return;
      e.preventDefault();
      for (let n = 1; n < options.length; n++) {
        const j = (i + step * n + options.length) % options.length;
        if (!options[j].disabled) {
          set(options[j].value, true);
          onChange(options[j].value);
          return;
        }
      }
    });
  });
  group.append(...buttons);
  set(value);
  /** Option @a v can't be chosen (@a why) or can again (undefined). */
  const disable = (v: T, why: string | undefined) => {
    const i = options.findIndex((o) => o.value === v);
    options[i] = { ...options[i], disabled: why };
    buttons[i].disabled = !!why;
    if (why) buttons[i].setAttribute("aria-disabled", "true");
    else buttons[i].removeAttribute("aria-disabled");
  };
  return { el: group, get value() { return current; }, set: (v: T) => set(v), disable };
}

/** A switch (role switch): on or off. @a disabled: why it can't change (shown under it). */
export function toggle(label: string, on: boolean, onChange: (on: boolean) => void, disabled?: string) {
  const button = h("button", { type: "button", role: "switch", className: "switch", "aria-checked": String(on), disabled: !!disabled }, h("span", { className: "switch-knob", "aria-hidden": "true" }));
  const wrap = h("div", { className: "switch-row" }, button, h("span", { className: "switch-label", text: label }));
  button.setAttribute("aria-label", label);
  button.addEventListener("click", () => {
    on = !on;
    button.setAttribute("aria-checked", String(on));
    onChange(on);
  });
  if (disabled) wrap.append(h("p", { className: "muted small", text: disabled }));
  return { el: wrap, set: (v: boolean) => ((on = v), button.setAttribute("aria-checked", String(v))) };
}

/** UTC, as people read it: 2026-12-08 21:30Z */
const utc = (d: Date) => `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 16)}Z`;

/** @a d in the viewer's zone, as short as is still unambiguous: today the time alone, this year no year. */
export function localTime(d: Date, now = new Date()) {
  const sameDay = d.toDateString() === now.toDateString();
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleString([], {
    ...(sameDay ? {} : { month: "short", day: "numeric" }),
    ...(sameYear ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

/** A time: the viewer's own (local, 12- or 24-hour as their locale has it, with the zone); a tap shows UTC. */
export function time(ms: number) {
  const d = new Date(ms);
  const local = localTime(d);
  const t = h("time", { datetime: d.toISOString(), text: local });
  const b = h("button", { type: "button", className: "time", "aria-label": `${local}; show in UTC` }, t);
  let showingUtc = false;
  b.addEventListener("click", () => {
    showingUtc = !showingUtc;
    t.textContent = showingUtc ? utc(d) : local;
    b.setAttribute("aria-label", showingUtc ? `${utc(d)}; show in your time zone` : `${local}; show in UTC`);
  });
  return b;
}

/** A small down caret for a menu button. */
export function caret() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 10 10");
  svg.setAttribute("class", "caret");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  for (const [k, v] of Object.entries({ d: "M2 3.5 5 6.5 8 3.5", fill: "none", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round", "stroke-linejoin": "round" }))
    path.setAttribute(k, v);
  svg.append(path);
  return svg;
}

let menus = 0;

export type MenuNode = HTMLElement | "separator" | { heading: string };

/**
 * A menu button (WAI-ARIA's menu button pattern): @a button opens @a entries (interactive links/buttons,
 * `"separator"`, or `{ heading }` labels) below it. Enter, Space or ArrowDown opens it on the first item,
 * ArrowUp on the last; arrows, Home and End move; Escape closes it and returns to the button; Tab, choosing
 * an item, or a click elsewhere closes it. @a notes: text lines or header elements shown above the items.
 */
export function menuButton(button: HTMLButtonElement, entries: MenuNode[], notes: (string | HTMLElement)[] = []) {
  const id = `menu-${++menus}`;
  const items: HTMLElement[] = [];
  const children: HTMLElement[] = notes.map((n) => (typeof n === "string" ? h("div", { className: "menu-note", role: "presentation", text: n }) : n));
  for (const e of entries) {
    if (e === "separator") {
      children.push(h("div", { className: "menu-sep", role: "separator" }));
    } else if ("heading" in e) {
      children.push(h("div", { className: "menu-heading", role: "presentation", text: e.heading }));
    } else {
      e.setAttribute("role", "menuitem");
      e.tabIndex = -1;
      items.push(e);
      children.push(e);
    }
  }
  const menu = h("div", { className: "menu", id, role: "menu", hidden: true }, ...children);
  if (!button.id) button.id = `${id}-button`;
  menu.setAttribute("aria-labelledby", button.id);
  button.setAttribute("aria-haspopup", "menu");
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", id);
  const wrap = h("span", { className: "menu-wrap" });
  const open = (focus: number) => {
    if (!items.length) return;
    menu.hidden = false;
    button.setAttribute("aria-expanded", "true");
    items[(focus + items.length) % items.length].focus();
  };
  const close = (refocus: boolean) => {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute("aria-expanded", "false");
    if (refocus) button.focus();
  };
  button.addEventListener("click", () => (menu.hidden ? open(0) : close(false)));
  button.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") (e.preventDefault(), open(0));
    else if (e.key === "ArrowUp") (e.preventDefault(), open(-1));
  });
  menu.addEventListener("keydown", (e) => {
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") (e.preventDefault(), close(true));
    else if (e.key === "ArrowDown") (e.preventDefault(), items[(at + 1) % items.length].focus());
    else if (e.key === "ArrowUp") (e.preventDefault(), items[(at - 1 + items.length) % items.length].focus());
    else if (e.key === "Home") (e.preventDefault(), items[0].focus());
    else if (e.key === "End") (e.preventDefault(), items[items.length - 1].focus());
    else if (e.key === "Tab") close(false);
  });
  menu.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("[role=menuitem]")) close(false);
  });
  document.addEventListener("click", (e) => {
    if (!wrap.contains(e.target as Node)) close(false);
  });
  wrap.append(button, menu);
  return { el: wrap, menu, close };
}

/** Where a page sits, as links: org / repo / … (the last part is the page itself). */
export function crumbs(parts: { text: string; href?: string }[]) {
  const nav = h("nav", { className: "crumbs", "aria-label": "Breadcrumb" });
  parts.forEach((p, i) => {
    if (i) nav.append(h("span", { className: "sep", "aria-hidden": "true", text: "/" }));
    nav.append(p.href ? h("a", { href: p.href, text: p.text }) : h("span", { "aria-current": "page", text: p.text }));
  });
  return nav;
}

/** A row's name (@a title) with its details on a line under it (@a sub: separated by dots; empty ones left out). */
export function rowMain(title: Child | Child[], sub: Child[] = []) {
  const parts = sub.filter((c): c is Node | string => !!c);
  const line = h("span", { className: "row-sub" });
  parts.forEach((p, i) => {
    if (i) line.append(h("span", { className: "sep", "aria-hidden": "true", text: "·" }));
    line.append(p);
  });
  return h("span", { className: "row-main" }, ...(Array.isArray(title) ? title : [title]), parts.length ? line : null);
}

/** A card whose heading has an action at its right (New repository). */
export function cardWithAction(title: string, action: Child, ...children: Child[]) {
  return h("section", { className: "card" }, h("div", { className: "card-head" }, h("h2", { text: title }), action), ...children);
}

/** A secret shown once (a new token, an invite link): selected, with a Copy button. */
export function reveal(heading: string, value: string, label: string) {
  const box = h("input", { type: "text", readonly: true, className: "secret", value, "aria-label": label, spellcheck: "false" });
  const el = h("div", { className: "reveal" }, h("p", { text: heading }), h("div", { className: "inline-form" }, box, copyButton(value)));
  return { el, select: () => box.select() };
}

/**
 * A destructive action confirmed inline: @a button becomes "<prompt> [confirm] [Cancel]" until answered (a
 * function prompt is asked for on each press, for a prompt that names a choice made beside the button).
 * @a run's error is shown in place (the row stays); its success is the caller's to show.
 */
export function confirmInline(button: HTMLButtonElement, o: Confirm & { prompt: string | (() => string) }) {
  button.addEventListener("click", () => askInline(button, button, { ...o, prompt: typeof o.prompt === "function" ? o.prompt() : o.prompt }));
  return button;
}

interface Confirm {
  confirm: string;
  run: () => Promise<void>;
}

/** confirmInline's question, asked now in place of @a el (a menu whose item was chosen); Cancel puts @a el back,
 *  with the focus on @a back. */
export function askInline(el: HTMLElement, back: HTMLElement, o: Confirm & { prompt: string }) {
  const yes = h("button", { type: "button", className: "danger-btn", text: o.confirm });
  const no = h("button", { type: "button", className: "quiet-btn", text: "Cancel" });
  const err = h("span", { className: "row-error", role: "alert" });
  const box = h("span", { className: "confirm", role: "group", "aria-label": o.confirm }, h("span", { className: "confirm-text", text: o.prompt }), h("span", { className: "confirm-buttons" }, yes, no), err);
  el.replaceWith(box);
  // (Focus on the safe answer: Enter right after the first click mustn't confirm)
  no.focus();
  const close = () => {
    box.replaceWith(el);
    back.focus();
  };
  no.addEventListener("click", close);
  box.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    // (Only the question goes, not the dialog it is in)
    e.preventDefault();
    e.stopPropagation();
    if (!no.disabled) close();
  });
  yes.addEventListener("click", async () => {
    yes.disabled = no.disabled = true;
    err.textContent = "";
    try {
      await o.run();
    } catch (e) {
      err.textContent = (e as Error).message;
      yes.disabled = no.disabled = false;
    }
  });
}

/** A button that copies @a text, saying so. */
export function copyButton(text: string, label = "Copy") {
  const b = h("button", { type: "button", className: "quiet-btn", text: label });
  b.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text);
      b.textContent = "Copied";
    } catch {
      b.textContent = "Select it and copy";
    }
    setTimeout(() => (b.textContent = label), 2000);
  });
  return b;
}

/** A live status line (role status): @a set(text, error?) shows a message, "" clears it. */
export function statusLine() {
  const el = h("p", { className: "form-status", role: "status" });
  return {
    el,
    set(text: string, error = false) {
      el.textContent = text;
      el.classList.toggle("error", error);
    },
  };
}

/** A labelled text field (the native input: the one control a text field needs). */
export function field(label: string, attrs: Attrs = {}) {
  const input = h("input", { type: "text", spellcheck: "false", autocomplete: "off", ...attrs });
  return { el: h("label", { className: "field" }, h("span", { text: label }), input), input };
}

/** A section card with a heading. */
export function card(title: string, ...children: Child[]) {
  return h("section", { className: "card" }, h("h2", { text: title }), ...children);
}

export interface SectionCardOptions {
  id?: string;
  title: string;
  subtitle?: string;
  icon?: IconName;
  badge?: Child;
  action?: Child;
  danger?: boolean;
  /** Extra search terms matched by the settings sidebar filter. */
  keywords?: string;
}

/** A structured section card with an optional icon, badge, action, and subtitle. */
export function sectionCard(o: SectionCardOptions, ...children: Child[]) {
  const titleWrap = h(
    "div",
    { className: "section-title-wrap" },
    o.icon ? h("span", { className: "section-icon", "aria-hidden": "true" }, icon(o.icon)) : null,
    h("div", { className: "section-title-text" }, h("div", { className: "section-title-line" }, h("h2", { text: o.title }), o.badge ?? null), o.subtitle ? h("p", { className: "section-subtitle", text: o.subtitle }) : null),
  );
  const head = h("div", { className: "card-head section-head" }, titleWrap, o.action ?? null);
  return h(
    "section",
    {
      className: `card section-card${o.danger ? " danger-zone" : ""}`,
      id: o.id,
      "data-section-card": o.id ?? "",
      "data-keywords": `${o.title} ${o.subtitle ?? ""} ${o.keywords ?? ""}`.toLowerCase(),
    },
    head,
    ...children,
  );
}

/** A deterministic soft hue (0..359) from @a seed, for member/org avatars. */
function seedHue(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) hash = Math.imul(hash ^ seed.charCodeAt(i), 16777619);
  return (hash >>> 0) % 360;
}

/** An initials avatar badge with a consistent subtle color for @a name. */
export function avatarBadge(name: string, opts: { size?: "sm" | "md" | "lg"; shape?: "circle" | "rounded"; seed?: string } = {}) {
  const size = opts.size ?? "md";
  const shape = opts.shape ?? "circle";
  const el = h("span", { className: `avatar-badge avatar-${size} avatar-${shape}`, "aria-hidden": "true", text: initials(name) });
  el.style.setProperty("--avatar-hue", String(seedHue(opts.seed ?? name)));
  return el;
}

/** A compact copyable value pill (handle, share URL, git clone URL) with check feedback. */
export function copyPill(value: string, label: string, display = value) {
  const btnIcon = h("span", { className: "copy-pill-icon", "aria-hidden": "true" }, icon("copy"));
  const btnText = h("span", { className: "copy-pill-action", text: "Copy" });
  const btn = h(
    "button",
    { type: "button", className: "copy-pill-btn", "aria-label": label },
    btnIcon,
    btnText,
  );
  let timer: ReturnType<typeof setTimeout> | null = null;
  btn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(value);
      btnIcon.replaceChildren(icon("check"));
      btnText.textContent = "Copied";
      btn.classList.add("copied");
    } catch {
      btnText.textContent = "Copy failed";
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      btnIcon.replaceChildren(icon("copy"));
      btnText.textContent = "Copy";
      btn.classList.remove("copied");
    }, 1800);
  });
  return h("div", { className: "copy-pill" }, h("code", { className: "copy-pill-val", text: display }), btn);
}

/** A button that copies @a text with a crisp icon + check transition. */
export function copyAction(text: string, label: string, ariaLabel = label) {
  const ic = h("span", { className: "btn-ic-wrap", "aria-hidden": "true" }, icon("link"));
  const txt = h("span", { text: label });
  const b = h("button", { type: "button", className: "quiet-btn small", "aria-label": ariaLabel }, ic, txt);
  let timer: ReturnType<typeof setTimeout> | null = null;
  b.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text);
      ic.replaceChildren(icon("check"));
      txt.textContent = "Copied";
      b.classList.add("copied");
    } catch {
      txt.textContent = "Failed";
    }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      ic.replaceChildren(icon("link"));
      txt.textContent = label;
      b.classList.remove("copied");
    }, 1800);
  });
  return b;
}

export interface SettingsNavItem {
  /** Target section element id (in-page jump), OR an external `href` to another page. */
  id?: string;
  href?: string;
  label: string;
  icon: IconName;
  badge?: Child;
  danger?: boolean;
}

export interface SettingsNavGroup {
  heading: string;
  items: SettingsNavItem[];
}

/**
 * Two-column settings layout: sticky left sidebar with grouped section links, quick search filter, and
 * IntersectionObserver scroll-spy, paired with a main content stack. Collapses to a compact top strip on narrow screens.
 */
export function settingsShell(groups: SettingsNavGroup[], options: { filterPlaceholder?: string } = {}) {
  const content = h("div", { className: "settings-content" });
  const nav = h("nav", { className: "settings-nav", "aria-label": "Settings sections" });
  const links = new Map<string, HTMLAnchorElement>();

  const filterInput = h("input", {
    type: "search",
    className: "settings-filter",
    placeholder: options.filterPlaceholder ?? "Filter settings…",
    "aria-label": "Filter settings",
    spellcheck: "false",
    autocomplete: "off",
  });
  const filterWrap = h("div", { className: "settings-filter-wrap" }, icon("search", "ic filter-ic"), filterInput);
  const emptyFilter = h("p", { className: "muted settings-filter-empty", hidden: true, text: "No matching settings." });
  nav.append(filterWrap);

  for (const g of groups) {
    if (!g.items.length) continue;
    const ul = h("ul", { className: "settings-nav-list" });
    for (const item of g.items) {
      const href = item.href ?? `#${item.id}`;
      const a = h(
        "a",
        {
          href,
          className: `settings-nav-link${item.danger ? " danger" : ""}`,
          "data-nav-target": item.id ?? "",
        },
        icon(item.icon),
        h("span", { className: "settings-nav-label", text: item.label }),
        item.badge ? h("span", { className: "settings-nav-badge" }, item.badge) : null,
      );
      if (item.id) {
        links.set(item.id, a);
        a.addEventListener("click", (e) => {
          const target = document.getElementById(item.id!);
          if (!target) return;
          e.preventDefault();
          if (filterInput.value) {
            filterInput.value = "";
            applyFilter("");
          }
          setActive(item.id!);
          history.replaceState(null, "", `#${item.id}`);
          target.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      }
      ul.append(h("li", {}, a));
    }
    nav.append(h("div", { className: "settings-nav-group" }, h("div", { className: "settings-nav-heading", text: g.heading }), ul));
  }

  let activeId = "";
  const setActive = (id: string) => {
    if (id === activeId) return;
    activeId = id;
    for (const [k, a] of links) {
      if (k === id) a.setAttribute("aria-current", "location");
      else a.removeAttribute("aria-current");
    }
  };

  const applyFilter = (raw: string) => {
    const q = raw.trim().toLowerCase();
    let shown = 0;
    for (const cardEl of content.querySelectorAll<HTMLElement>(":scope > [data-section-card], :scope > section.card")) {
      const hay = `${cardEl.dataset.keywords ?? ""} ${cardEl.textContent ?? ""}`.toLowerCase();
      const match = !q || hay.includes(q);
      cardEl.hidden = !match;
      if (match) shown++;
      const navLink = cardEl.id ? links.get(cardEl.id) : undefined;
      if (navLink) navLink.parentElement!.hidden = !match;
    }
    emptyFilter.hidden = !q || shown > 0;
  };
  filterInput.addEventListener("input", () => applyFilter(filterInput.value));

  const shell = h("div", { className: "settings-shell" }, h("aside", { className: "settings-sidebar" }, nav), content);
  content.append(emptyFilter);

  /** Wire scroll-spy once all cards have been appended to `content`. */
  const observe = () => {
    const firstId = [...links.keys()][0];
    const hash = location.hash.slice(1);
    setActive(hash && links.has(hash) ? hash : firstId ?? "");
    if (typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length && visible[0].target.id) setActive(visible[0].target.id);
      },
      { rootMargin: "-72px 0px -65% 0px", threshold: 0 },
    );
    for (const id of links.keys()) {
      const el = document.getElementById(id);
      if (el) io.observe(el);
    }
  };

  return { el: shell, content, observe, setActive };
}

export interface SectionTabItem {
  id: string;
  label: string;
  icon: IconName;
  count?: number | string;
  accent?: boolean;
}

/** A sticky horizontal section jump bar for org/folder pages. */
export function sectionTabs(items: SectionTabItem[]) {
  const nav = h("nav", { className: "section-tabs", "aria-label": "Page sections" });
  const links = new Map<string, HTMLAnchorElement>();
  const setActive = (id: string) => {
    for (const [k, a] of links) {
      if (k === id) a.setAttribute("aria-current", "location");
      else a.removeAttribute("aria-current");
    }
  };
  for (const item of items) {
    const a = h(
      "a",
      { href: `#${item.id}`, className: "section-tab" },
      icon(item.icon),
      h("span", { text: item.label }),
      item.count !== undefined ? h("span", { className: `tab-count${item.accent ? " accent" : ""}`, text: String(item.count) }) : null,
    );
    links.set(item.id, a);
    a.addEventListener("click", (e) => {
      const target = document.getElementById(item.id);
      if (!target) return;
      e.preventDefault();
      setActive(item.id);
      history.replaceState(null, "", `#${item.id}`);
      target.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    nav.append(a);
  }
  const observe = () => {
    const hash = location.hash.slice(1);
    setActive(hash && links.has(hash) ? hash : items[0]?.id ?? "");
    if (typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length && visible[0].target.id) setActive(visible[0].target.id);
      },
      { rootMargin: "-120px 0px -60% 0px", threshold: 0 },
    );
    for (const item of items) {
      const el = document.getElementById(item.id);
      if (el) io.observe(el);
    }
  };
  return { el: nav, observe, setActive };
}

/** Two letters of a name, for its avatar (no images: the pages load nothing from other origins). */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

/** The slug closest to @a text (as server/src/slugs.ts toSlug, which the server checks it with): a new org's or
 *  folder's slug from its name. */
export const toSlug = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 39)
    .replace(/-+$/, "");

export const roleLabel = { owner: "Owner", editor: "Editor", viewer: "Viewer" } as const;

/** A role in a sentence: "an owner", "an editor", "a viewer". */
export const roleArticle = (r: keyof typeof roleLabel) => (r === "owner" ? "an owner" : r === "editor" ? "an editor" : "a viewer");
