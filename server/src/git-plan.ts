// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The git remote's commits (B3b; git.ts serves them, git-source.ts reads a project's history): which
// commits a stretch of a project's history makes, and what each one says. Pure functions of the
// history: the same versions, names and imports give the same plans, and with the same trees the same
// commit SHAs (every time in a commit is a version's, never the clock's).
//
// A commit is a state of the project: the schematic's seq, the board's seq and how many imports
// (B3a) were applied (an import of libraries alone changes no document). Boundaries:
//  - an import is a commit of its own (its author, "Update files (<source>)"; a git push is one too),
//    except a library's write-out while someone edits it (library-docs.ts), which is one more edit
//  - a named version ends a commit, which takes its name as the subject
//  - a gap of GAP_MS without edits starts a new commit
//  - the live tip at fetch time ends the last one (git.ts asks for the stretch up to it)
// The schematic's and the board's versions are merged by time; an import sits where it happened
// (after the seqs it was computed from, before any later group).

import { LIBRARY_EDITS } from "./library-docs.ts";

/** A commit's state: each document's seq, and the number of imports applied. */
export interface GitState {
  schematic: number;
  board: number | null;
  imports: number;
}

export const sameState = (a: GitState, b: GitState) => a.schematic === b.schematic && a.board === b.board && a.imports === b.imports;

/** A version of one document, as its history lists it. */
export interface GitVersion {
  doc: "schematic" | "board";
  seq: number;
  at: number;
  author: string | null;
  summary: string;
  name?: string;
}

/** An import (a line of the project's imports.jsonl). */
export interface GitImport {
  n: number;
  at: number;
  author: string;
  source: string | null;
  versions: { schematic?: number; board?: number };
  seqsBefore: { schematic: number; board: number | null };
  files: { path: string; action: string }[];
}

export type GitStep =
  | { kind: "version"; at: number; state: GitState; version: GitVersion }
  | { kind: "import"; at: number; state: GitState; import: GitImport; versions: GitVersion[] };

export type CommitKind = "upload" | "named" | "import" | "edits";

/** A commit to make: its state, author and message. The committer is always SharedCopper. */
export interface CommitPlan {
  state: GitState;
  kind: CommitKind;
  author: string;
  /** ms since the epoch: the last version's time (author and committer date). */
  at: number;
  message: string;
}

/** A new commit after this long without an edit. */
export const GAP_MS = 30 * 60_000;

/** The committer of every commit SharedCopper makes. */
export const COMMITTER = "SharedCopper";

/** The most version lines a commit message lists. */
const MAX_LINES = 200;

const docName = { schematic: "Schematic", board: "PCB" } as const;

