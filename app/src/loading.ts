// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the editor's page shows while it opens a project or board (plans/loading-page.md): its latest picture
// (thumbnail.ts), what's known about it as the server's records arrive, and a progress bar. The bar's steps are the
// page's real ones; the core's download, most of a first visit, moves it by bytes.

import "./loading.css";
import { formatBytes } from "./bytes";
import { h, time } from "./pages/ui";
import type { DownloadProgress } from "./protocol";
import { thumbnailPicture } from "./thumbnail";

/** What a page opens. */
export type LoadingDocument = "project" | "board" | "library" | "drawing sheet" | "files";

/** The steps, each with its share of the bar (they overlap: the document is asked for while the core downloads). */
export const STEPS = { download: 60, start: 10, receive: 10, open: 15, draw: 5 } as const;
export type Step = keyof typeof STEPS;
const ORDER = Object.keys(STEPS) as Step[];

/** How far the page is: the steps done, and the download under way. */
export class LoadProgress {
  private readonly done = new Set<Step>();
  private bytes: DownloadProgress = { received: 0, total: null };

  constructor(public what: LoadingDocument) {}

  download(p: DownloadProgress) {
    this.bytes = p;
  }

  /** @a step is over, and those it can't have ended without. */
  finish(step: Step) {
    const before: Record<Step, Step[]> = { download: [], start: ["download"], receive: [], open: ["start", "receive"], draw: ["open"] };
    for (const s of before[step]) this.finish(s);
    this.done.add(step);
  }

  /** 0 to 100. */
  get percent() {
    const { received, total } = this.bytes;
    const downloading = this.done.has("download") || !total ? 0 : STEPS.download * Math.min(1, received / total);
    return ORDER.reduce((sum, s) => sum + (this.done.has(s) ? STEPS[s] : 0), downloading);
  }

  /** The first step still to finish: what the page waits for. */
  get text() {
    const { received, total } = this.bytes;
    switch (ORDER.find((s) => !this.done.has(s))) {
      case "download":
        if (!received) return "Downloading KiCad";
        return total ? `Downloading KiCad: ${formatBytes(received)} of ${formatBytes(total)}` : `Downloading KiCad: ${formatBytes(received)}`;
      case "start":
        return "Starting KiCad";
      case "receive":
        return `Getting the ${this.what}`;
      case "open":
        return `Opening the ${this.what}`;
      default:
        return `Drawing the ${this.what}`;
    }
  }
}

/** What the page knows about its document; each record adds to it. */
export interface LoadingDetails {
  name?: string;
  description?: string | null;
  /** What it has: "3 sheets", "212 symbols", "PCB". */
  parts?: string[];
  createdAt?: number;
  uploadedBy?: string;
  /** ms since the epoch, null: never edited. */
  lastChange?: number | null;
  /** The KiCad release that wrote its files. */
  generatorVersion?: string | null;
  /** Who has it open now. */
  clients?: { name: string; color: string }[];
}

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

/** A project's parts, from its record. */
export function projectParts(p: { sheets: { symbols: number }[]; board: string | null }): string[] {
  return [
    plural(p.sheets.length, "sheet"),
    plural(
      p.sheets.reduce((n, s) => n + s.symbols, 0),
      "symbol",
    ),
    ...(p.board ? ["PCB"] : []),
  ];
}

/** Who has it open: three names at most, the rest counted. */
export function openNow(clients: { name: string }[]): string {
  const names = [...new Set(clients.map((c) => c.name))];
  const rest = names.length - 2;
  return `Open now: ${new Intl.ListFormat("en", { type: "conjunction" }).format(rest > 1 ? [...names.slice(0, 2), `${rest} others`] : names)}`;
}

export class LoadingScreen {
  private readonly progress: LoadProgress;
  private known: LoadingDetails = {};
  private readonly gone = new AbortController();
  private readonly picture = h("div", { className: "loading-picture", "aria-hidden": "true", hidden: true });
  private readonly name = h("h1", { className: "loading-name", hidden: true });
  private readonly about = h("div", { className: "loading-about" });
  private readonly fill = h("div", { className: "loading-fill" });
  private readonly bar = h("div", { className: "loading-bar", role: "progressbar", "aria-label": "Loading", "aria-valuemin": "0", "aria-valuemax": "100" }, this.fill);
  private readonly step = h("p", { className: "loading-step", "aria-hidden": "true" });
  private readonly el = h("div", { className: "loading" }, this.picture, this.name, this.about, this.bar, this.step);

  /** Shown in @a host, in place of @a text (the stage's own words, back when it fails). */
  constructor(
    host: HTMLElement,
    private readonly text: HTMLElement,
    what: LoadingDocument,
  ) {
    this.progress = new LoadProgress(what);
    text.hidden = true;
    host.append(this.el);
    this.showProgress();
  }

  /** What the page turns out to open (a repo's page may be either). */
  opens(what: LoadingDocument) {
    this.progress.what = what;
    this.showProgress();
  }

  download(p: DownloadProgress) {
    this.progress.download(p);
    this.showProgress();
  }

  finish(step: Step) {
    this.progress.finish(step);
    if (step === "draw") this.close();
    else this.showProgress();
  }

  details(d: LoadingDetails) {
    this.known = { ...this.known, ...d };
    const { name, description, parts, createdAt, uploadedBy, lastChange, generatorVersion, clients } = this.known;
    this.name.textContent = name ?? "";
    this.name.hidden = !name;
    if (name) this.bar.setAttribute("aria-label", `Loading ${name}`);
    const by = uploadedBy ? ` by ${uploadedBy}` : "";
    const line = (items: (Node | string | null | undefined)[]) => {
      const shown = items.filter((i) => !!i) as (Node | string)[];
      return shown.length ? h("p", { className: "loading-line" }, ...shown.map((i) => h("span", {}, i))) : null;
    };
    this.about.replaceChildren(
      ...[
        description ? h("p", { className: "loading-description", text: description }) : null,
        line([...(parts ?? []), generatorVersion ? `KiCad ${generatorVersion}` : null]),
        line([lastChange ? h("span", {}, "Changed ", time(lastChange)) : createdAt ? h("span", {}, "Added ", time(createdAt), by) : null]),
        clients?.length ? line([openNow(clients)]) : null,
      ].filter((e) => !!e),
    );
  }

  /** The project's thumbnail (its GET .../thumbnail), in a frame held for it until there turns out to be none. */
  async thumbnail(url: string) {
    this.picture.hidden = false;
    const src = await thumbnailPicture(url, () => (this.picture.textContent = "Generating preview"), this.gone.signal);
    if (this.gone.signal.aborted) return;
    this.picture.replaceChildren();
    this.picture.hidden = !src;
    if (src) this.picture.append(h("img", { src, alt: "" }));
  }

  /** The document is on screen, or it won't be (the stage's text says why). */
  close() {
    if (this.gone.signal.aborted) return;
    this.gone.abort();
    this.el.remove();
    this.text.hidden = false;
  }

  private showProgress() {
    const { percent, text } = this.progress;
    this.fill.style.width = `${percent}%`;
    this.step.textContent = text;
    this.bar.setAttribute("aria-valuenow", String(Math.round(percent)));
    this.bar.setAttribute("aria-valuetext", text);
  }
}
