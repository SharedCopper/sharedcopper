// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Between a library's page and the designs open in the same browser that use it (M12 d): the page asks who has placed the
// part it shows, each board and schematic answers, and the page can have one update what it placed from the library, or
// give one item the part shown. The design does it, as one edit of its own: it undoes there, and everyone there sees it.
//
// A design's side is offerPlaced(); the library page's is DesignsInReach (library/designs.ts shows it).

import type { LibraryAt, LibraryList } from "./libraries";
import type { LibraryKind } from "./protocol";

const CHANNEL = "sharedcopper.placed";

/** The part a library page shows. */
export interface PartAt {
  kind: LibraryKind;
  at: LibraryAt;
  name: string;
}

/** What one open design has placed of a part. */
export interface Placed {
  /** The tab that answers, and the document it has open. */
  tab: string;
  doc: string;
  title: string;
  readOnly: boolean;
  count: number;
  /** The reference, if one item (or one part's units) is all of them. */
  only: string | null;
  /** The item the page was opened from, if it is in this design. */
  item: { ref: string; many: number; libId: string; uses: boolean } | null;
}

type Message =
  | { type: "ask"; id: string; part: PartAt; item: string | null }
  | { type: "placed"; id: string; placed: Placed }
  | { type: "apply"; id: string; tab: string; part: PartAt; item: string | null }
  | { type: "applied"; id: string; ok: boolean; text: string };

/** A library page's address @a href, opened from the placed item @a kiid: it offers to update that one. */
export const openedFrom = (href: string, kiid: string) => `${href}${href.includes("?") ? "&" : "?"}for=${encodeURIComponent(kiid)}`;

/** A part of a design that came from a library. */
export interface PlacedPart {
  /** Its items: a symbol's units are one part. */
  kiids: string[];
  /** How many it is: a symbol on a sheet used twice is two. */
  many: number;
  ref: string;
  /** "Library:Name", as the design has it. */
  libId: string;
}

export interface Design {
  kind: LibraryKind;
  /** The project it is in (undefined: a board of its own). */
  project(): string | undefined;
  doc: string;
  title(): string;
  readOnly(): boolean;
  library: Pick<LibraryList<never, never>, "libraries" | "nicknames" | "ensure">;
  placed(): Promise<PlacedPart[]>;
  /** One edit: @a parts as their library has them now. What it did, for the user; an error says why it didn't. */
  update(parts: PlacedPart[]): Promise<string>;
  /** One edit: @a part becomes the library's @a libId. */
  change(part: PlacedPart, libId: string): Promise<string>;
}

/** Symbols' names as KiCad writes them in a library id. */
const plain = (name: string) => name.replaceAll("{slash}", "/");

/** Answer the library pages open in this browser about what @a design has placed. */
export function offerPlaced(design: Design) {
  const tab = crypto.randomUUID();
  const channel = new BroadcastChannel(CHANNEL);
  const say = (m: Message) => channel.postMessage(m);

  /** The library ids @a part has here: none if its library isn't one of this design's. */
  const idsOf = async (part: PartAt) => {
    if ("project" in part.at && part.at.project !== design.project()) return [];
    return (await design.library.nicknames(part.at)).map((n) => `${n}:${plain(part.name)}`);
  };

  const answer = async (id: string, part: PartAt, kiid: string | null) => {
    const ids = await idsOf(part);
    if (!ids.length) return;
    const all = await design.placed();
    const uses = all.filter((p) => ids.includes(plain(p.libId)));
    const item = kiid === null ? undefined : all.find((p) => p.kiids.includes(kiid));
    if (!uses.length && !item) return;
    say({
      type: "placed",
      id,
      placed: {
        tab,
        doc: design.doc,
        title: design.title(),
        readOnly: design.readOnly(),
        count: uses.reduce((n, p) => n + p.many, 0),
        only: uses.length === 1 ? uses[0].ref : null,
        item: item ? { ref: item.ref, many: item.many, libId: item.libId, uses: uses.includes(item) } : null,
      },
    });
  };

  const apply = async (part: PartAt, kiid: string | null) => {
    if (design.readOnly()) throw new Error("you can only view it.");
    const { libraries } = design.library;
    await libraries.ready();
    // (The last edits there may not be in the library's file here yet)
    if ("project" in part.at) await libraries.refreshProject(part.at.project, part.at.path);
    else if ("org" in part.at) await libraries.org?.refresh();
    else if ("user" in part.at) await libraries.user.refresh();
    const ids = await idsOf(part);
    if (!ids.length) throw new Error("this library isn't in its library tables anymore.");
    const all = await design.placed();
    if (kiid === null) {
      const uses = all.filter((p) => ids.includes(plain(p.libId)));
      if (!uses.length) throw new Error(`it doesn't use this ${part.kind} anymore.`);
      await Promise.all([...new Set(uses.map((p) => p.libId.slice(0, p.libId.indexOf(":"))))].map((n) => design.library.ensure(n)));
      return design.update(uses);
    }
    const item = all.find((p) => p.kiids.includes(kiid));
    if (!item) throw new Error(`the ${part.kind} this page was opened from isn't in it anymore.`);
    await design.library.ensure(ids[0].slice(0, ids[0].indexOf(":")));
    return ids.includes(plain(item.libId)) ? design.update([item]) : design.change(item, ids[0]);
  };

  channel.onmessage = ({ data: m }: MessageEvent<Message>) => {
    if (m.type === "ask") {
      if (m.part.kind === design.kind) void answer(m.id, m.part, m.item).catch((e) => console.error("what is placed:", e));
    } else if (m.type === "apply" && m.tab === tab) {
      void apply(m.part, m.item).then(
        (text) => say({ type: "applied", id: m.id, ok: true, text }),
        (e) => say({ type: "applied", id: m.id, ok: false, text: e instanceof Error ? e.message : String(e) }),
      );
    }
  };
}

