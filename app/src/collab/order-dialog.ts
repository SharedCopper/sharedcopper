// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Order Boards (the ⋯ menu): a board house is chosen, the server makes the files the way it wants them
// (server/src/ordering.ts), and one click sends them there and opens its page, where the person orders. The dialog says what
// is sent and where before anything leaves, and what is worth a look first (DRC errors, parts without a number). JLCPCB
// takes no uploads from here: its files are downloaded, and its page opened.

import { icon, type IconName } from "../icons";
import { ExportVariant } from "./board-variants";
import { el } from "./bulk-edit-dialogs";
import { fieldset, Segmented } from "./controls";
import { DialogShell } from "./dialog-shell";
import type { CollabSession } from "./session";
import type { VariantsPanel } from "../schematic/variants-panel";

type HouseId = "pcbway" | "aisler" | "jlcpcb";

/** GET /api/boards/<id>/order. */
interface Houses {
  houses: { id: HouseId; name: string; upload: boolean; page: string }[];
  send: boolean;
}

/** What the server made (server/src/ordering.ts). */
interface Order {
  id: string;
  house: HouseId;
  seq: number;
  width: number;
  height: number;
  copperLayers: number;
  parts: number;
  unnumbered: string[];
  shared: string[];
  files: { name: string; size: number }[];
}

const KEY = "sharedcopper.order.house";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "R1, R2, R3, and 9 more". */
function some(refs: string[]) {
  const shown = refs.length > 5 ? refs.slice(0, 4) : refs;
  const more = refs.length - shown.length;
  if (more) return `${shown.join(", ")}, and ${more} more`;
  return shown.length > 2 ? `${shown.slice(0, -1).join(", ")}, and ${shown.at(-1)}` : shown.join(" and ");
}

