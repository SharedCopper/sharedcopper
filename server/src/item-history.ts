// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The history of one item, or a few (B1): the versions that touched them, each with what it did to them ("Moved; Value:
// 10k → 22k"). The journal keeps an item's state after each change, not what changed, so that is worked out from
// the state before it: the item's previous one in the journal, or the document as it was uploaded.
//
// Which versions touched an item comes from an index in memory (KIID -> seqs), read from the journal the first time
// somebody asks and kept up from there.

import type { ApplyOp, HistoryPage, OpSource } from "../../app/src/collab/protocol.ts";
import { followsFrom } from "./derived.ts";
import { itemText, sourceText, summarize, typeOfState, versionOf, type ItemChange } from "./history.ts";
import type { JournalEntry, JournalStore, VersionName } from "./journal.ts";

/** Groups indexed at a time: a long journal is read without holding the server up. */
const INDEX_GROUPS = 100;
/** Versions looked at for one page: most of a zone's only refill it, and those aren't listed. */
const LOOKED_AT = 400;
/** Merged changes walked back over for the state before one. */
const LAYERS = 20;

/** An item's state before a change: the newest first, each with the properties it set (null: all of them). */
type Layers = { state: string; props: Set<string> | null }[];

export interface ItemHistoryDeps {
  doc: string;
  journal: Pick<JournalStore, "last" | "get" | "range">;
  names(): VersionName[];
  /** What changed from one state of an item to another, in KiCad's words. */
  changes(before: string, after: string): ItemChange[];
  /** An item as the document was uploaded with it (null: it wasn't there). */
  uploaded(kiid: string): string | null;
  /** The item now, as a list names it. */
  label(kiid: string): string | undefined;
  /** Is the item in the document now? */
  exists(kiid: string): boolean;
}

type EntryOf = (seq: number) => JournalEntry;
type NameOf = (seq: number) => string | undefined;

export class ItemHistory {
  private readonly deps: ItemHistoryDeps;
  /** The versions that touched each item, oldest first. */
  private readonly touched = new Map<string, number[]>();
  /** The newest version made from each other document, and the version of that one it was made from. */
  private readonly from = new Map<string, { seq: number; theirs: number }>();
  private indexed = 0;
  private readonly uploads = new Map<string, string | null>();

  constructor(deps: ItemHistoryDeps) {
    this.deps = deps;
  }

  /** Bring the index up to the newest version. (Two calls at once share the work: each goes on from where it is.) */
  private async index() {
    const { journal } = this.deps;
    while (this.indexed < journal.last) {
      const to = Math.min(journal.last, this.indexed + INDEX_GROUPS);
      for (const e of journal.range(this.indexed, to)) {
        for (const { kiid } of e.ops) {
          const seqs = this.touched.get(kiid);
          if (!seqs) this.touched.set(kiid, [e.seq]);
          else if (seqs[seqs.length - 1] !== e.seq) seqs.push(e.seq);
        }
        if (e.source && e.source.doc !== this.deps.doc) this.from.set(e.source.doc, { seq: e.seq, theirs: e.source.seq });
      }
      this.indexed = to;
      if (to < journal.last) await new Promise((r) => setImmediate(r));
    }
  }

  /** The newest version made from document @a doc (a merge), with the version of that one it took. */
  async lastFrom(doc: string) {
    await this.index();
    return this.from.get(doc) ?? null;
  }

