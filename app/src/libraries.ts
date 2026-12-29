// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The libraries of a page (M12 a, plans/library-tables.md): the project's (its sym-lib-table, fp-lib-table and
// design-block-lib-table, and the libraries in its files), the user's own (kept with their account, /api/me/libraries), and KiCad's official ones
// (fetched one by one as they're used: schematic/symbol-chooser.ts, collab/footprints.ts).
//
// The core reads them with KiCad's code (core-harness/src/lib_tables.h: which library a nickname means, with KiCad's
// precedence). This keeps the files it reads up to date: the user's from the first use of any library on, and the
// project's when an import changes only libraries (nothing reloads then). `version` counts those changes; whoever lists
// libraries reads them again when it moved.

import type { CoreClient } from "./client";
import type { FootprintCatalog, FpIndex, LibraryKind, LibraryScope, OfficialLibraries, SymbolCatalog, SymIndex, TableKind } from "./protocol";
import { kicadLibraryUrl, libraryUrl, userLibraryUrl, type LibraryPageKind, type RepoInfo } from "./repo-urls";

/** A library table's file name. */
export const TABLE_FILE: Record<TableKind, string> = { symbol: "sym-lib-table", footprint: "fp-lib-table", block: "design-block-lib-table" };

/** Where each side's libraries are, as a table's URIs write it. */
export const ROOT = { project: "${KIPRJMOD}", user: "${SHAREDCOPPER_USER_LIBS}" } as const;

