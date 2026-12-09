// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The account pages' controls (plans/accounts-phase2.md step 6), plain DOM as the rest of the app: segmented
// controls and switches instead of native selects, radios and checkboxes; deletions confirmed inline (never
// alert/confirm/prompt); times in the viewer's zone with UTC one tap away; no title= tooltips (what a control
// does is in its text or its aria-label).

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

/** An answer's error message (the server's {error} or better-auth's {message}), or its status. */
async function problem(r: Response): Promise<string> {
  const text = await r.text();
  try {
    const b = JSON.parse(text) as { error?: string; message?: string };
    return b.error ?? b.message ?? `${r.status} ${r.statusText}`;
  } catch {
    return text.trim() || `${r.status} ${r.statusText}`;
  }
}

/** JSON from the server's @a path (@a body: sent as JSON); throws the server's reason. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const r = await fetch(path, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: { accept: "application/json", ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (!r.ok) throw Object.assign(new Error(await problem(r)), { status: r.status });
  return (await r.json()) as T;
}

/** better-auth client's { data, error } answer: the data, or throws its message. */
export function unwrap<T>(r: { data: T | null; error: { message?: string; status?: number; statusText?: string } | null }): T {
  if (r.error) throw new Error(r.error.message || `${r.error.status ?? ""} ${r.error.statusText ?? ""}`.trim() || "refused");
  return r.data as T;
}

export interface Option<T extends string> {
  value: T;
  label: string;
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
    h("button", { type: "button", role: "radio", "data-value": o.value, disabled: !!o.disabled, "aria-disabled": o.disabled ? "true" : null, text: o.label }),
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

/** A time: the viewer's own (local, 12- or 24-hour as their locale has it, with the zone); a tap shows UTC. */
export function time(ms: number) {
  const d = new Date(ms);
  const local = d.toLocaleString([], { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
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

/**
 * A destructive action confirmed inline: @a button becomes "<prompt> [confirm] [Cancel]" until answered (a
 * function prompt is asked for on each press, for a prompt that names a choice made beside the button).
 * @a run's error is shown in place (the row stays); its success is the caller's to show.
 */
export function confirmInline(button: HTMLButtonElement, o: { prompt: string | (() => string); confirm: string; run: () => Promise<void> }) {
  button.addEventListener("click", () => {
    const yes = h("button", { type: "button", className: "danger-btn", text: o.confirm });
    const no = h("button", { type: "button", className: "quiet-btn", text: "Cancel" });
    const err = h("span", { className: "row-error", role: "alert" });
    const box = h("span", { className: "confirm", role: "group", "aria-label": o.confirm }, h("span", { className: "confirm-text", text: typeof o.prompt === "function" ? o.prompt() : o.prompt }), h("span", { className: "confirm-buttons" }, yes, no), err);
    button.replaceWith(box);
    // (Focus on the safe answer: Enter right after the first click mustn't confirm)
    no.focus();
    const close = () => {
      box.replaceWith(button);
      button.focus();
    };
    no.addEventListener("click", close);
    box.addEventListener("keydown", (e) => e.key === "Escape" && close());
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
  });
  return button;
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

/** Two letters of a name, for its avatar (no images: the pages load nothing from other origins). */
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

export const roleLabel = { owner: "Owner", editor: "Editor", viewer: "Viewer" } as const;

/** A role in a sentence: "an owner", "an editor", "a viewer". */
export const roleArticle = (r: keyof typeof roleLabel) => (r === "owner" ? "an owner" : r === "editor" ? "an editor" : "a viewer");
