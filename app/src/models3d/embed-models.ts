// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Embed 3D Models (pcbnew's Tools menu; here the ⋯ menu): the board keeps a copy of every 3D model that its footprints
// name, so that it looks the same where the libraries or the project's files aren't. The page fetches the files, and the
// core (core-harness/src/bulk_edit.h) embeds them and has the footprints use them: one op group and one undo step.

import { formatBytes } from "../bytes";
import { BulkDialog, el, items, type BulkEditDeps } from "../collab/bulk-edit-dialogs";
import { base64Of } from "../collab/image-file";
import { fetchModelFile, isVrml, withExtension, type FetchedModel } from "../view3d/model-file";
import { modelSource, sentence, type ModelPlace } from "../view3d/model-source";

/** How many files are fetched at a time. */
const AT_ONCE = 6;
/** More than this can't be sent as one edit. */
const MOST = 200e6;

type ModelFile = Exclude<FetchedModel, { problem: string }>;
/** A model that footprints name, and its files: a project's VRML model has its STEP file with it, for Export 3D. */
interface Ready {
  file: string;
  footprints: string[];
  parts: ModelFile[];
}

export class EmbedModelsDialog extends BulkDialog {
  private readonly missing = el("ul", "bulk-missing");
  private readonly missingNote = el("p", "dlg-note", "These can't be embedded, so their footprints stay as they are:");
  private ready: Ready[] = [];
  private fetching = new AbortController();

  constructor(
    deps: BulkEditDeps,
    private readonly place: () => ModelPlace,
  ) {
    super("embed-models", "Embed 3D Models", deps, "embedModels");
    this.shell.dialog.addEventListener("close", () => {
      this.fetching.abort();
      this.ready = [];
    });
  }

  protected controls() {
    this.missing.replaceChildren();
    this.missing.hidden = this.missingNote.hidden = true;
    return [
      el("p", "dlg-note", "Keeps a copy of every 3D model in the board file, so the board looks the same in 3D wherever it's opened, even without the libraries."),
      this.missingNote,
      this.missing,
    ];
  }

  protected async count() {
    this.fetching.abort();
    const { signal } = (this.fetching = new AbortController());
    this.ready = [];
    const { models = [] } = await this.deps.client.request("sharedcopper.edit.v1.EmbedModels", { dryRun: true });
    const ready: Ready[] = [];
    const missing: { file: string; why: string }[] = [];
    const queue = [...models];
    let done = 0;
    const say = () => {
      if (!signal.aborted) this.note.textContent = `Getting the models… ${done} of ${models.length}`;
    };
    if (models.length) say();
    await Promise.all(
      Array.from({ length: AT_ONCE }, async () => {
        for (let next = queue.shift(); next && !signal.aborted; next = queue.shift()) {
          const got = await this.get(next.file, signal);
          if (Array.isArray(got)) ready.push({ ...next, parts: got });
          else missing.push({ file: next.file, why: got.problem });
          done++;
          say();
        }
      }),
    );
    return () => {
      if (signal.aborted) return;
      this.ready = ready;
      const files = new Map(ready.flatMap((m) => m.parts).map((p) => [`${p.name} ${p.data.length}`, p.data.length]));
      const size = [...files.values()].reduce((a, b) => a + b, 0);
      const footprints = new Set(ready.flatMap((m) => m.footprints)).size;
      this.note.textContent = !models.length
        ? "There are no 3D models left to embed."
        : size > MOST
          ? `These models are ${formatBytes(size)}, too large to embed together. Embed the ones you need with 3D Models… on their footprints.`
          : ready.length
            ? `${items(files.size, "model file")} (${formatBytes(size)}) will be embedded, for ${items(footprints, "footprint")}.`
            : "";
      this.shell.ok.disabled = !ready.length || size > MOST;
      this.missing.replaceChildren(
        ...missing
          .sort((a, b) => a.file.localeCompare(b.file))
          .map(({ file, why }) => {
            const li = el("li", "");
            li.append(el("span", "bulk-missing-file", file.split(/[/\\]/).pop()), el("span", "dlg-note", sentence(why)));
            return li;
          }),
      );
      this.missing.hidden = this.missingNote.hidden = !missing.length;
    };
  }

  /** The files of the model that footprints name @a file, or why there are none. */
  private async get(file: string, signal: AbortSignal): Promise<ModelFile[] | { problem: string }> {
    const source = modelSource(file, this.place());
    if ("problem" in source) return source;
    const got = await fetchModelFile(source.url, signal);
    if ("problem" in got) return got;
    if (source.library || !isVrml(got.name)) return [got];
    for (const ext of [".step", ".stp"]) {
      const step = await fetchModelFile(withExtension(source.url, ext), signal);
      if (!("problem" in step)) return [got, step];
    }
    return [got];
  }

  protected submit() {
    return this.edit(
      async () => {
        const models = await Promise.all(
          this.ready.map(async ({ file, parts }) => ({ file, parts: await Promise.all(parts.map(async (p) => ({ name: p.name, data: await base64Of(new Blob([p.data])) }))) })),
        );
        return this.deps.client.request("sharedcopper.edit.v1.EmbedModels", { models });
      },
      (n) => `Embedded the 3D models of ${items(n, "footprint")}.`,
    );
  }
}
