// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Choose a 3D model for a footprint: KiCad's whole 3D model library and the project's own model files, searched as the
// footprint chooser searches, with the model picked shown on the footprint.

import { DialogShell } from "../collab/dialog-shell";
import { LISTED, PartList, type ListedPart } from "../collab/part-list";
import { isModelFile } from "../project-files";
import { api, h } from "../pages/ui";
import type { FpBody, FpModel } from "../protocol";
import { nameQuery, searchModels } from "./model-search";
import type { FootprintPreview } from "./preview";

export interface ModelChoice extends ListedPart {
  /** As a footprint names it. */
  file: string;
}

export interface ModelChooserOptions {
  project: string | null;
  /** The footprint's name, which its model often has too. */
  footprint: string;
  /** The file there is now ("": none). */
  current: string;
  preview(): Promise<FootprintPreview>;
  /** The footprint's models with @a file as the one being chosen (null: without it). */
  models(file: string | null): FpModel[];
  body: FpBody | null;
}

const LIBRARY_VAR = "${KICAD10_3DMODEL_DIR}";

/** What the server has of KiCad's library; asked for once, and again after it failed. */
let library: Promise<ModelChoice[]> | null = null;

function kicadModels() {
  library ??= api<{ models: Record<string, string[]> }>("/api/models3d").then(
    ({ models }) =>
      Object.entries(models).flatMap(([lib, names]) => names.map((n): ModelChoice => ({ lib, name: n.replace(/\.[^.]+$/, ""), descr: "", scope: "official", file: `${LIBRARY_VAR}/${lib}.3dshapes/${n}` }))),
    (e: unknown) => {
      library = null;
      throw e;
    },
  );
  return library;
}

async function projectModels(project: string | null): Promise<ModelChoice[]> {
  if (!project) return [];
  const { files } = await api<{ files: { path: string }[] }>(`/api/projects/${encodeURIComponent(project)}`);
  return files
    .filter((f) => isModelFile(f.path))
    .map(({ path }) => {
      const at = path.lastIndexOf("/");
      return { lib: at < 0 ? "Project" : path.slice(0, at), name: path.slice(at + 1), descr: "", scope: "project", file: `\${KIPRJMOD}/${path}` };
    });
}

/** The file chosen, or null. */
export async function chooseModel(opts: ModelChooserOptions): Promise<string | null> {
  let models: ModelChoice[] = [];
  let failed: string | null = null;
  let loading = true;
  let preview: FootprintPreview | null = null;
  let chosen: string | null = null;
  const about = h("div", { className: "fp-info mono" });
  const side = h("div", { className: "model-side" }, about);
  const list: PartList<ModelChoice> = new PartList<ModelChoice>({
    searchId: "model-search",
    listId: "model-list",
    label: "3D models",
    find: (query) => searchModels(models, query, LISTED),
    total: () => models.length,
    onPick: (m) => {
      about.textContent = m?.file ?? "";
      shell.ok.disabled = !m;
      preview?.show(opts.models(m?.file ?? null), opts.body);
    },
    onChoose: () => shell.form.requestSubmit(),
  });
  const shell: DialogShell = new DialogShell("choose-model", "Choose 3D Model", "Choose", async () => {
    list.settle();
    chosen = list.picked?.file ?? null;
    return !!chosen;
  });
  list.search.placeholder = "Search by name or library";
  list.empty = () => {
    if (failed) return [h("p", { text: failed }), h("button", { type: "button", text: "Try Again", onclick: () => void load() })];
    return [h("p", { text: loading ? "Loading the list of models…" : "No matching models. Try fewer or different words." })];
  };
  shell.dialog.classList.add("model-chooser");
  shell.dialog.querySelector(".dialog-head")!.append(list.count);
  shell.body.append(h("div", { className: "fp-head" }, list.search), h("div", { className: "fp-body" }, list.list, side));
  shell.cancel.before(
    h("span", { className: "fp-license" }, "KiCad’s 3D models: ", h("a", { href: "https://www.kicad.org/libraries/license/", target: "_blank", rel: "noopener", text: "CC-BY-SA 4.0 with the KiCad libraries exception" })),
  );

  const load = async () => {
    failed = null;
    loading = true;
    list.fill();
    const [own, kicad] = await Promise.allSettled([projectModels(opts.project), kicadModels()]);
    models = [own, kicad].flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    loading = false;
    if (kicad.status === "rejected") failed = (kicad.reason as Error).message;
    // (What was typed meanwhile stays)
    if (!list.search.value) {
      list.search.value = models.find((m) => m.file === opts.current)?.name ?? nameQuery(models, opts.footprint);
      list.search.select();
    }
    list.fill();
    list.pick((m) => m.file === opts.current);
  };
  shell.open();
  list.search.focus();
  void load();
  opts.preview().then(
    (p) => {
      if (!shell.dialog.open) return p.dispose();
      preview = p;
      side.prepend(p.el);
      p.show(opts.models(list.picked?.file ?? null), opts.body);
    },
    (e: unknown) => side.prepend(h("p", { className: "dlg-note", text: `The 3D preview didn't load: ${(e as Error).message}` })),
  );
  await shell.closed();
  (preview as FootprintPreview | null)?.dispose();
  shell.dialog.remove();
  return chosen;
}
