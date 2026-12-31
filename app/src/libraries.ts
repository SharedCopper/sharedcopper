// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The libraries of a page (M12 a, plans/library-tables.md): the project's (its sym-lib-table, fp-lib-table and
// design-block-lib-table, and the libraries in its files), its organization's (/api/orgs/<org>/libraries), the user's own
// (kept with their account, /api/me/libraries), and KiCad's official ones (fetched one by one as they're used:
// schematic/symbol-chooser.ts, collab/footprints.ts).
//
// The core reads them with KiCad's code (core-harness/src/lib_tables.h: which library a nickname means, with KiCad's
// precedence). This keeps the files it reads up to date: the user's and the organization's from the first use of any
// library on, and the project's when an import changes only libraries (nothing reloads then). `version` counts those changes; whoever lists
// libraries reads them again when it moved.

import type { CoreClient } from "./client";
import type { FootprintCatalog, FpIndex, LibraryKind, LibraryScope, OfficialLibraries, SymbolCatalog, SymIndex, TableKind } from "./protocol";
import { kicadLibraryUrl, libraryUrl, orgLibraryUrl, userLibraryUrl, type LibraryPageKind, type RepoInfo } from "./repo-urls";

/** A library table's file name. */
export const TABLE_FILE: Record<TableKind, string> = { symbol: "sym-lib-table", footprint: "fp-lib-table", block: "design-block-lib-table" };

/** The user's pinned libraries, among their library files: the nicknames of each kind. */
const PINNED = "pinned.json";
type PinnedFile = Partial<Record<LibraryKind, string[]>>;

/** Where each side's libraries are, as a table's URIs write it. */
export const ROOT = { project: "${KIPRJMOD}", org: "${SHAREDCOPPER_ORG_LIBS}", user: "${SHAREDCOPPER_USER_LIBS}" } as const;

/** Whose tables they are, in the order that decides which library a nickname means: the first that has it. */
export type LibrarySide = keyof typeof ROOT;

