// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The library browser: the library page with every library in its list (library-tree.ts) instead of one library's parts,
// as KiCad's symbol and footprint viewers. It has no document: the core opens only the part picked (with the symbols it is
// derived from), read from where its library is, so going from part to part doesn't wait for whole libraries.

import type { CoreClient } from "../client";
import { FootprintLibrary } from "../collab/footprints";
import { PageLibraries, type LibraryAt, type ListedLibrary } from "../libraries";
import { api } from "../pages/ui";
import { SymbolLibrary } from "../schematic/symbol-chooser";
import type { PartRow } from "./editor";
import { LibraryTree, type BrowsedPart } from "./library-tree";
import { kicadLibrary, type LibraryPage } from "./page";

/** The most a search lists. */
const MOST = 300;
/** Libraries whose files are kept, the last ones used. */
const KEPT = 6;

/** A library's files: each part's by the part's name, or one file with all of them. */
type LibraryFiles = { parts: Map<string, string> } | { all: { files: Record<string, string>; folder: boolean } };

/** What the core opens. */
interface Source {
  /** The same for parts that open together. */
  key: string;
  files: Record<string, string>;
  folder: boolean;
}

export interface Shown<Row> {
  part: BrowsedPart;
  /** What the core opened (null: it has it open already). */
  opened: { rows: Row[]; board: number } | null;
}

const fileName = (path: string) => path.split("/").at(-1)!;
const partName = (file: string) => file.replace(/\.kicad_(sym|mod)$/i, "").replaceAll("{slash}", "/");

export class LibraryBrowser<Row extends PartRow> {
  private readonly list: SymbolLibrary | FootprintLibrary;
  private readonly tree: LibraryTree;
  private libraries: ListedLibrary[] = [];
  private readonly files = new Map<string, Promise<LibraryFiles>>();
  private wanted: BrowsedPart | null = null;
  private showing: Promise<void> | null = null;
  private key = "";
  /** The part on the canvas. */
  part: BrowsedPart | null = null;
  /** Another part was opened: put it on the canvas. */
  onShow: (shown: Shown<Row>) => Promise<void> = async () => {};

  constructor(
    private readonly d: {
      client: CoreClient;
      page: LibraryPage<Row>;
      /** The project whose libraries come first (null: none). */
      project: string | null;
      els: { list: HTMLElement; search: HTMLInputElement; count: HTMLElement; empty: HTMLElement };
      status(text: string): void;
    },
  ) {
    const { client, page, project } = d;
    const symbols = page.pages === "symbols";
    this.list = symbols ? new SymbolLibrary(client, new URL("/symlib/", location.href).href) : new FootprintLibrary(client, new URL("/fplib/", location.href).href);
    const libraries = PageLibraries.of(client);
    if (project) libraries.useProject(project, symbols ? "symbol" : "footprint");
    this.tree = new LibraryTree({
      noun: `${page.kind.noun}s`,
      els: d.els,
      most: MOST,
      partsOf: (library) => this.partsOf(library),
      find: (query) => this.find(query),
      total: () => this.list.total(),
      onPick: (part) => this.pick(part),
      canPin: () => this.list.canPin,
      onPin: (library, on) => void this.pin(library, on),
    });
  }

  private partsOf(library: ListedLibrary): BrowsedPart[] {
    return this.list.partsOf(library.nickname).map(({ name, descr }) => ({ library, name, descr }));
  }

  private find(query: string): BrowsedPart[] {
    const by = new Map(this.libraries.map((l) => [l.nickname, l]));
    const found = this.list instanceof SymbolLibrary ? this.list.search(query, false, MOST) : this.list.search(query, MOST);
    return found.flatMap(({ lib, name, descr }) => {
      const library = by.get(lib);
      return library ? [{ library, name, descr }] : [];
    });
  }

  /** The libraries, read (again). */
  async refresh() {
    const problems = await this.list.refresh();
    this.libraries = this.list.listed(this.d.project);
    this.files.clear();
    this.tree.set(this.libraries);
    if (problems.length) this.d.status(problems[0]);
  }

  private async pin({ nickname }: ListedLibrary, on: boolean) {
    try {
      await this.list.pin(nickname, on);
      // (The files read stay: only the order is another)
      this.libraries = this.list.listed(this.d.project);
      this.tree.set(this.libraries);
      this.d.status(on ? `Pinned ${nickname}. It stays at the top of your lists.` : `Unpinned ${nickname}.`);
    } catch (e) {
      this.d.status(`Couldn't ${on ? "pin" : "unpin"} ${nickname}: ${(e as Error).message}`);
    }
  }