const size = (bytes: number) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))} kB` : `${(bytes / 1e6).toFixed(1)} MB`);

async function answer<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error || `The server returned an error (HTTP ${res.status}).`);
  return body;
}

/** The board house chosen last in this browser. */
function lastHouse(): HouseId | null {
  try {
    return localStorage.getItem(KEY) as HouseId | null;
  } catch {
    return null;
  }
}

export class OrderDialog {
  /** What is ready to go (tests read it). */
  order: Order | null = null;
  private readonly shell: DialogShell;
  private readonly picker: HTMLElement;
  private readonly variant: ExportVariant;
  private readonly found: HTMLElement;
  private houses: Houses | null = null;
  private house: HouseId;
  /** The latest preparation: an earlier one that is still running doesn't count anymore. */
  private turn = 0;
  private readonly made = new Map<string, Promise<Order>>();

  constructor(
    private readonly deps: {
      /** The board document's id (/api/boards/<id>). */
      doc: string;
      session: CollabSession;
      variants(): VariantsPanel | null;
      /** How many errors the last DRC found; null if there was none. */
      errors(): number | null;
      showDrc(): void;
    },
  ) {
    this.house = lastHouse() ?? "pcbway";
    this.shell = new DialogShell("order", "Order Boards", "Send", () => this.go(), "order");
    this.shell.dialog.classList.add("order-dialog");
    this.shell.cancel.textContent = "Close";
    this.variant = new ExportVariant(deps.variants, () => void this.prepare());
    this.picker = el("div", "dlg-stack");
    this.found = el("div", "order-found dlg-stack");
    this.found.setAttribute("aria-live", "polite");
    this.shell.body.append(this.picker, this.found);
    // (Nothing is kept for a dialog that is closed)
    this.shell.dialog.addEventListener("close", () => {
      this.turn++;
      this.made.clear();
    });
  }

  async open() {
    this.variant.reset();
    this.picker.replaceChildren();
    this.say("Loading…");
    this.shell.ok.hidden = true;
    this.shell.open();
    try {
      this.houses ??= await answer<Houses>(await fetch(this.url()));
    } catch (e) {
      this.found.replaceChildren();
      this.shell.error.textContent = (e as Error).message;
      return;
    }
    if (!this.houses.houses.some((h) => h.id === this.house)) this.house = this.houses.houses[0].id;
    const houses = new Segmented<HouseId>(
      "Board house",
      this.houses.houses.map((h) => [h.id, h.name]),
      this.house,
      (v) => {
        this.house = v;
        try {
          localStorage.setItem(KEY, v);
        } catch {
          // (No storage: PCBWay is chosen again the next time)
        }
        void this.prepare();
      },
    );
    this.picker.replaceChildren(fieldset("Board House", houses.el), ...this.variant.field(this.shell.dialog));
    houses.el.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    await this.prepare();
  }

  get shown() {
    return this.shell.dialog.open;
  }

  close() {
    this.shell.dialog.close("cancel");
  }

  private url(...more: string[]) {
    return ["/api/boards", encodeURIComponent(this.deps.doc), "order", ...more.map(encodeURIComponent)].join("/");
  }

  private get at() {
    return this.houses!.houses.find((h) => h.id === this.house)!;
  }

  private say(text: string) {
    this.found.replaceChildren(el("p", "dlg-note order-busy", text));
  }

  /** Has the server make the chosen house's files. Nothing leaves it. */
  private async prepare() {
    const turn = ++this.turn;
    this.order = null;
    this.shell.error.textContent = "";
    this.shell.ok.hidden = true;
    this.say(`Preparing files for ${this.at.name}…`);
    // (With the last edits)
    await this.deps.session.settled();
    const { house } = this;
    const variant = this.variant.name;
    const key = JSON.stringify([house, variant, this.deps.session.serverSeq]);
    let making = this.made.get(key);
    if (!making) {
      making = fetch(this.url(), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ house, variant }) }).then((r) => answer<Order>(r));
      this.made.set(key, making);
    }
    try {
      const order = await making;
      if (turn !== this.turn) return;
      this.order = order;
      this.render(order);
    } catch (e) {
      this.made.delete(key);
      if (turn !== this.turn) return;
      this.found.replaceChildren();
      this.shell.error.textContent = (e as Error).message;
    }
  }

  private render(o: Order) {
    const { name, upload } = this.at;
    const mm = (v: number) => String(Number(v.toFixed(2)));
    const facts = [`${mm(o.width)} × ${mm(o.height)} mm`, count(o.copperLayers, "copper layer"), count(o.parts, "part")];
    const sum = el("p", "order-facts", facts.join(" · "));

    const notes: HTMLElement[] = [];
    const note = (glyph: IconName, ...text: (string | Node)[]) => {
      const p = el("p", `order-note ${glyph}`);
      const words = el("span", "");
      words.append(...text);
      p.append(icon(glyph), words);
      notes.push(p);
    };
    const errors = this.deps.errors();
    if (errors !== 0) {
      const look = Object.assign(el("button", "link-btn", "Open DRC"), { type: "button" });
      look.addEventListener("click", () => {
        this.close();
        this.deps.showDrc();
      });
      note("warning", errors === null ? "DRC hasn't checked this board yet. " : `DRC found ${count(errors, "error")} on this board. `, look);
    }
    if (o.shared.length) note("warning", `Several parts share the ${o.shared.length === 1 ? "reference" : "references"} ${some(o.shared)}. Give each part its own, or ${name} can't tell them apart.`);
    if (o.unnumbered.length) note("tag", `${count(o.unnumbered.length, "part")} ${o.unnumbered.length === 1 ? "has" : "have"} no LCSC number: ${some(o.unnumbered)}. If you order assembly, you'll pick ${o.unnumbered.length === 1 ? "it" : "them"} on ${name}'s page. To have a part matched for you, put its number in a field named LCSC.`);

    const files = el("ul", "order-files");
    for (const f of o.files) {
      const a = Object.assign(el("a", "", f.name), { href: this.url(o.id, "files", f.name), download: f.name });
      const li = el("li", "");
      li.append(a, el("span", "dlg-note", size(f.size)));
      files.append(li);
    }
    if (upload) {
      const all = el("details", "order-all");
      const head = el("summary", "", `${count(o.files.length, "file")} for ${name}`);
      const zip = Object.assign(el("a", "order-zip", "Download All"), { href: this.url(o.id, "files"), download: "" });
      all.append(head, files, zip);
      const where = this.houses!.send
        ? `Send to ${name} uploads these files and opens the order page in a new tab. Nothing is ordered until you check out there.`
        : `Only people who can change this board can send it to ${name}. You can download the files and upload them there yourself.`;
      this.found.replaceChildren(sum, ...notes, all, el("p", "dlg-note", where));
    } else {
      const how = `You upload these files to ${name} yourself, on the page that opens: the Gerber zip first, then the BOM and the positions if you choose assembly. Check each part's position and rotation in the preview there. Nothing is ordered until you check out.`;
      this.found.replaceChildren(sum, ...notes, files, el("p", "dlg-note", o.files.length > 1 ? how : `You upload this file to ${name} yourself, on the page that opens. Nothing is ordered until you check out there.`));
    }
    this.shell.ok.textContent = upload ? `Send to ${name}` : `Download Files and Open ${name}`;
    this.shell.ok.hidden = upload && !this.houses!.send;
    this.shell.ok.disabled = false;
  }

  /** The button: sends the files, or downloads them, and opens the house's page. */
  private async go(): Promise<boolean> {
    const order = this.order;
    if (!order) return false;
    const { name, upload, page } = this.at;
    // (Opened at the click: a browser blocks a tab that opens once the files have arrived)
    const tab = window.open("", "_blank");
    if (!upload) {
      for (const f of order.files) {
        const a = Object.assign(el("a", ""), { href: this.url(order.id, "files", f.name), download: f.name });
        document.body.append(a);
        a.click();
        a.remove();
        // (A browser drops a download that starts right after another)
        await new Promise((r) => setTimeout(r, 300));
      }
      this.opened(tab, page, `Started downloading ${count(order.files.length, "file")}.`);
      return false;
    }
    if (tab) {
      tab.document.title = name;
      tab.document.body.textContent = `Sending your board to ${name}…`;
    }
    const { turn } = this;
    this.shell.ok.disabled = true;
    this.shell.ok.textContent = `Sending to ${name}…`;
    try {
      const { url } = await answer<{ url: string }>(await fetch(this.url(order.id, "send"), { method: "POST" }));
      this.opened(tab, url, `Uploaded to ${name}.`);
    } catch (e) {
      tab?.close();
      if (turn === this.turn) this.shell.error.textContent = (e as Error).message;
    } finally {
      if (turn === this.turn) {
        this.shell.ok.disabled = false;
        this.shell.ok.textContent = `Send to ${name}`;
      }
    }
    return false;
  }

  /** Shows @a url in @a tab, and how to get there if the browser blocked it. */
  private opened(tab: Window | null, url: string, what: string) {
    const { name } = this.at;
    if (tab) {
      tab.opener = null;
      tab.location.href = url;
    }
    const p = el("p", "order-note check");
    const words = el("span", "", `${what} `);
    words.append(Object.assign(el("a", "", tab ? `Open ${name} Again` : `Open ${name}`), { href: url, target: "_blank", rel: "noopener noreferrer" }));
    p.append(icon("check"), words);
    this.found.querySelector(".order-note.check")?.remove();
    this.found.append(p);
  }
}