const UNDER: Record<LibrarySide, RegExp> = {
  project: /^\$[{(]KIPRJMOD[)}]\/(.+?)\/*$/,
  org: /^\$\{SHAREDCOPPER_ORG_LIBS\}\/(.+?)\/*$/,
  user: /^\$\{SHAREDCOPPER_USER_LIBS\}\/(.+?)\/*$/,
};

/** The path under its side's folder a row's URI names, or null (an official library, or somewhere else). */
export function pathOf(side: LibrarySide, uri: string): string | null {
  const m = UNDER[side].exec(uri);
  return m && !m[1].split("/").includes("..") ? m[1] : null;
}

/** Where a library is: in a project's files, an organization's (its slug), among the user's own, or one of KiCad's. */
export type LibraryAt = { project: string; path: string } | { org: string; path: string } | { user: string; path: string } | { kicad: string };

/** The pages of a kind of library's editor, each at @a part if there is one: a project's library by its path, its
 *  organization's and the user's own by theirs, and one of KiCad's. Null: this page is outside a repo. */
export interface LibraryPages {
  project(path: string, part?: string): string | null;
  org(path: string, part?: string): string | null;
  user(path: string, part?: string): string;
  kicad(name: string, part?: string): string | null;
}

/** The organization whose libraries the pages of @a repo use: a person's own has none but theirs. */
export const libraryOrg = (repo: RepoInfo | null) => (repo?.sharedOrg ? repo.org : null);

/** The pages of the libraries of @a kind that a project in @a repo uses, its directory @a dirPath (undefined: no project);
 *  @a org: its organization, or the one a page without a repo is about. */
export function libraryPagesOf(kind: LibraryPageKind, repo: RepoInfo | null, dirPath: string | undefined, org = libraryOrg(repo)): LibraryPages {
  return {
    org: (path, part) => org && orgLibraryUrl(org, kind, path, part),
    project: (path, part) => (repo && dirPath !== undefined ? libraryUrl(repo.url, kind, dirPath, path, part) : null),
    user: (path, part) => userLibraryUrl(kind, path, part),
    kicad: (name, part) => repo && kicadLibraryUrl(repo.url, kind, name, part),
  };
}

/** The channel a user's pages in this browser tell each other on that their own libraries changed. */
const CHANNEL = "sharedcopper.libraries";

/** The user's own libraries changed here (the library editor): their other pages read them again. */
export function userLibrariesChanged() {
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage("changed");
  channel.close();
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

export async function sha256Hex(data: ArrayBuffer | Uint8Array<ArrayBuffer>) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The official libraries a list offers, by the nicknames the tables give them: official name -> nicknames. */
export function officialNicknames(rules: OfficialLibraries, names: string[]) {
  const out = new Map<string, string[]>();
  const skip = new Set([...rules.off, ...rules.hidden]);
  if (rules.stock) for (const n of names) if (!skip.has(n)) out.set(n, [n]);
  for (const a of rules.aliases) if (!a.hidden) out.set(a.official, [...(out.get(a.official) ?? []), a.nickname]);
  return out;
}

/** Files to save, as the server takes them; @a expect: files as they were when the changes were made. */
function saveForm(files: Map<string, Uint8Array<ArrayBuffer>>, remove: string[], expect: Record<string, string | null>) {
  const form = new FormData();
  for (const [path, data] of files) form.append("files", new Blob([data]), path.split("/").at(-1));
  form.append("paths", JSON.stringify([...files.keys()]));
  form.append("remove", JSON.stringify(remove));
  form.append("expect", JSON.stringify(expect));
  return form;
}

/** A library file of the user's or an organization's (server/src/owned-libs.ts). */
interface OwnedFile {
  path: string;
  sha256: string;
  text?: string;
}

/** GET /api/me/libraries, /api/orgs/<org>/libraries */
interface OwnedAnswer {
  id: string;
  name: string;
  write: boolean;
  files: OwnedFile[];
}

/** So many changed files are asked for one by one; more, and all are sent again. */
const FEW = 20;

/** The library files that aren't a project's, as they are in this page's core: the signed-in user's own, or an
 *  organization's. */
export class OwnedLibraries {
  /** Path -> SHA-256, or null: there are none to have (signed out, not a member, or a server without accounts). */
  files: Map<string, string> | null = null;
  /** The library tables and switches as text (library-tables-dialog.ts edits them). */
  readonly text = new Map<string, string>();
  /** The user's or organization's name. */
  name = "";
  /** Whether this user may change them. */
  write = false;
  private running: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly core: CoreClient,
    readonly side: "org" | "user",
    readonly api: string,
    private readonly changed: () => void,
  ) {}

  /** One at a time: each sees the files the last one left. */
  private queued<T>(f: () => Promise<T>): Promise<T> {
    const done = this.running.catch(() => {}).then(f);
    this.running = done;
    return done;
  }

  private async get(query: string): Promise<OwnedAnswer | null> {
    const res = await fetch(`${this.api}${query}`);
    if ([400, 401, 404].includes(res.status)) return null; // signed out, no accounts here, not a member
    const body = (await res.json()) as OwnedAnswer & { error?: string };
    if (!res.ok || !body.files) throw new Error(body.error ?? `${this.side === "org" ? "the organization's" : "your"} libraries: HTTP ${res.status}`);
    return body;
  }

  /** The files as the server has them now. */
  refresh(): Promise<void> {
    return this.queued(async () => {
      let body = await this.get(this.files ? "" : "?contents=1");
      while (body) {
        const changed = body.files.filter((f) => this.files?.get(f.path) !== f.sha256);
        if (changed.every((f) => f.text !== undefined)) {
          this.name = body.name;
          this.write = body.write;
          return this.take(body.files, new Map(changed.map((f) => [f.path, new TextEncoder().encode(f.text)])));
        }
        body = await this.get(`?contents=1${changed.length > FEW ? "" : changed.map((f) => `&path=${encodeURIComponent(f.path)}`).join("")}`);
      }
      // (they were a member's until now)
      if (this.files?.size) await this.take([], new Map());
      this.files = null;
    });
  }

  /** The files are now @a files; @a contents holds at least the ones that changed. */
  private async take(files: OwnedFile[], contents: Map<string, Uint8Array<ArrayBuffer>>) {
    const before = this.files ?? new Map<string, string>();
    const now = (this.files = new Map(files.map((f) => [f.path, f.sha256])));
    const write: Record<string, ArrayBuffer> = {};
    for (const f of files) if (before.get(f.path) !== f.sha256) write[f.path] = contents.get(f.path)!.slice().buffer;
    const remove = [...before.keys()].filter((p) => !now.has(p));
    for (const [path, data] of Object.entries(write)) if (!path.includes("/")) this.text.set(path, new TextDecoder().decode(data));
    for (const path of remove) this.text.delete(path);
    if (!Object.keys(write).length && !remove.length) return;
    await this.core.request("sharedcopper.libs.v1.Files", { scope: this.side, files: write, remove }, Object.values(write));
    this.changed();
  }

  /** The files of the library at @a path, or the file there, up to the last edit made in its editor. */
  async read(path: string): Promise<{ path: string; text: string }[]> {
    const body = await this.get(`?contents=1&path=${encodeURIComponent(path)}`);
    return (body?.files ?? []).flatMap(({ path, text }) => (text === undefined ? [] : [{ path, text }]));
  }

  /**
   * Save changes; @a expect: files as they were when the changes were made. False: one of them changed since (in another
   * tab, or by someone else), and nothing was saved.
   */
  save(files: Map<string, Uint8Array<ArrayBuffer>>, remove: string[], expect: Record<string, string | null>): Promise<boolean> {
    const saved = this.queued(async () => {
      const res = await fetch(this.api, { method: "POST", body: saveForm(files, remove, expect) });
      const body = (await res.json().catch(() => ({}))) as { files?: OwnedFile[]; error?: string };
      if (res.status === 409) return "refused";
      if (!res.ok || !body.files) throw new Error(body.error ?? `HTTP ${res.status}`);
      // (somebody else's files may be among them: read those again)
      if (body.files.some((f) => !files.has(f.path) && this.files?.get(f.path) !== f.sha256)) return "others";
      await this.take(body.files, files);
      return "saved";
    });
    return saved.then(async (r) => {
      if (r === "others") await this.refresh();
      return r !== "refused";
    });
  }
}

/** Where the official libraries are served, with KiCad's own table of them. */
const STOCK: Record<LibraryKind, string> = { symbol: "/symlib/sym-lib-table", footprint: "/fplib/fp-lib-table" };

export class PageLibraries {
  private static readonly pages = new WeakMap<CoreClient, PageLibraries>();

  /** The page's: one per core. */
  static of(core: CoreClient) {
    let l = this.pages.get(core);
    if (!l) this.pages.set(core, (l = new PageLibraries(core)));
    return l;
  }

  /** Moves when the core's library files changed. */
  version = 0;
  /** The signed-in user's own. */
  readonly user: OwnedLibraries;
  /** The organization's of what is open here, or null: it is in none (or in a person's own), and its slug. */
  org: OwnedLibraries | null = null;
  orgSlug: string | null = null;
  private loading: Promise<void> | null = null;
  /** A project without its schematic in the core, whose libraries of a kind are used here (the library editor's page). */
  private project: { id: string; kinds: Set<LibraryKind> } | null = null;
  private readonly listeners = new Set<() => void>();
  /** The imports taken in (a project's schematic and board both tell the page of each). */
  private readonly imports = new Map<string, Promise<void>>();
  /** The user's other tabs: their libraries changed there. */
  private readonly channel = new BroadcastChannel(CHANNEL);

  private constructor(private readonly core: CoreClient) {
    this.user = new OwnedLibraries(core, "user", "/api/me/libraries", () => this.changed());
    this.channel.onmessage = () => this.refreshIn(this.user);
  }

  /** @a libraries changed somewhere else. (A page that used no library yet reads them when it does.) */
  private refreshIn(libraries: OwnedLibraries | null) {
    if (this.loading) void libraries?.refresh().catch((e) => console.error("the libraries:", e));
  }

  /** What is open here is the organization @a slug's (null: no organization's): call it before any library is used. */
  useOrg(slug: string | null) {
    this.orgSlug = slug;
    this.org = slug === null ? null : new OwnedLibraries(this.core, "org", `/api/orgs/${encodeURIComponent(slug)}/libraries`, () => this.changed());
  }

  /** The server says on @a session when the organization's libraries change. */
  follow(session: { onOrgLibraries: (() => void) | null }) {
    session.onOrgLibraries = () => this.refreshIn(this.org);
  }

  /** The files of @a side, or null: there is no organization here. */
  owned(side: "org" | "user") {
    return side === "org" ? this.org : this.user;
  }

  onChange(l: () => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  private changed() {
    this.version++;
    for (const l of this.listeners) l();
  }

  /** Everything read again, as it is on the server now. */
  async reload() {
    await this.ready();
    await Promise.all([this.refreshOwned(), this.loadProject()]);
  }

  /** Use the libraries of @a kind of the project @a id, whose schematic isn't open here (call it before any library is used). */
  useProject(id: string, kind: LibraryKind) {
    this.project = { id, kinds: new Set([kind]) };
  }

  /** That project's libraries of @a kind as they are now, in the core: used here from now on too. */
  async readProject(kind: LibraryKind) {
    await this.ready();
    if (!this.project) return;
    this.project.kinds.add(kind);
    await this.loadProject([kind]);
  }

  private async loadProject(kinds: Iterable<LibraryKind> = this.project?.kinds ?? []) {
    if (!this.project) return;
    const { id } = this.project;
    const res = await fetch(`/api/projects/${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error(`the project's libraries: HTTP ${res.status}`);
    const { files } = (await res.json()) as { files: { path: string }[] };
    // (The project's file says which libraries it pins)
    const wanted = [...kinds].map((kind) => (kind === "footprint" ? /^fp-lib-table$|\.kicad_mod$|^[^/]+\.kicad_pro$/i : /^sym-lib-table$|\.kicad_sym$|^[^/]+\.kicad_pro$/i));
    await this.takeProject(id, files.map((f) => f.path).filter((p) => wanted.some((w) => w.test(p))));
  }

  private async refreshOwned() {
    await Promise.all([this.user.refresh(), this.org?.refresh()]);
  }

  /** KiCad's tables, and the user's and the organization's libraries in the core, before anything reads a library. */
  ready(): Promise<void> {
    this.loading ??= this.loadStock().then(() => this.refreshOwned()).then(() => this.loadProject()).catch((e) => {
      this.loading = null;
      throw e;
    });
    return this.loading;
  }

  /** KiCad's own tables of the official libraries into the core: a nickname in none of the tables is known to be wrong. */
  private async loadStock() {
    await Promise.all(
      (["symbol", "footprint"] as const).map(async (kind) => {
        const res = await fetch(STOCK[kind]);
        if (res.status === 404) return; // a server without that kind's libraries: load() says so when they're listed
        if (!res.ok) throw new Error(`KiCad's library table: HTTP ${res.status}`);
        const data = await res.arrayBuffer();
        await this.core.request("sharedcopper.libs.v1.Files", { scope: kind, files: { [TABLE_FILE[kind]]: data }, remove: [] }, [data]);
      }),
    );
  }

  /** Save changes to the user's own libraries (OwnedLibraries.save()), and tell their other tabs. */
  async saveUser(files: Map<string, Uint8Array<ArrayBuffer>>, remove: string[], expect: Record<string, string | null>): Promise<boolean> {
    const saved = await this.user.save(files, remove, expect);
    if (saved) this.channel.postMessage("changed");
    return saved;
  }

  /** Save to @a side's libraries (the project's: saveProject()). */
  saveOwned(side: "org" | "user", files: Map<string, Uint8Array<ArrayBuffer>>, remove: string[], expect: Record<string, string | null>): Promise<boolean> {
    return side === "org" ? this.org!.save(files, remove, expect) : this.saveUser(files, remove, expect);
  }

  /** Pin or unpin the library @a nickname, for this user. (Another tab may have changed the file: onto that.) */
  async pin(kind: LibraryKind, nickname: string, on: boolean) {
    for (let tries = 0; tries < 5; tries++) {
      const { files, text } = this.user;
      if (!files) throw new Error("Sign in to pin libraries.");
      const pinned = JSON.parse(text.get(PINNED) ?? "{}") as PinnedFile;
      const others = (pinned[kind] ?? []).filter((n) => n !== nickname);
      const file = new TextEncoder().encode(JSON.stringify({ ...pinned, [kind]: on ? [...others, nickname] : others }, null, 2));
      if (await this.saveUser(new Map([[PINNED, file]]), [], { [PINNED]: files.get(PINNED) ?? null })) return;
      await this.user.refresh();
    }
    throw new Error("Your pinned libraries keep changing in another tab. Try again.");
  }

  /** Save library files of the project @a id, by @a author: one import. False as saveUser(). */
  async saveProject(id: string, author: string, files: Map<string, Uint8Array<ArrayBuffer>>, remove: string[], expect: Record<string, string | null>): Promise<boolean> {
    const form = saveForm(files, remove, expect);
    form.append("author", author);
    const res = await fetch(`/api/projects/${encodeURIComponent(id)}/files`, { method: "POST", body: form });
    const body = (await res.json().catch(() => ({}))) as { import?: number | null; files?: { path: string; action: string }[]; changed?: string[]; error?: string };
    if (res.status === 409 && body.changed) return false;
    if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
    // (this page is told of it too, as everyone: projectFilesChanged() takes it in once)
    const changed = (body.files ?? []).filter((f) => f.action !== "unchanged").map((f) => f.path);
    if (body.import && changed.length) await this.projectFilesChanged(id, { import: body.import, files: changed });
    return true;
  }

  /**
   * An import of project @a project changed only libraries (isLibraryFile()): its files into the core as they are on the
   * server now. One import counts once, whichever document tells the page of it.
   */
  projectFilesChanged(project: string, change: { import: number; files: string[] }): Promise<void> {
    const key = `${project}/${change.import}`;
    let done = this.imports.get(key);
    if (!done) this.imports.set(key, (done = this.takeProject(project, change.files)));
    return done;
  }

  /** Whether projectFilesChanged() has taken in import @a n of @a project already. */
  hasImport(project: string, n: number): boolean {
    return this.imports.has(`${project}/${n}`);
  }

  /** The library at @a path of the project whose schematic is open here, up to the last edit made in its editor. */
  async refreshProject(project: string, path: string) {
    const res = await fetch(`/api/projects/${encodeURIComponent(project)}/library/files?path=${encodeURIComponent(path)}`);
    const body = (await res.json().catch(() => ({}))) as { files?: OwnedFile[]; error?: string };
    if (!res.ok || !body.files) throw new Error(body.error ?? `${path}: HTTP ${res.status}`);
    const files = Object.fromEntries(body.files.map((f) => [f.path, new TextEncoder().encode(f.text ?? "").buffer]));
    await this.core.request("sharedcopper.libs.v1.Files", { scope: "project", files, remove: [] }, Object.values(files));
    this.changed();
  }

  private async takeProject(project: string, paths: string[]) {
    const files: Record<string, ArrayBuffer> = {};
    const remove: string[] = [];
    await Promise.all(
      paths.map(async (p) => {
        const res = await fetch(`/api/projects/${encodeURIComponent(project)}/files/${encodePath(p)}`);
        if (res.ok) files[p] = await res.arrayBuffer();
        else if (res.status === 404) remove.push(p);
        else throw new Error(`${p}: HTTP ${res.status}`);
      }),
    );
    await this.core.request("sharedcopper.libs.v1.Files", { scope: "project", files, remove }, Object.values(files));
    this.changed();
  }
}

const RANK: Record<LibraryScope, number> = { project: 0, org: 1, user: 2, official: 3 };

/** Whose pin keeps a library at the top: the project's (its file says so, for everyone), or the user's own. */
export type PinnedBy = "project" | "user";

/** What a pin adds to a match's score: more than a word found in the name does, and less than the whole name. */
const PIN_SCORE = 4;

/** A library as the browser lists it. */
export interface ListedLibrary {
  /** What the tables call it. */
  nickname: string;
  scope: LibraryScope;
  count: number;
  /** Who pinned it, if it is: it's listed first. */
  pinned: PinnedBy | null;
  /** Null: it's nowhere this page can read it from. */
  at: LibraryAt | null;
}

/** What a chooser lists: [library (its nickname), name, description, keywords, pads or units, ...]. */
type LibraryRow = [string, string, string, string, number, ...unknown[]];

export interface LibraryMatch<Row extends LibraryRow> {
  row: Row;
  /** Whose library it is in. */
  scope: LibraryScope;
  pinned: boolean;
  score: number;
}

/**
 * The libraries of one kind as the choosers list them, with KiCad's precedence: the project's own, then its
 * organization's, then the user's, then the official ones the tables don't hide, under the nicknames they give them. The own ones' contents are read by
 * the core, the official ones' come from the served index.
 */
export abstract class LibraryList<Row extends LibraryRow, Index extends FpIndex | SymIndex> {
  index: Index | null = null;
  readonly libraries: PageLibraries;
  private loading: Promise<Index> | null = null;
  /** The own libraries by nickname. */
  private own = new Map<string, { scope: LibrarySide; uri: string }>();
  private ownRows: Row[] = [];
  private officialRows: Row[] = [];
  /** The official libraries' nicknames here (officialNicknames()). */
  private names = new Map<string, string[]>();
  /** The libraries' version (PageLibraries) these are of. */
  private read = -1;
  /** The own libraries the choosers leave out. */
  private hidden = new Set<string>();
  private problems: string[] = [];
  private pins = new Map<string, PinnedBy>();
  private readonly fetched = new Map<string, Promise<void>>();

  constructor(
    protected readonly core: CoreClient,
    readonly base: string,
    private readonly kind: LibraryKind,
  ) {
    this.libraries = PageLibraries.of(core);
  }

  protected abstract rowsOf(index: Index): Row[];
  /** The own libraries as the core reads them: their rows, and the libraries not to list. */
  protected abstract readOwn(): Promise<{ catalog: FootprintCatalog | SymbolCatalog; rows: Row[]; hidden: Set<string> }>;
  protected abstract fetchOfficial(name: string, url: string): Promise<unknown>;

  /** The official libraries' search index (fetched once). */
  load(): Promise<Index> {
    this.loading ??= fetch(new URL("index.json", this.base)).then(async (r) => {
      if (!r.ok) throw new Error(`${this.kind} libraries unavailable (HTTP ${r.status})`);
      this.index = (await r.json()) as Index;
      return this.index;
    });
    return this.loading;
  }

  /** The tables and the own libraries as they are now (a chooser calls it as it opens). What is wrong with them, in KiCad's words. */
  async refresh(): Promise<string[]> {
    await this.libraries.ready();
    const { version } = this.libraries;
    const index = await this.load();
    const { catalog, rows, hidden } = await this.readOwn();
    if (!catalog.ok) throw new Error(`${this.kind} libraries: ${catalog.error}`);
    this.own = new Map(catalog.libs.map((l) => [l.nickname, l]));
    this.hidden = hidden;
    this.pins = new Map([...catalog.pinned.user.map((n) => [n, "user"] as const), ...catalog.pinned.project.map((n) => [n, "project"] as const)]);
    this.ownRows = rows.filter(([lib]) => !hidden.has(lib));
    const names = (this.names = officialNicknames(catalog.official, index.libs.map((l) => l.name)));
    this.read = version;
    this.officialRows = this.rowsOf(index).flatMap((r) => (names.get(r[0]) ?? []).map((n) => (n === r[0] ? r : ([n, ...r.slice(1)] as Row))));
    this.problems = [...catalog.tableErrors, ...catalog.libs.filter((l) => l.error).map((l) => l.error!)];
    return this.problems;
  }

  /** Who pinned the library @a nickname, or null. */
  pinnedBy(nickname: string): PinnedBy | null {
    return this.pins.get(nickname) ?? null;
  }

  /** Whether this user can pin libraries: with an account, where their pins are kept. */
  get canPin() {
    return !!this.libraries.user.files;
  }

  /** Pin or unpin the library @a nickname for this user; the lists have it then. */
  async pin(nickname: string, on: boolean) {
    await this.libraries.pin(this.kind, nickname, on);
    await this.refresh();
  }

  /** Where the own library at @a path of @a side is; @a project: the project's id, if one is open. */
  private at(side: LibrarySide, path: string, project: string | null): LibraryAt | null {
    if (side === "user") return { user: "", path };
    if (side === "project") return project ? { project, path } : null;
    return { org: this.libraries.orgSlug!, path };
  }

  /** The libraries there are to list: the pinned ones, then the project's (@a project: its id), its organization's, the
   *  user's, and KiCad's, each by name. */
  listed(project: string | null): ListedLibrary[] {
    const counts = new Map<string, number>();
    for (const rows of [this.ownRows, this.officialRows]) for (const [lib] of rows) counts.set(lib, (counts.get(lib) ?? 0) + 1);
    const own = [...this.own]
      .filter(([nickname]) => !this.hidden.has(nickname))
      .map(([nickname, { scope, uri }]): ListedLibrary => {
        const path = pathOf(scope, uri);
        return { nickname, scope, count: counts.get(nickname) ?? 0, pinned: this.pinnedBy(nickname), at: path === null ? null : this.at(scope, path, project) };
      });
    const official = [...this.names].flatMap(([kicad, nicknames]) => nicknames.map((nickname): ListedLibrary => ({ nickname, scope: "official", count: counts.get(nickname) ?? 0, pinned: this.pinnedBy(nickname), at: { kicad } })));
    return [...own, ...official].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || RANK[a.scope] - RANK[b.scope] || a.nickname.localeCompare(b.nickname));
  }

  /** The parts of the library @a nickname, as they are listed. */
  partsOf(nickname: string): { name: string; descr: string }[] {
    const rows = this.own.has(nickname) ? this.ownRows : this.officialRows;
    return rows.filter(([lib]) => lib === nickname).map(([, name, descr]) => ({ name, descr }));
  }

  /** The libraries that have a part called @a name: the project's own first, as they are listed. */
  named(name: string): string[] {
    const scope = (lib: string) => this.own.get(lib)?.scope ?? "official";
    const libs = [...this.ownRows, ...this.officialRows].filter((r) => r[1] === name).map(([lib]) => lib);
    return libs.sort((a, b) => RANK[scope(a)] - RANK[scope(b)] || a.localeCompare(b));
  }

  /** How many rows there are to list. */
  total(keep: (r: Row) => boolean = () => true) {
    return this.ownRows.filter(keep).length + this.officialRows.filter(keep).length;
  }

  /** Rows matching every word of @a query (library:name, description, keywords), best first (pinned libraries' ahead of others',
   *  and own libraries first among equals). */
  protected match(query: string, limit: number, keep: (r: Row) => boolean = () => true): LibraryMatch<Row>[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const out: LibraryMatch<Row>[] = [];
    for (const rows of [this.ownRows, this.officialRows])
      for (const row of rows) {
        if (!keep(row)) continue;
        const [lib, name, descr, keywords] = row;
        const id = `${lib}:${name}`.toLowerCase();
        const text = `${id} ${descr} ${keywords}`.toLowerCase();
        if (!words.every((w) => text.includes(w))) continue;
        const pinned = this.pins.has(lib);
        const score = words.reduce((s, w) => s + (name.toLowerCase() === w ? 8 : id.includes(w) ? 3 : 1), pinned ? PIN_SCORE : 0);
        out.push({ row, pinned, scope: rows === this.ownRows ? (this.own.get(lib)?.scope ?? "user") : "official", score });
      }
    out.sort((a, b) => b.score - a.score || RANK[a.scope] - RANK[b.scope] || a.row[1].length - b.row[1].length || a.row[1].localeCompare(b.row[1]));
    return out.slice(0, limit);
  }

  /** What the tables call the library at @a at (none: it isn't in them). */
  async nicknames(at: LibraryAt): Promise<string[]> {
    if (this.read !== this.libraries.version || this.read < 0) await this.refresh();
    if ("kicad" in at) return this.names.get(at.kicad) ?? [];
    if ("org" in at && at.org !== this.libraries.orgSlug) return [];
    const scope = "project" in at ? "project" : "org" in at ? "org" : "user";
    return [...this.own].filter(([, l]) => l.scope === scope && pathOf(scope, l.uri) === at.path).map(([nickname]) => nickname);
  }

  /** The editor's page for the part @a name of the library @a nickname means here, or null. */
  async pageOf(pages: LibraryPages, nickname: string, name: string): Promise<string | null> {
    await this.libraries.ready();
    const r = await this.core.request("sharedcopper.libs.v1.Find", { kind: this.kind, nickname });
    if (!r.ok) return null;
    if (r.official) return pages.kicad(r.official, name);
    const scope = r.scope as LibrarySide;
    const path = pathOf(scope, r.uri!);
    return path && pages[scope](path, name);
  }

  /** An official library's files in the core (fetched once). */
  fetch(official: string): Promise<void> {
    let p = this.fetched.get(official);
    if (!p) {
      p = this.fetchOfficial(official, new URL(`libs/${encodeURIComponent(official)}.json`, this.base).href).then(() => undefined);
      p.catch(() => this.fetched.delete(official));
      this.fetched.set(official, p);
    }
    return p;
  }

  /** The library @a nickname means here, its files in the core; its path there. An error says why there is none. */
  async ensure(nickname: string): Promise<string> {
    await this.libraries.ready();
    const r = await this.core.request("sharedcopper.libs.v1.Find", { kind: this.kind, nickname });
    if (!r.ok) throw new Error(r.error);
    if (r.official) await this.fetch(r.official);
    return r.path!;
  }
}
