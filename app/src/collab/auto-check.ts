// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the DRC and ERC panels have in common for the checks that the server makes by itself while people work
// (server/src/checks.ts): their results come every few seconds, so they must not get in anybody's way.

/** Where a panel's result comes from. */
export interface CheckSource {
  /** The document seq it was found at. */
  seq: number;
  where: "page" | "server";
  /** Nobody asked for it. */
  auto?: true;
}

/** Whether a server's result @a r replaces what a panel shows (@a now, null: nothing). One that somebody asked for always
 *  does. An automatic one comes where results are looked at: @a watching, the panel is open or its markers are drawn; and
 *  it never replaces what this page found itself at the same point or later. */
export function replaces(r: { seq: number; auto?: true }, now: CheckSource | null, watching: boolean) {
  if (!r.auto) return true;
  return watching && !(now?.where === "page" && now.seq >= r.seq);
}

/** The class of a count of violations on a button. One that's outdated is amber, but only dimmed where the next check comes by
 *  itself: it would flash at every edit. */
export function badgeClass(count: number, stale: boolean, auto: boolean, ...more: string[]) {
  return ["drc-badge", ...more, ...(count ? [] : ["ok"]), ...(stale ? [auto ? "stale auto" : "stale"] : [])].join(" ");
}

/** "3 errors, …" with where it comes from and whether it's up to date. */
export function checkStatus(counts: string, source: CheckSource, at: { seq: number; checking: boolean; what: string }) {
  const where = source.auto ? `checked automatically, version ${source.seq}` : `run ${source.where === "server" ? "on the server" : "in the browser"}, version ${source.seq}`;
  const stale = source.seq < at.seq;
  return { text: `${counts} (${where})${at.checking ? " · checking…" : stale ? ` · outdated (${at.what} changed)` : ""}`, stale };
}

/** Put @a rows in @a list, and keep where it is scrolled to and what has the focus in it: rows are the elements with a
 *  data-key. */
export function refill(list: HTMLElement, ...rows: Node[]) {
  const top = list.scrollTop;
  const had = document.activeElement;
  const row = had && list.contains(had) ? had.closest<HTMLElement>("[data-key]") : null;
  const nth = row ? [...row.querySelectorAll("button")].indexOf(had as HTMLButtonElement) : -1;
  list.replaceChildren(...rows);
  list.scrollTop = top;
  if (nth < 0) return;
  const same = [...list.querySelectorAll<HTMLElement>("[data-key]")].find((r) => r.dataset.key === row!.dataset.key);
  same?.querySelectorAll("button")[nth]?.focus({ preventScroll: true });
}

/** Where an exclusion's comment is typed: made once, and put in the list again each time that's rendered, so what was typed
 *  (and the caret) stays. Call it before the list changes. */
export class CommentEditor {
  readonly keys: string[];
  /** The violation it is under. */
  readonly row: string;
  private readonly el = document.createElement("div");
  private readonly input = document.createElement("input");

  constructor(o: { keys: string[]; row: string; text?: string; label: string; save(text: string): void; cancel(): void }) {
    this.keys = o.keys;
    this.row = o.row;
    const { input } = this;
    this.el.className = "erc-row-actions";
    input.type = "text";
    input.className = "erc-comment-input";
    input.setAttribute("aria-label", "Exclusion comment");
    input.placeholder = "Comment (optional)";
    input.value = o.text ?? "";
    const button = (text: string, click: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      b.addEventListener("click", click);
      return b;
    };
    const save = () => o.save(input.value.trim());
    const ok = button(o.label, save);
    ok.className = "primary-btn";
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") save();
      if (e.key === "Escape") o.cancel();
    });
    this.el.append(input, button("Cancel", o.cancel), ok);
  }

  /** Its element, for its row in the list that is being made. */
  place() {
    const had = this.el.isConnected ? document.activeElement : this.input;
    if (this.el.contains(had)) queueMicrotask(() => (had as HTMLElement).focus({ preventScroll: true }));
    return this.el;
  }
}

/** Going through a check's violations in the order they are listed (KiCad's Next Marker and Previous Marker). */
export class RowWalk {
  /** The key of the one shown last. */
  private at = "";

  constructor(
    private readonly list: HTMLElement,
    private readonly say: (text: string) => void,
  ) {}

  private rows() {
    return [...this.list.querySelectorAll<HTMLElement>(".erc-row[data-key]")];
  }

  /** Mark the row of the one shown last, now that the list is drawn again; or of @a key. */
  mark(key = this.at) {
    this.at = key;
    for (const row of this.rows()) {
      if (row.dataset.key === key) row.setAttribute("aria-current", "true");
      else row.removeAttribute("aria-current");
    }
  }

  /** Show the next one (1) or the one before (-1), around the ends. @a none: what to say when there is none. */
  step(by: 1 | -1, none: string) {
    const rows = this.rows();
    if (!rows.length) return this.say(none);
    const now = rows.findIndex((r) => r.dataset.key === this.at);
    const next = now < 0 ? (by > 0 ? 0 : rows.length - 1) : (now + by + rows.length) % rows.length;
    const row = rows[next];
    row.querySelector<HTMLElement>(".erc-go")!.click();
    row.scrollIntoView({ block: "nearest" });
    this.say(`${next + 1} of ${rows.length}: ${row.querySelector(".erc-title")!.textContent}`);
  }
}