  /**
   * A page of the versions before @a before that touched @a kiids, newest first, as DocSession.history() has all of
   * them. `uploaded`: some of them came with the document.
   */
  async page(kiids: string[], before: number | undefined, limit: number): Promise<Pick<HistoryPage, "versions" | "next"> & { uploaded: boolean }> {
    await this.index();
    const items = [...new Set(kiids)];
    const seqs = [...new Set(items.flatMap((k) => this.touched.get(k) ?? []))].filter((s) => before === undefined || s < before).sort((a, b) => b - a);
    const byName = new Map(this.deps.names().map((n) => [n.seq, n]));
    const read = new Map<number, JournalEntry>();
    const entry: EntryOf = (seq) => {
      let e = read.get(seq);
      if (!e) read.set(seq, (e = this.deps.journal.get(seq)!));
      return e;
    };
    const versions: HistoryPage["versions"] = [];
    let next: number | null = null;
    for (const [i, seq] of seqs.entries()) {
      if (versions.length === limit || i === LOOKED_AT) {
        next = seqs[i - 1];
        break;
      }
      const e = entry(seq);
      const did = this.whatDid(e, items, entry, (s) => byName.get(s)?.name);
      if (did) versions.push({ ...versionOf(this.deps.doc, e, byName), ...did });
    }
    return { versions, next, uploaded: next === null && items.some((k) => this.wasUploaded(k, entry)) };
  }

  private wasUploaded(kiid: string, entry: EntryOf) {
    const first = this.touched.get(kiid)?.[0];
    return first === undefined ? this.deps.exists(kiid) : opOf(entry(first), kiid)?.kind !== "add";
  }

  /** What version @a e did to @a items; null: nothing but refilling a zone. */
  private whatDid(e: JournalEntry, items: string[], entry: EntryOf, nameOf: NameOf): { ops: number; summary: string } | null {
    const done = items.flatMap((kiid) => {
      const op = opOf(e, kiid);
      if (!op) return [];
      const was = this.before(kiid, e.seq, entry);
      const before = was[0]?.state;
      const state = op.kind === "remove" ? undefined : op.state;
      if (op.kind !== "add" && followsFrom(before, state) === "fill") return [];
      return [{ kind: op.kind, kiid, type: typeOfState(state ?? before), before, state, changes: this.changes(was, op) }];
    });
    if (!done.length) return null;
    const [one] = done;
    let text: string;
    if (done.length === 1) {
      const label = items.length > 1 ? this.deps.label(one.kiid) : undefined;
      text = `${label ? `${label} · ` : ""}${itemText(one.kind, one.type, one.changes)}`;
    } else text = summarize(done.map((d) => ({ ...d, props: d.changes.map((c) => c.name) })));
    return { ops: done.length, summary: withSource(this.deps.doc, e.source, text, nameOf) };
  }

  /** The item's state before version @a seq ([]: it wasn't there). */
  private before(kiid: string, seq: number, entry: EntryOf): Layers {
    const seqs = this.touched.get(kiid) ?? [];
    const layers: Layers = [];
    for (let i = seqs.indexOf(seq) - 1; i >= 0; i--) {
      const op = opOf(entry(seqs[i]), kiid)!;
      if (op.kind === "remove") return layers;
      if (op.kind !== "props" || layers.length === LAYERS) return [...layers, { state: op.state, props: null }];
      layers.push({ state: op.state, props: new Set(op.props) });
    }
    if (!this.uploads.has(kiid)) this.uploads.set(kiid, this.deps.uploaded(kiid));
    const state = this.uploads.get(kiid)!;
    return state === null ? layers : [...layers, { state, props: null }];
  }

  /** What @a op changed in the item that was as @a was: each property from what set it last. */
  private changes(was: Layers, op: ApplyOp): ItemChange[] {
    if (op.kind !== "modify" && op.kind !== "props") return [];
    const setBy = (name: string) => was.findIndex((l) => !l.props || l.props.has(name));
    return was.flatMap((layer, i) =>
      this.deps.changes(layer.state, op.state).filter((c) => setBy(c.name) === i && (op.kind === "modify" || op.props.includes(c.name))),
    );
  }
}

/** What a group did to an item (its last op on it). */
const opOf = (e: JournalEntry, kiid: string) => e.ops.findLast((o) => o.kiid === kiid);

/** @a text, after what made the change if that wasn't somebody's own edit. */
function withSource(doc: string, source: OpSource | undefined, text: string, nameOf: NameOf) {
  const from = sourceText(doc, source, nameOf) ?? source?.what;
  return from ? `${from}. ${text}` : text;
}
