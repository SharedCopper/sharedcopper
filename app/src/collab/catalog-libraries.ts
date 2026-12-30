// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The libraries in KiCad's catalog (server/src/catalog.ts), in the Manage Libraries dialog: the packages, and what is in
// one, to choose from. A package's zip is unpacked here, and what was chosen goes the way of uploaded files
// (library-tables-dialog.ts). KiCad calls the libraries from its catalog PCM_<name>, and their symbols name their
// footprints so: they're called that here too.

import { formatBytes } from "../bytes";
import type { CatalogPackage } from "../catalog-types";
import { unzip } from "../unzip";
import { Switch } from "./controls";

type Bytes = Uint8Array<ArrayBuffer>;
export type CatalogKind = "symbol" | "footprint";

/** A library of a package, as files: "PCM_Parts.kicad_sym", or "PCM_Parts.pretty/...". */
export interface CatalogLibrary {
  kind: CatalogKind;
  name: string;
  files: Map<string, Bytes>;
  /** What its row says of it. */
  descr: string;
}

/** The most a package's libraries may have unpacked (the largest today has 141 MB). */
const MAX_UNPACKED = 300_000_000;
/** Up to here, all of a package's libraries are chosen to begin with. */
const ALL_CHOSEN = 5_000_000;
/** From here it says that everyone's pages load them. */
const LARGE = 10_000_000;

const KINDS: [CatalogKind, string][] = [
  ["symbol", "Symbol Libraries"],
  ["footprint", "Footprint Libraries"],
];

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};

const button = (text: string, run: () => void, cls = "") => {
  const b = el("button", cls, text);
  b.type = "button";
  b.addEventListener("click", run);
  return b;
};

