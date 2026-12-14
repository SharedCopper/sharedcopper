// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The exchange-format seam (plans/mcad-sync.md): how a neutral model (model.ts) and its changes are written
// for an MCAD peer, and how the peer's messages are read back. One backend today, IDX (idx.ts: the idx-4.5 and
// idx-3.0 dialects); the exchange (exchange.ts) and the HTTP API never look inside a message.
//
// Identity: every object the peer knows has an identifier in the peer's format (IDX: an EDMDIdentifier) and a
// sequence that goes up each time the object changes. The exchange keeps them (MetaDb mcadIds); a format makes
// identifiers for objects SharedCopper sends first and reads the peer's for objects the peer made.

import type { ObjectChange } from "./diff.ts";
import type { McadChange, McadModel } from "./model.ts";

/** An object's identity as the peer knows it. */
export interface ExternalId {
  /** The format's identifier, serialized (stable: the same object always writes the same string). */
  external: string;
  sequence: number;
}

/** What a writer needs besides the model: who writes, and the identifiers already given out. */
export interface WriteContext {
  /** The board's name and id, for the message's header. */
  board: { id: string; name: string };
  /** The person the message is from. */
  by: string;
  /** ms since the epoch: this message's time (IDX ModifiedDateTime; unique per message). */
  at: number;
  /** ms since the epoch: when the design began, the same in every message (IDX CreationDateTime). */
  created: number;
  /** Identifiers by object key (diff.ts objectsOf). The writer adds the ones it makes and bumps sequences of
   *  the objects it sends as changed; the exchange stores the map after the message is sent. */
  ids: Map<string, ExternalId>;
  /** The board's model now, when the caller has it: a proposal's changes alone carry no board thickness or
   *  stackup (IDX: copper and keepout heights) and no reference designators of unchanged footprints (a hole's
   *  owner). Without it the writer leaves those out. */
  model?: McadModel;
  /** A person's note on a proposal (IDX: the header's Description), when the writer is a person's tool. */
  comment?: string;
}

/** A peer's change proposal, read: each change as the core applies it, with the peer's id for it. */
export interface ReadProposal {
  /** The proposal's own identifier in the peer's format (echoed in the response). */
  id: string;
  changes: ReadChange[];
  /** Changes the format understood but SharedCopper can't apply (a stackup edit, a trace moved), each answered
   *  "rejected" with the reason. */
  refused: { id: string; what: string; why: string }[];
  /** Whatever the format needs from the proposal to answer it (IDX: the header times a response copies and the
   *  proposal's own change list). JSON-serializable: the exchange stores the ReadProposal and hands it back to
   *  writeAnswer. */
  echo?: unknown;
  /** The person's note on the proposal, if the message carries one ("Shifted U3 to clear the boss"). */
  comment?: string;
}

export interface ReadChange {
  change: McadChange;
  /** What the peer calls the object, so a new one's KIID can be recorded against it. */
  external: string;
  /** The peer's sequence for the object after this change (IDX: the NewItem's Sequence), the one our next
   *  message about it names as its predecessor. */
  sequence?: number;
  /** The object key (diff.ts) the change is about: known for an edit of an object SharedCopper sent, filled in
   *  from the result's KIIDs for a new one. */
  object?: string;
  /** A short description for the review list ("Move U3", "New copper area on F.Cu"). */
  what: string;
  /** Changes the peer sent as one transaction (IDX EDMDTransaction): accepted or rejected together. */
  group: string;
}

/** The answer to a proposal, as either side sends it: per change, accepted or not. */
export interface Answer {
  /** The proposal answered (ReadProposal.id, or the id of a proposal SharedCopper wrote). */
  proposal: string;
  /** Per change (the proposer's change ids). */
  accepted: Map<string, boolean>;
  comments?: Map<string, string>;
  /** Per item answered, by its identifier (ExternalId.external): how an answer to one of our proposals names an
   *  object that has the peer's identifier (one the peer made), which the answer can't name by our key. */
  byIdentifier?: Map<string, boolean>;
}

export interface McadFormat {
  /** "idx-4.5". */
  id: string;
  /** MIME type and file extension of its messages. */
  mime: string;
  ext: string;
  /** A whole model: the peer takes it as the board (IDX SendInformation). */
  writeBaseline(model: McadModel, ctx: WriteContext): string;
  /** SharedCopper's changes since the peer's model (IDX SendChanges), one transaction per object; `id` is the
   *  proposal's id, and each change's id is the object key. ctx.ids gets the identifiers the changed objects
   *  would have if accepted (the exchange keeps them only for accepted ones). */
  writeProposal(changes: ObjectChange[], ctx: WriteContext): { id: string; text: string };
  /** A peer's proposal. @a ids maps the peer's identifiers back (external -> object key). */
  readProposal(text: string, ids: Map<string, string>, model: McadModel): ReadProposal;
  /** Our answer to a peer's proposal. */
  writeAnswer(answer: Answer, proposal: ReadProposal, ctx: WriteContext): string;
  /** The peer's answer to one of our proposals. */
  readAnswer(text: string): Answer;
}

const formats = new Map<string, McadFormat>();

export function registerFormat(f: McadFormat) {
  formats.set(f.id, f);
}

export function formatOf(id: string): McadFormat {
  const f = formats.get(id);
  if (!f) throw new Error(`no MCAD format "${id}" (known: ${[...formats.keys()].join(", ") || "none"})`);
  return f;
}