  /** The first part to show: @a name of the library @a nickname, or the first there is. */
  async start(nickname: string | null, name: string | null): Promise<{ rows: Row[]; board: number; found: boolean }> {
    await this.refresh();
    const library = this.libraries.find((l) => l.nickname === nickname);
    const parts = library ? this.partsOf(library) : [];
    const asked = parts.find((p) => p.name === name) ?? (name === null ? parts[0] : undefined);
    const first = this.libraries.find((l) => l.count);
    const part = asked ?? parts[0] ?? (first && this.partsOf(first)[0]);
    if (!part) throw new Error("There are no libraries to show.");
    this.tree.reveal(part);
    const opened = await this.open(part);
    this.part = part;
    return { ...opened!, found: nickname === null || !!asked };
  }

  /** Where the part shown is. */
  get at(): LibraryAt | null {
    return this.part?.library.at ?? null;
  }

  private pick(part: BrowsedPart) {
    this.wanted = part;
    this.showing ??= this.show().finally(() => (this.showing = null));
  }

  /** (Going down the list with a key held: the parts passed by while one opens are never opened) */
  private async show() {
    while (this.wanted) {
      const part = this.wanted;
      this.wanted = null;
      try {
        const opened = await this.open(part);
        this.part = part;
        await this.onShow({ part, opened });
      } catch (e) {
        this.key = "";
        this.d.status(`${part.library.nickname}:${part.name}: ${(e as Error).message}`);
      }
    }
  }

  /** (The browser tests) Once the last part picked is on the canvas. */
  async settled() {
    while (this.showing) await this.showing;
  }

  private async open(part: BrowsedPart) {
    const { key, files, folder } = await this.source(part);
    if (key === this.key) return null;
    this.key = "";
    const opened = await this.d.page.open({ kicad: { files, folder } });
    this.key = key;
    return opened;
  }

  private async source({ library, name }: BrowsedPart): Promise<Source> {
    const { nickname } = library;
    let read = this.files.get(nickname);
    if (read) this.files.delete(nickname);
    else {
      read = this.read(library);
      read.catch(() => this.files.delete(nickname));
    }
    this.files.set(nickname, read);
    for (const old of [...this.files.keys()].slice(0, -KEPT)) this.files.delete(old);
    const all = await read;
    if ("all" in all) return { key: nickname, ...all.all };
    const symbols = this.d.page.pages === "symbols";
    const files: Record<string, string> = {};
    for (let next: string | undefined = name; next; ) {
      const text: string | undefined = all.parts.get(next);
      if (text === undefined) throw new Error(next === name ? "it isn't in the library's files" : `${next}, which it is derived from, isn't in the library`);
      const file = `${next.replaceAll("/", "{slash}")}.${symbols ? "kicad_sym" : "kicad_mod"}`;
      if (files[file]) break;
      files[file] = text;
      next = symbols ? /\(extends "((?:[^"\\]|\\.)*)"\s*\)/.exec(text)?.[1].replaceAll("{slash}", "/") : undefined;
    }
    return { key: `${nickname}:${name}`, files, folder: true };
  }

  private async read({ at }: ListedLibrary): Promise<LibraryFiles> {
    const symbols = this.d.page.pages === "symbols";
    if (!at) throw new Error("its library can't be read here");
    if ("kicad" in at) {
      const { symbols: s, footprints: f } = await kicadLibrary<{ symbols?: Record<string, string>; footprints?: Record<string, string> }>(symbols ? "symlib" : "fplib", this.d.page.kind.noun, at.kicad);
      return { parts: new Map(Object.entries(s ?? f ?? {}).map(([n, text]) => [n.replaceAll("{slash}", "/"), text])) };
    }
    const files =
      "project" in at
        ? (await api<{ files: { path: string; text: string }[] }>(`/api/projects/${encodeURIComponent(at.project)}/library/files?path=${encodeURIComponent(at.path)}`)).files
        : await PageLibraries.of(this.d.client).owned("org" in at ? "org" : "user")!.read(at.path);
    const one = files.find((f) => f.path === at.path);
    if (one) return { all: { files: { [fileName(one.path)]: one.text }, folder: false } };
    return { parts: new Map(files.filter((f) => f.path.startsWith(`${at.path}/`)).map((f) => [partName(fileName(f.path)), f.text])) };
  }
}
