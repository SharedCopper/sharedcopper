// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The design blocks of a page (plans/roadmap-push.md, M12 e): the ones in the project's design block libraries, its
// organization's, and the user's own, as the core reads them (core-harness/src/design_blocks.h), and saving, renaming, and deleting them. A
// block is a folder of its library's: <library>.kicad_blocks/<block>.kicad_block/<block>.{kicad_sch,kicad_pcb,json}.
//
// Saving is one import of the project's files, or one save of the organization's or the user's, with the library's row in the table if the
// library is new. The dialogs are in design-block-dialogs.ts.

import type { CoreClient } from "../client";
import { PageLibraries, pathOf, ROOT, sha256Hex, TABLE_FILE, type LibrarySide } from "../libraries";
import type { DesignBlockCatalog, DesignBlockInfo, LibraryTableRow } from "../protocol";
import type { LibraryOwner, LibraryPlace } from "./library-picker";
import { LISTED, type ListedPart } from "./part-list";

type Bytes = Uint8Array<ArrayBuffer>;

export interface DesignBlock extends ListedPart {
  scope: LibrarySide;
  keywords: string;
  /** What it has. */
  sheet: boolean;
  layout: boolean;
  fields: [string, string][];
}

export interface DesignBlockDeps {
  core: CoreClient;
  /** The open project, or null: a board alone, where only the user's own libraries apply. */
  project: { id: string; readOnly(): boolean } | null;
  /** The user's name, for the project's history. */
  user(): string;
}

/** A part of a block, by its file's extension. */
const EXT = { sheet: "kicad_sch", layout: "kicad_pcb", info: "json" } as const;
export type BlockHalf = "sheet" | "layout";

const encode = (text: string) => new TextEncoder().encode(text) as Bytes;
const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");
const fileOf = (library: string, name: string, part: keyof typeof EXT) => `${library}/${name}.kicad_block/${name}.${EXT[part]}`;

/** Somebody else changed what a save is about, twice in a row. */
const BUSY = "The library table changed while this was being saved. Try again.";

export class DesignBlockLibrary {
  readonly libraries: PageLibraries;
  blocks: DesignBlock[] = [];
  readonly core: CoreClient;
  private libs: DesignBlockCatalog["libs"] = [];

  constructor(private readonly deps: DesignBlockDeps) {
    this.core = deps.core;
    this.libraries = PageLibraries.of(deps.core);
  }

  /** The libraries as they are now. What is wrong with them, in KiCad's words. */
  async refresh(): Promise<string[]> {
    await this.libraries.ready();
    const catalog = await this.deps.core.request("sharedcopper.libs.v1.DesignBlocks", {});
    if (!catalog.ok) throw new Error(`Design block libraries: ${catalog.error}`);
    this.libs = catalog.libs;
    this.blocks = catalog.libs.flatMap(({ nickname, scope, blocks }) =>
      blocks.map(([name, descr, keywords, sheet, layout, fields]): DesignBlock => ({ lib: nickname, name, descr, scope, keywords, sheet, layout, fields: Object.entries(fields) })),
    );
    return [...catalog.tableErrors, ...catalog.libs.flatMap((l) => l.error ?? [])];
  }

  /** The blocks matching every word of @a query (library:name, description, keywords), by library and name. */
  search(query: string): DesignBlock[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return this.blocks
      .filter((b) => {
        const text = `${b.lib}:${b.name} ${b.descr} ${b.keywords}`.toLowerCase();
        return words.every((w) => text.includes(w));
      })
      .slice(0, LISTED);
  }

  /** Whose libraries blocks can be saved in from here. */
  owners(): LibraryOwner[] {
    const { project } = this.deps;
    const { org, user } = this.libraries;
    return [
      ...(project && !project.readOnly() ? [{ id: "project", label: "This Project" }] : []),
      ...(org?.write ? [{ id: "org", label: org.name }] : []),
      ...(user.files ? [{ id: "user", label: "All My Projects" }] : []),
    ];
  }

  /** The libraries blocks can be saved in. */
  places(): LibraryPlace[] {
    const owners = new Set(this.owners().map((o) => o.id));
    return this.libs.flatMap(({ nickname, scope, uri }) => {
      const path = pathOf(scope, uri);
      return path && owners.has(scope) ? [{ owner: scope, name: nickname, path }] : [];
    });
  }

  /** Where @a block is, if it can be changed from here. */
  placeOf(block: { lib: string; scope?: string }): LibraryPlace | null {
    return this.places().find((p) => p.name === block.lib && (!block.scope || p.owner === block.scope)) ?? null;
  }

  /** The block @a name of the library at @a place, whatever case it's written in (a folder is one on every system). */
  at(place: LibraryPlace, name: string): DesignBlock | null {
    const lower = name.toLowerCase();
    return this.blocks.find((b) => b.lib === place.name && b.scope === place.owner && b.name.toLowerCase() === lower) ?? null;
  }

  /**
   * Save a block: @a text is the half made just now, into the library at @a to or a new one there. What the block of that
   * name has besides stays. Its reference then ("Library:Block" is what its groups are linked to).
   */
  async save(to: { owner: string; place: LibraryPlace | null; create: string }, info: DesignBlockInfo, half: BlockHalf, text: string) {
    const side = to.owner as LibrarySide;
    const files = new Map<string, Bytes>();
    const add = (library: string) => {
      files.set(fileOf(library, info.name, half), encode(text));
      files.set(fileOf(library, info.name, "info"), encode(meta));
    };
    const meta = await this.meta(info);
    if (to.place) {
      add(to.place.path);
      if (!(await this.write(side, files, [], {}))) throw new Error(BUSY);
      return { lib: to.place.name, name: info.name, path: to.place.path };
    }
    // A new library: with its row in the table, as the table is now (once more if it changed meanwhile)
    const path = `libs/${libraryFile(to.create)}`;
    add(path);
    for (let tries = 0; tries < 2; tries++) {
      const { text: table, sha, nickname } = await this.tableWith(side, path);
      files.set(TABLE_FILE.block, encode(table));
      if (await this.write(side, files, [], { [TABLE_FILE.block]: sha })) return { lib: nickname, name: info.name, path };
    }
    throw new Error(BUSY);
  }