/** How long a design has to say it did what it was asked. */
const APPLY_MS = 60_000;
/** How long a design has to answer before it counts as gone. */
const ANSWER_MS = 4_000;

/** The library page's side: the open designs that have the part shown. */
export class DesignsInReach {
  private readonly channel = new BroadcastChannel(CHANNEL);
  private asked = { id: "", key: "" };
  private readonly heard = new Map<string, { placed: Placed; id: string }>();
  private readonly waiting = new Map<string, (m: { ok: boolean; text: string }) => void>();
  private readonly item: string | null;

  /** @a item: the placed item the page was opened from. */
  constructor(item: string | null, private readonly onChange: (designs: Placed[]) => void) {
    this.item = item;
    this.channel.onmessage = ({ data: m }: MessageEvent<Message>) => {
      if (m.type === "placed" && m.id === this.asked.id) {
        this.heard.set(m.placed.tab, { placed: m.placed, id: m.id });
        this.changed();
      } else if (m.type === "applied") this.waiting.get(m.id)?.(m);
    };
  }

  private changed() {
    // (A design open in two tabs answers twice)
    const byDoc = new Map([...this.heard.values()].map(({ placed }) => [placed.doc, placed]));
    this.onChange([...byDoc.values()].sort((a, b) => a.title.localeCompare(b.title)));
  }

  /** Who has @a part placed now? (null: no part is shown) */
  ask(part: PartAt | null) {
    const id = crypto.randomUUID();
    const key = JSON.stringify(part);
    if (key !== this.asked.key) this.heard.clear();
    this.asked = { id, key };
    this.changed();
    if (!part) return;
    this.channel.postMessage({ type: "ask", id, part, item: this.item } satisfies Message);
    setTimeout(() => {
      if (this.asked.id !== id) return;
      for (const [tab, h] of this.heard) if (h.id !== id) this.heard.delete(tab);
      this.changed();
    }, ANSWER_MS);
  }

  /** Have the design in @a tab take @a part from the library: for all it has placed of it, or for the item this page was opened from. */
  apply(tab: string, part: PartAt, which: "all" | "item"): Promise<{ ok: boolean; text: string }> {
    const id = crypto.randomUUID();
    return new Promise((done) => {
      const finish = (m: { ok: boolean; text: string }) => {
        clearTimeout(timer);
        this.waiting.delete(id);
        done({ ok: m.ok, text: m.text });
      };
      const timer = setTimeout(() => finish({ ok: false, text: "its tab didn't respond." }), APPLY_MS);
      this.waiting.set(id, finish);
      this.channel.postMessage({ type: "apply", id, tab, part, item: which === "item" ? this.item : null } satisfies Message);
    });
  }
}