/** The path under its side's folder a row's URI names, or null (an official library, or somewhere else). */
export function pathOf(side: keyof typeof ROOT, uri: string): string | null {
  const m = (side === "project" ? /^\$[{(]KIPRJMOD[)}]\/(.+?)\/*$/ : /^\$\{SHAREDCOPPER_USER_LIBS\}\/(.+?)\/*$/).exec(uri);
  return m && !m[1].split("/").includes("..") ? m[1] : null;
}

/** Where a library is: in a project's files, among the user's own, or one of KiCad's. */
export type LibraryAt = { project: string; path: string } | { user: string; path: string } | { kicad: string };

/** The pages of a kind of library's editor, each at @a part if there is one: a project's library by its path, the user's
 *  own by its path, and one of KiCad's. Null: this page is outside a repo. */
export interface LibraryPages {
  project(path: string, part?: string): string | null;
  user(path: string, part?: string): string;
  kicad(name: string, part?: string): string | null;
}

/** The pages of the libraries of @a kind that a project in @a repo uses, its directory @a dirPath (undefined: no project). */
export function libraryPagesOf(kind: LibraryPageKind, repo: RepoInfo | null, dirPath: string | undefined): LibraryPages {
  return {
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

/** A file only libraries are made of: an import of these alone is taken into open pages without reloading them. */
export const isLibraryFile = (path: string) =>
  /(^|\/)(sym-lib-table|fp-lib-table|design-block-lib-table)$/.test(path) || /\.(kicad_sym|kicad_mod)$/i.test(path) || inDesignBlock(path);

/** A file of a design block: its sheet and layout are none of the project's own. */
export const inDesignBlock = (path: string) => /\.kicad_block\//.test(path);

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

/** One of the signed-in user's library files (server/src/user-libs.ts). */
interface UserFile {
  path: string;
  sha256: string;
  text?: string;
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
  /** The user's library files (path -> SHA-256), or null: signed out, or a server without accounts. */
  user: Map<string, string> | null = null;
  /** The user's library tables and switches as text (library-tables-dialog.ts edits them). */
  readonly text = new Map<string, string>();
  private loading: Promise<void> | null = null;
  /** A project without its schematic in the core, whose libraries of a kind are used here (the library editor's page). */
  private project: { id: string; kind: LibraryKind } | null = null;
  private readonly listeners = new Set<() => void>();
  /** The imports taken in (a project's schematic and board both tell the page of each). */
  private readonly imports = new Map<string, Promise<void>>();
  /** The user's other tabs: their libraries changed there. */
  private readonly channel = new BroadcastChannel(CHANNEL);

  private constructor(private readonly core: CoreClient) {
    this.channel.onmessage = () => {
      // (a page that used no library yet reads them when it does)
      if (this.loading) void this.refreshUser().catch((e) => console.error("your libraries:", e));
    };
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
    await Promise.all([this.refreshUser(), this.loadProject()]);
  }

  /** Use the libraries of @a kind of the project @a id, whose schematic isn't open here (call it before any library is used). */
  useProject(id: string, kind: LibraryKind) {
    this.project = { id, kind };
  }

  private async loadProject() {
    if (!this.project) return;
    const { id, kind } = this.project;
    const res = await fetch(`/api/projects/${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error(`the project's libraries: HTTP ${res.status}`);
    const { files } = (await res.json()) as { files: { path: string }[] };
    const wanted = kind === "footprint" ? /^fp-lib-table$|\.kicad_mod$/i : /^sym-lib-table$|\.kicad_sym$/i;
    await this.takeProject(id, files.map((f) => f.path).filter((p) => wanted.test(p)));
  }

  /** KiCad's tables and the user's libraries in the core, before anything reads a library. */
  ready(): Promise<void> {
    this.loading ??= this.loadStock().then(() => this.refreshUser()).then(() => this.loadProject()).catch((e) => {
      this.loading = null;
      throw e;
    });
    return this.loading;
  }

  /** The user's libraries as the server has them now. */
  async refreshUser() {
    const res = await fetch("/api/me/libraries?contents=1");
    if (res.status === 401 || res.status === 400) return; // signed out, or no accounts here: the page has none
    const body = (await res.json()) as { files?: UserFile[]; error?: string };
    if (!res.ok || !body.files) throw new Error(body.error ?? `your libraries: HTTP ${res.status}`);
    await this.takeUser(body.files, new Map(body.files.map((f) => [f.path, new TextEncoder().encode(f.text ?? "")])));
  }

  /** The user's files are now @a files; @a contents holds at least the ones that changed. */
  private async takeUser(files: UserFile[], contents: Map<string, Uint8Array<ArrayBuffer>>) {
    const before = this.user ?? new Map<string, string>();
    this.user = new Map(files.map((f) => [f.path, f.sha256]));
    const write: Record<string, ArrayBuffer> = {};
    for (const f of files) if (before.get(f.path) !== f.sha256) write[f.path] = contents.get(f.path)!.slice().buffer;
    const remove = [...before.keys()].filter((p) => !this.user!.has(p));
    for (const [path, data] of Object.entries(write)) if (!path.includes("/")) this.text.set(path, new TextDecoder().decode(data));
    for (const path of remove) this.text.delete(path);
    if (!Object.keys(write).length && !remove.length) return;
    await this.core.request("sharedcopper.libs.v1.Files", { scope: "user", files: write, remove }, Object.values(write));
    this.changed();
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

  /**
   * Save changes to the user's libraries; @a expect: files as they were when the changes were made. False: one of them
   * changed since (in another tab), and nothing was saved.
   */
  async saveUser(files: Map<string, Uint8Array<ArrayBuffer>>, remove: string[], expect: Record<string, string | null>): Promise<boolean> {
    const res = await fetch("/api/me/libraries", { method: "POST", body: saveForm(files, remove, expect) });
    const body = (await res.json().catch(() => ({}))) as { files?: UserFile[]; error?: string };
    if (res.status === 409) return false;
    if (!res.ok || !body.files) throw new Error(body.error ?? `HTTP ${res.status}`);
    // (another tab's files may be among them: read those again)
    const unknown = body.files.some((f) => !files.has(f.path) && this.user?.get(f.path) !== f.sha256);
    if (unknown) await this.refreshUser();
    else await this.takeUser(body.files, files);
    this.channel.postMessage("changed");
    return true;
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

  /** The library at @a path of the project whose schematic is open here, up to the last edit made in its editor. */
  async refreshProject(project: string, path: string) {
    const res = await fetch(`/api/projects/${encodeURIComponent(project)}/library/files?path=${encodeURIComponent(path)}`);
    const body = (await res.json().catch(() => ({}))) as { files?: UserFile[]; error?: string };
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

/** A library as the browser lists it. */
export interface ListedLibrary {
  /** What the tables call it. */
  nickname: string;
  scope: LibraryScope;
  count: number;
  /** Null: it's nowhere this page can read it from. */
  at: LibraryAt | null;
}

/** What a chooser lists: [library (its nickname), name, description, keywords, pads or units, ...]. */
type LibraryRow = [string, string, string, string, number, ...unknown[]];

export interface LibraryMatch<Row extends LibraryRow> {
  row: Row;
  /** Whose library it is in. */
  scope: LibraryScope;
  score: number;
}

/**
 * The libraries of one kind as the choosers list them, with KiCad's precedence: the project's own, then the user's,
 * then the official ones the tables don't hide, under the nicknames they give them. The own ones' contents are read by
 * the core, the official ones' come from the served index.
 */
export abstract class LibraryList<Row extends LibraryRow, Index extends FpIndex | SymIndex> {
  index: Index | null = null;
  readonly libraries: PageLibraries;
  private loading: Promise<Index> | null = null;
  /** The own libraries by nickname. */
  private own = new Map<string, { scope: keyof typeof ROOT; uri: string }>();
  private ownRows: Row[] = [];
  private officialRows: Row[] = [];
  /** The official libraries' nicknames here (officialNicknames()). */
  private names = new Map<string, string[]>();
  /** The libraries' version (PageLibraries) these are of. */
  private read = -1;
  /** The own libraries the choosers leave out. */
  private hidden = new Set<string>();
  private problems: string[] = [];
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
    this.ownRows = rows.filter(([lib]) => !hidden.has(lib));
    const names = (this.names = officialNicknames(catalog.official, index.libs.map((l) => l.name)));
    this.read = version;
    this.officialRows = this.rowsOf(index).flatMap((r) => (names.get(r[0]) ?? []).map((n) => (n === r[0] ? r : ([n, ...r.slice(1)] as Row))));
    this.problems = [...catalog.tableErrors, ...catalog.libs.filter((l) => l.error).map((l) => l.error!)];
    return this.problems;
  }

  /** The libraries there are to list: the project's (@a project: its id), the user's, and KiCad's, each by name. */
  listed(project: string | null): ListedLibrary[] {
    const counts = new Map<string, number>();
    for (const rows of [this.ownRows, this.officialRows]) for (const [lib] of rows) counts.set(lib, (counts.get(lib) ?? 0) + 1);
    const own = [...this.own]
      .filter(([nickname]) => !this.hidden.has(nickname))
      .map(([nickname, { scope, uri }]): ListedLibrary => {
        const path = pathOf(scope, uri);
        const at = path === null ? null : scope === "user" ? { user: "", path } : project ? { project, path } : null;
        return { nickname, scope, count: counts.get(nickname) ?? 0, at };
      });
    const official = [...this.names].flatMap(([kicad, nicknames]) => nicknames.map((nickname): ListedLibrary => ({ nickname, scope: "official", count: counts.get(nickname) ?? 0, at: { kicad } })));
    const rank = { project: 0, user: 1, official: 2 };
    return [...own, ...official].sort((a, b) => rank[a.scope] - rank[b.scope] || a.nickname.localeCompare(b.nickname));
  }

  /** The parts of the library @a nickname, as they are listed. */
  partsOf(nickname: string): { name: string; descr: string }[] {
    const rows = this.own.has(nickname) ? this.ownRows : this.officialRows;
    return rows.filter(([lib]) => lib === nickname).map(([, name, descr]) => ({ name, descr }));
  }

  /** How many rows there are to list. */
  total(keep: (r: Row) => boolean = () => true) {
    return this.ownRows.filter(keep).length + this.officialRows.filter(keep).length;
  }

  /** Rows matching every word of @a query (library:name, description, keywords), best first (own libraries first among equals). */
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
        const score = words.reduce((s, w) => s + (name.toLowerCase() === w ? 8 : id.includes(w) ? 3 : 1), 0);
        out.push({ row, scope: rows === this.ownRows ? (this.own.get(lib)?.scope ?? "user") : "official", score });
      }
    const rank = { project: 0, user: 1, official: 2 };
    out.sort((a, b) => b.score - a.score || rank[a.scope] - rank[b.scope] || a.row[1].length - b.row[1].length || a.row[1].localeCompare(b.row[1]));
    return out.slice(0, limit);
  }

  /** What the tables call the library at @a at (none: it isn't in them). */
  async nicknames(at: LibraryAt): Promise<string[]> {
    if (this.read !== this.libraries.version || this.read < 0) await this.refresh();
    if ("kicad" in at) return this.names.get(at.kicad) ?? [];
    const scope = "project" in at ? "project" : "user";
    return [...this.own].filter(([, l]) => l.scope === scope && pathOf(scope, l.uri) === at.path).map(([nickname]) => nickname);
  }

  /** The editor's page for the part @a name of the library @a nickname means here, or null. */
  async pageOf(pages: LibraryPages, nickname: string, name: string): Promise<string | null> {
    await this.libraries.ready();
    const r = await this.core.request("sharedcopper.libs.v1.Find", { kind: this.kind, nickname });
    if (!r.ok) return null;
    if (r.official) return pages.kicad(r.official, name);
    const scope = r.scope === "project" ? "project" : "user";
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