/** A name as git takes it in "Name <email>": one line, no angle brackets. */
export function gitName(name: string | null | undefined) {
  const clean = (name ?? "").replace(/[<>\r\n\0]/g, "").replace(/\s+/g, " ").trim();
  return clean || "Unknown";
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/** Did an import with these files give the project its board? (It starts at 0 there: no version of it is the import's.) */
export const addsBoard = (files: { path: string; action: string }[]) => files.some((f) => f.action === "added" && /\.kicad_pcb$/i.test(f.path));

/**
 * The steps from @a from on: each version of the schematic (@a sch) and the board (@a board), oldest
 * first, merged by time, with each import (@a imports, oldest first, those after @a from) as one step
 * in the place it happened, taking the versions it made with it.
 */
export function timeline(from: GitState, sch: GitVersion[], board: GitVersion[], imports: GitImport[]): GitStep[] {
  const steps: GitStep[] = [];
  const state = { ...from };
  let s = 0;
  let b = 0;
  let k = 0;
  while (s < sch.length || b < board.length || k < imports.length) {
    const imp = imports[k];
    if (imp && state.schematic >= imp.seqsBefore.schematic && (imp.seqsBefore.board === null || state.board === null || state.board >= imp.seqsBefore.board)) {
      const versions: GitVersion[] = [];
      for (const [doc, list, at] of [["schematic", sch, s], ["board", board, b]] as const) {
        const seq = imp.versions[doc];
        if (seq === undefined) continue;
        if (list[at]?.seq !== seq) throw new Error(`import ${imp.n}: the ${doc}'s version ${seq} is not next in its history (${list[at]?.seq ?? "none"} is)`);
        versions.push(list[at]);
        if (doc === "schematic") s++;
        else b++;
      }
      state.schematic = imp.versions.schematic ?? state.schematic;
      state.board = imp.versions.board ?? state.board ?? (addsBoard(imp.files) ? 0 : null);
      state.imports = imp.n;
      steps.push({ kind: "import", at: imp.at, state: { ...state }, import: imp, versions });
      k++;
      continue;
    }
    // A group after a pending import's seqs waits for it
    const cs = sch[s] && !(imp && sch[s].seq > imp.seqsBefore.schematic) ? sch[s] : null;
    // (and the board's wait for the import that added it)
    const cb = state.board !== null && board[b] && !(imp && imp.seqsBefore.board !== null && board[b].seq > imp.seqsBefore.board) ? board[b] : null;
    if (!cs && !cb) throw new Error(`the history does not reach import ${imp?.n}'s versions (schematic ${imp?.seqsBefore.schematic}, PCB ${imp?.seqsBefore.board})`);
    const v = !cb || (cs && cs.at <= cb.at) ? cs! : cb;
    if (v.doc === "schematic") {
      s++;
      state.schematic = v.seq;
    } else {
      b++;
      state.board = v.seq;
    }
    steps.push({ kind: "version", at: v.at, state: { ...state }, version: v });
  }
  return steps;
}

function trailers(state: GitState, coAuthors: string[]) {
  return [
    `SharedCopper-Schematic: ${state.schematic}`,
    ...(state.board !== null ? [`SharedCopper-PCB: ${state.board}`] : []),
    `SharedCopper-Imports: ${state.imports}`,
    ...coAuthors.map((a) => `Co-authored-by: ${a} <>`),
  ];
}

function versionLines(versions: GitVersion[]) {
  const lines = versions.slice(0, MAX_LINES).map((v) => `${docName[v.doc]} version ${v.seq} by ${gitName(v.author)}: ${oneLine(v.summary)}${v.name ? ` [${oneLine(v.name)}]` : ""}`);
  if (versions.length > MAX_LINES) lines.push(`...and ${versions.length - MAX_LINES} more versions`);
  return lines;
}

/** In every message SharedCopper writes. A mirror runs a push's workflows (GitHub Actions, GitLab CI,
 *  Forgejo Actions) from the pushed commit, and now that a repository's other files pass through (B3d),
 *  that commit can hold the mirror's workflows. These CIs skip a push whose head commit says `[skip ci]`,
 *  so whatever SharedCopper pushes (a mirror sync, a dated branch, a tag) starts no CI, as in B3c. A
 *  commit of the user's own on top runs CI as usual. */
export const SKIP_CI = "[skip ci]";

const message = (subject: string, body: string[], tail: string[]) => [oneLine(subject), "", ...(body.length ? [...body, ""] : []), SKIP_CI, "", ...tail, ""].join("\n");

/** Who a commit of these versions is by: the most frequent author (the latest on a tie), and the others. */
function authorsOf(versions: { author: string | null }[]) {
  const count = new Map<string, { n: number; last: number; first: number }>();
  versions.forEach((v, i) => {
    const a = gitName(v.author);
    const c = count.get(a) ?? { n: 0, last: i, first: i };
    c.n++;
    c.last = i;
    count.set(a, c);
  });
  const ranked = [...count].sort((x, y) => y[1].n - x[1].n || y[1].last - x[1].last);
  const author = ranked[0]?.[0] ?? "Unknown";
  const coAuthors = [...count].filter(([a]) => a !== author).sort((x, y) => x[1].first - y[1].first).map(([a]) => a);
  return { author, coAuthors };
}

/** A library's write-out: an edit, not someone's import. */
const isLibraryEdit = (step: GitStep) => step.kind === "import" && step.import.source === LIBRARY_EDITS && !step.versions.length;

const listText = (items: string[]) => (items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`);

function editsCommit(steps: GitStep[], name: string | undefined): CommitPlan {
  const versions = steps.flatMap((s) => (s.kind === "version" ? [s.version] : []));
  const libraries = steps.flatMap((s) => (s.kind === "import" ? [s.import] : []));
  const last = steps[steps.length - 1];
  const { author, coAuthors } = authorsOf(steps.map((s) => ({ author: s.kind === "version" ? s.version.author : s.import.author })));
  // Each library file once, with everyone who edited it
  const files = new Map<string, Set<string>>();
  for (const l of libraries) for (const f of l.files) files.set(f.path, (files.get(f.path) ?? new Set()).add(gitName(l.author)));
  let subject: string;
  if (name) subject = name;
  else if (versions.length === 1 && !files.size) subject = `${docName[versions[0].doc]}: ${versions[0].summary}`;
  else {
    const n = { schematic: 0, board: 0 };
    for (const v of versions) n[v.doc]++;
    const parts = (["schematic", "board"] as const).filter((d) => n[d]).map((d) => `the ${d === "board" ? "PCB" : d}`);
    if (files.size) parts.push(files.size === 1 ? `the library file ${[...files.keys()][0]}` : `${files.size} library files`);
    subject = `Edited ${listText(parts)}${versions.length ? ` (${versions.length} version${versions.length === 1 ? "" : "s"})` : ""}`;
  }
  const body = [...versionLines(versions), ...[...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(([path, by]) => `Library file ${path} by ${listText([...by])}`)];
  return { state: last.state, kind: name ? "named" : "edits", author, at: last.at, message: message(subject, body, trailers(last.state, coAuthors)) };
}

function importCommit(step: Extract<GitStep, { kind: "import" }>): CommitPlan {
  const imp = step.import;
  const files = imp.files.map((f) => `${f.action[0].toUpperCase()}${f.action.slice(1)} ${f.path}`);
  const body = [...versionLines(step.versions), ...files];
  return {
    state: step.state,
    kind: "import",
    author: gitName(imp.author),
    at: imp.at,
    message: message(imp.source ? `Update files (${imp.source})` : "Update files", body, trailers(step.state, [])),
  };
}

/** The commits @a steps make (timeline()), oldest first; the last one is the state they end at. */
export function planCommits(steps: GitStep[], gapMs = GAP_MS): CommitPlan[] {
  const out: CommitPlan[] = [];
  let bucket: GitStep[] = [];
  const flush = (name?: string) => {
    if (bucket.length) out.push(editsCommit(bucket, name));
    bucket = [];
  };
  for (const step of steps) {
    if (step.kind === "import" && !isLibraryEdit(step)) {
      flush();
      out.push(importCommit(step));
      continue;
    }
    if (bucket.length && step.at - bucket[bucket.length - 1].at > gapMs) flush();
    bucket.push(step);
    if (step.kind === "version" && step.version.name) flush(step.version.name);
  }
  flush();
  return out;
}

/** The first commit: the project as uploaded (both documents' seq 0, no imports). */
export function uploadCommit(opts: { state: GitState; at: number; by: string | null | undefined; title: string; name?: string }): CommitPlan {
  return {
    state: opts.state,
    kind: "upload",
    author: gitName(opts.by),
    at: opts.at,
    message: message(opts.name ?? `Uploaded ${opts.title}`, [], trailers(opts.state, [])),
  };
}

/** B3d: the commit that brings README.md's section up to date after a commit SharedCopper didn't make
 *  itself (a push's or a mirror's), and the merge of a mirror's commits that change only files outside
 *  the KiCad project. Both by SharedCopper; the state is the one they build on. */
export function readmeCommit(state: GitState, at: number): CommitPlan {
  return { state, kind: "edits", author: COMMITTER, at, message: message("Update README", ["SharedCopper brought its section of README.md up to date."], trailers(state, [])) };
}

/** The renders branch's commit (git-readme.ts RENDERS_BRANCH): no parent, by SharedCopper, at the time of the
 *  master commit whose state it shows. */
export function rendersCommit(state: GitState, at: number): CommitPlan {
  const of = `schematic version ${state.schematic}${state.board !== null ? ` and PCB version ${state.board}` : ""}`;
  return {
    state,
    kind: "edits",
    author: COMMITTER,
    at,
    message: message(`Renders of ${of}`, ["SharedCopper used KiCad to render the PCB and the schematic and to export the PCB's STEP and STL models. This branch's only commit is replaced whenever the schematic or PCB changes."], trailers(state, [])),
  };
}

/** Files outside the KiCad project added, replaced, or deleted by @a by on the Project Files page: @a changes, a verb
 *  and a path each (@a name: the commit's title, when that isn't one of them). The state is the one it builds on. */
export function otherFilesCommit(state: GitState, at: number, by: string | null, changes: (readonly [verb: string, path: string])[], name?: string): CommitPlan {
  const lines = changes.map(([verb, path]) => `${verb} ${oneLine(path)}`);
  const verbs = new Set(changes.map(([verb]) => verb));
  const title = name ?? (lines.length === 1 ? lines[0] : `${verbs.size === 1 ? [...verbs][0] : "Changed"} ${lines.length} files`);
  return { state, kind: "edits", author: gitName(by), at, message: message(title, lines.length === 1 ? [] : lines, trailers(state, [])) };
}

/** The merge of commits that changed the project (@a what: "git push by Carol") with what changed in SharedCopper since they
 *  were made. @a state: the import's. */
export function joinCommit(state: GitState, at: number, what: string): CommitPlan {
  const body = ["SharedCopper merged these commits with the changes made here since the version they start from."];
  return { state, kind: "edits", author: COMMITTER, at, message: message(`Merge ${what}`, body, trailers(state, [])) };
}

export function mergeCommit(state: GitState, at: number, label: string, branch: string): CommitPlan {
  return {
    state,
    kind: "edits",
    author: COMMITTER,
    at,
    message: message(`Merge ${branch} of ${label}`, [`The mirror's commits change only files outside the KiCad project; SharedCopper's change only the project.`], trailers(state, [])),
  };
}