  /** Change what @a block says about itself, its name included. */
  async describe(listed: DesignBlock, info: DesignBlockInfo) {
    const { place, block } = await this.now(listed);
    const files = new Map([[fileOf(place.path, info.name, "info"), encode(await this.meta(info))]]);
    const remove: string[] = [];
    if (info.name !== block.name) {
      for (const half of ["sheet", "layout"] as const) if (block[half]) files.set(fileOf(place.path, info.name, half), await this.read(place, fileOf(place.path, block.name, half)));
      remove.push(...this.filesOf(place, block));
    }
    if (!(await this.write(block.scope, files, remove, {}))) throw new Error(BUSY);
  }

  async remove(listed: DesignBlock) {
    const { place, block } = await this.now(listed);
    if (!(await this.write(block.scope, new Map(), this.filesOf(place, block), {}))) throw new Error(BUSY);
  }

  /** @a listed as it is now: someone may have given it its other half, which must come along. */
  private async now(listed: DesignBlock) {
    await this.refresh();
    const place = this.placeOf(listed);
    const block = place && this.at(place, listed.name);
    if (!block) throw new Error(`${listed.lib}:${listed.name} is no longer there.`);
    return { place, block };
  }

  /** (A folder without its .json is a block too) */
  private filesOf(place: LibraryPlace, block: DesignBlock) {
    const files = (["sheet", "layout"] as const).filter((half) => block[half]).map((half) => fileOf(place.path, block.name, half));
    return [...files, fileOf(place.path, block.name, "info")];
  }

  private async meta(info: DesignBlockInfo) {
    const r = await this.deps.core.request("sharedcopper.blocks.v1.Meta", info);
    if (!r.ok) throw new Error(r.error);
    return r.text!;
  }

  private async read(place: LibraryPlace, path: string): Promise<Bytes> {
    const missing = (status: number) => new Error(`${path}: HTTP ${status}`);
    if (place.owner === "project") {
      const res = await fetch(`/api/projects/${encodeURIComponent(this.deps.project!.id)}/files/${encodePath(path)}`);
      if (!res.ok) throw missing(res.status);
      return new Uint8Array(await res.arrayBuffer());
    }
    const [file] = await this.libraries.owned(place.owner as "org" | "user")!.read(path);
    if (!file) throw missing(404);
    return encode(file.text);
  }

  private write(side: LibrarySide, files: Map<string, Bytes>, remove: string[], expect: Record<string, string | null>) {
    return side === "project" ? this.libraries.saveProject(this.deps.project!.id, this.deps.user(), files, remove, expect) : this.libraries.saveOwned(side, files, remove, expect);
  }

  /** The table of @a side with a row for the library at @a path. */
  private async tableWith(side: LibrarySide, path: string) {
    const { core, project } = this.deps;
    let now: string | null = null;
    let sha: string | null = null;
    if (side === "project") {
      const res = await fetch(`/api/projects/${encodeURIComponent(project!.id)}/files/${TABLE_FILE.block}`);
      if (!res.ok && res.status !== 404) throw new Error(`${TABLE_FILE.block}: HTTP ${res.status}`);
      if (res.ok) {
        const data = await res.arrayBuffer();
        [now, sha] = [new TextDecoder().decode(data), await sha256Hex(data)];
      }
    } else {
      const owned = this.libraries.owned(side)!;
      await owned.refresh();
      now = owned.text.get(TABLE_FILE.block) ?? null;
      sha = owned.files?.get(TABLE_FILE.block) ?? null;
    }
    let rows: LibraryTableRow[] = [];
    if (now !== null) {
      const r = await core.request("sharedcopper.libs.v1.Read", { kind: "block", text: now });
      if (!r.ok || !r.rows) throw new Error(`The library table (${TABLE_FILE.block}) can't be read: ${r.error}`);
      rows = r.rows;
    }
    const added = await core.request("sharedcopper.libs.v1.RowFor", { kind: "block", uri: `${ROOT[side]}/${path}` });
    if (!added.ok) throw new Error(added.error);
    const { row } = added;
    // (A library with that name is there: its blocks must not be mixed with these)
    if (rows.some((r) => r.nickname.toLowerCase() === row.nickname.toLowerCase())) throw new LibraryTaken(row.nickname);
    const w = await core.request("sharedcopper.libs.v1.Write", { kind: "block", rows: [...rows, row] });
    if (!w.ok || w.text === undefined) throw new Error(`The library table (${TABLE_FILE.block}) can't be written: ${w.error}`);
    return { text: w.text, sha, nickname: row.nickname };
  }
}

/** The name asked for is another library's, or can't be a library's. */
export class LibraryTaken extends Error {
  constructor(name: string, why = `There is already a library named ${name}. Choose it in the list, or enter another name.`) {
    super(why);
  }
}

/** The folder of the library @a name (as server/src/library-parts.ts names a new one: a file's name on every system, and
 *  a nickname in "Library:Block"). */
function libraryFile(name: string) {
  if (/[\\/:*?"<>|\u0000-\u001f]/.test(name) || /^\.|\.$/.test(name) || name.length > 100)
    throw new LibraryTaken(name, 'A library\'s name can\'t start or end with a period, or have any of \\ / : * ? " < > | in it.');
  return `${name}.kicad_blocks`;
}