const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : one.replace(/y$/, "ie") + "s"}`;
const sizeOf = (l: CatalogLibrary) => [...l.files.values()].reduce((n, d) => n + d.length, 0);

/** The libraries in @a files, a package's. */
export function librariesIn(files: { name: string; data: Bytes }[], descr: string): CatalogLibrary[] {
  const out = new Map<string, CatalogLibrary>();
  for (const { name, data } of files) {
    const sym = /^symbols\/([^/]+\.kicad_sym)$/.exec(name);
    const mod = /^footprints\/([^/]+\.pretty)\/([^/]+\.kicad_mod)$/.exec(name);
    if (!sym && !mod) continue;
    const library = `PCM_${(sym ?? mod)![1]}`;
    let l = out.get(library);
    if (!l) out.set(library, (l = { kind: sym ? "symbol" : "footprint", name: library, files: new Map(), descr }));
    l.files.set(mod ? `${library}/${mod[2]}` : library, data);
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, "en"));
}

const TITLE = "Libraries in KiCad's Catalog";
const OFFLINE = "The server can't be reached. Check your connection and try again.";
/** A request to this server. (The browser's own words for one that failed say nothing to a person.) */
const ask = (url: string, signal?: AbortSignal) =>
  fetch(url, { signal }).catch((e: unknown) => {
    throw signal?.aborted ? e : new Error(OFFLINE);
  });
/** Why the server refused. */
const refusal = async (r: Response, or: string) => new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? or);

export class CatalogLibraries {
  readonly el = el("section", "lib-catalog");
  private packages: CatalogPackage[] | null = null;
  private query = "";
  /** What the last package has, by its SHA-256: a look back costs no second download. */
  private last: { sha256: string; libraries: CatalogLibrary[] } | null = null;
  private loading: AbortController | null = null;

  constructor(
    private readonly kind: CatalogKind,
    private readonly o: {
      /** The table's name: "This Project". */
      table(): string;
      /** Whether the table has a library already. */
      has(l: CatalogLibrary): boolean;
      add(libraries: CatalogLibrary[]): Promise<void>;
      /** Back to the table. */
      back(): void;
    },
  ) {
    this.el.setAttribute("aria-label", "KiCad's catalog");
  }

  async open() {
    this.query = "";
    this.head(TITLE, () => this.o.back());
    if (this.packages) return this.list();
    this.el.append(el("p", "dlg-note", "Loading…"));
    try {
      const r = await ask("/api/catalog/libraries");
      if (r.status === 404) {
        this.head(TITLE, () => this.o.back());
        this.el.append(el("p", "dlg-note", "KiCad's catalog is turned off on this server. Add libraries from files instead."));
        return;
      }
      if (!r.ok) throw await refusal(r, "KiCad's catalog can't be reached. Try again in a few minutes.");
      this.packages = ((await r.json()) as { packages: CatalogPackage[] }).packages;
      this.list();
    } catch (e) {
      this.head(TITLE, () => this.o.back());
      this.el.append(el("p", "dlg-note update-warning", (e as Error).message), button("Try Again", () => void this.open()));
    }
  }

  /** What isn't finished is dropped. */
  stop() {
    this.loading?.abort();
    this.loading = null;
  }

  private head(title: string, back: () => void) {
    const h = el("h4", "", title);
    h.tabIndex = -1;
    const bar = el("div", "lib-bar");
    bar.append(button("Back", back), h);
    this.el.replaceChildren(bar);
    h.focus();
  }

  private list() {
    this.head(TITLE, () => this.o.back());
    const search = el("input");
    search.type = "search";
    search.placeholder = "Filter packages";
    search.setAttribute("aria-label", "Filter packages");
    search.value = this.query;
    const rows = el("ul", "lib-catalog-list");
    const fill = () => {
      this.query = search.value;
      const words = this.query.toLowerCase().split(/\s+/).filter(Boolean);
      const all = this.packages!.filter((p) => words.every((w) => `${p.name} ${p.description} ${p.author}`.toLowerCase().includes(w)));
      rows.replaceChildren(
        ...all.map((p) => {
          const li = el("li");
          const b = button("", () => void this.show(p), "lib-package");
          b.append(el("b", "", p.name), el("span", "lib-package-about", p.description), el("span", "lib-package-by", this.by(p)));
          li.append(b);
          return li;
        }),
      );
      if (!all.length) rows.append(el("li", "dlg-note", "No package matches."));
    };
    search.addEventListener("input", fill);
    fill();
    this.el.append(search, rows);
  }

  private by(p: CatalogPackage) {
    return [p.author, p.license, p.version, `${formatBytes(p.bytes)} download`].filter(Boolean).join(" · ");
  }

  private async show(p: CatalogPackage) {
    this.head(p.name, () => (this.stop(), this.list()));
    const about = el("p", "dlg-note", p.description);
    const by = el("p", "dlg-note", this.by(p));
    if (p.url) {
      const a = el("a", "", "Homepage");
      Object.assign(a, { href: p.url, target: "_blank", rel: "noopener noreferrer" });
      by.append(" · ", a);
    }
    const state = el("p", "dlg-note");
    state.setAttribute("role", "status");
    this.el.append(about, by, state);
    if (this.last?.sha256 !== p.sha256) {
      const loading = (this.loading = new AbortController());
      try {
        const files = await this.download(p, loading.signal, (text) => (state.textContent = text));
        this.last = { sha256: p.sha256, libraries: librariesIn(files, `${p.name} ${p.version}`) };
      } catch (e) {
        if (loading.signal.aborted) return;
        state.textContent = (e as Error).message;
        state.classList.add("update-warning");
        this.el.append(button("Try Again", () => void this.show(p)));
        return;
      }
      if (loading.signal.aborted) return;
    }
    state.remove();
    this.choose(this.last!.libraries);
  }

  private async download(p: CatalogPackage, signal: AbortSignal, say: (text: string) => void) {
    say("Downloading…");
    const r = await ask(`/api/catalog/packages/${encodeURIComponent(p.identifier)}/${p.sha256}`, signal);
    if (!r.ok || !r.body) throw await refusal(r, `Couldn't download ${p.name}. Try again later.`);
    const total = Number(r.headers.get("content-length")) || p.bytes;
    const parts: Bytes[] = [];
    let n = 0;
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      n += value.length;
      if (total > 1_000_000) say(`Downloading… ${formatBytes(n)} of ${formatBytes(total)}`);
    }
    say("Unpacking…");
    const zip = new Uint8Array(await new Blob(parts).arrayBuffer());
    // (Its 3D models can be many times as large as the rest)
    return unzip(zip, MAX_UNPACKED, `${p.name} is too large to unpack here. Download it from its homepage, and add the libraries you need from files.`, (name) => /^(symbols|footprints)\//.test(name));
  }

  private choose(all: CatalogLibrary[]) {
    if (!all.length) {
      this.el.append(el("p", "dlg-note", "This package has no symbol or footprint libraries."));
      return;
    }
    const total = all.reduce((n, l) => n + sizeOf(l), 0);
    const chosen = new Set(total <= ALL_CHOSEN ? all.filter((l) => !this.o.has(l)) : []);
    const switches = new Map<CatalogLibrary, Switch>();
    const note = el("p", "dlg-note");
    const add = button("", () => void this.take(all.filter((l) => chosen.has(l)), add), "primary-btn");
    const sections: { some: CatalogLibrary[]; every: HTMLButtonElement }[] = [];
    const changed = () => {
      const bytes = [...chosen].reduce((n, l) => n + sizeOf(l), 0);
      add.textContent = `Add ${chosen.size ? plural(chosen.size, "Library") : "Libraries"} to ${this.o.table()}`;
      add.disabled = !chosen.size;
      note.textContent =
        bytes >= LARGE
          ? `These are ${formatBytes(bytes)}, and everyone who opens a project with them loads all of it. Choose only the ones you need.`
          : !chosen.size && total > ALL_CHOSEN
            ? `Choose the ones you need: all of them are ${formatBytes(total)}.`
            : "";
      for (const { some, every } of sections) every.textContent = some.every((l) => chosen.has(l)) ? "Clear All" : "Choose All";
    };
    // (The kind that the dialog is for comes first)
    for (const [kind, title] of [...KINDS].sort(([a], [b]) => Number(b === this.kind) - Number(a === this.kind))) {
      const some = all.filter((l) => l.kind === kind);
      if (!some.length) continue;
      const head = el("div", "lib-bar");
      const every = button("Choose All", () => {
        const on = !some.every((l) => chosen.has(l));
        for (const l of some) {
          chosen[on ? "add" : "delete"](l);
          switches.get(l)!.set(on);
        }
        changed();
      });
      sections.push({ some, every });
      head.append(el("h5", "", `${title} (${some.length})`), ...(some.length > 1 ? [every] : []));
      const rows = el("div", "lib-stock-list");
      for (const l of some) {
        const line = el("div", "lib-stock-row");
        line.dataset.library = l.name;
        const s = new Switch(l.name.replace(/\.[^.]+$/, ""), chosen.has(l), (on) => {
          chosen[on ? "add" : "delete"](l);
          changed();
        });
        switches.set(l, s);
        const what = [kind === "footprint" ? plural(l.files.size, "footprint") : "", formatBytes(sizeOf(l)), this.o.has(l) ? "already added" : ""];
        line.append(s.el, el("span", "lib-package-by", what.filter(Boolean).join(" · ")));
        rows.append(line);
      }
      this.el.append(head, rows);
    }
    changed();
    const end = el("div", "lib-bar");
    end.append(add, note);
    this.el.append(end);
  }

  private async take(libraries: CatalogLibrary[], add: HTMLButtonElement) {
    add.disabled = true;
    add.setAttribute("aria-busy", "true");
    add.textContent = "Checking…";
    await this.o.add(libraries);
  }
}
