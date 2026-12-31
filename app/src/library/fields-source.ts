// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A library in the fields table (fields/panel.ts): KiCad's Symbol Fields Table and Footprint Fields Table of the symbol and
// footprint editors (core-harness/src/lib_fields_table.h). KiCad keeps their presets with the user, so they are kept with
// their account (viewstate.ts, TABLES_VIEW_KEY), or in this browser while they are signed out.

import { currentAccount } from "../account";
import type { CoreClient } from "../client";
import type { CollabSession } from "../collab/session";
import { FieldsPanel, type FieldsSource } from "../fields/panel";
import type { LibraryPartKind } from "../protocol";
import { viewStateStore, type ViewStateKey } from "../viewstate";
import { TABLES_VIEW_KEY } from "../viewstate-keys";
import type { LibraryEditor, PartRow } from "./editor";

const viewKey = async (): Promise<ViewStateKey> => ({ user: (await currentAccount())?.id ?? "", board: TABLES_VIEW_KEY });

/** The user's own presets for tables of @a kind. */
class OwnPresets {
  private lists: unknown;

  constructor(
    private readonly client: CoreClient,
    private readonly kind: LibraryPartKind,
  ) {}

  private async load() {
    return (await (await viewStateStore()).load(await viewKey()).catch(() => null))?.fieldsPresets ?? {};
  }

  /** (Where they can't be read, KiCad's own are there.) */
  async get() {
    return (this.lists ??= (await this.load())[this.kind] ?? {});
  }

  async change(change: Record<string, unknown>) {
    const all = await this.load();
    const r = await this.client.request("sharedcopper.libfields.v1.SavePreset", { own: all[this.kind] ?? (await this.get()), change });
    if (!r.ok) return r;
    this.lists = r.own;
    (await viewStateStore()).save(await viewKey(), { fieldsPresets: { ...all, [this.kind]: r.own } });
    return r;
  }
}

export interface LibraryFieldsDeps {
  client: CoreClient;
  kind: LibraryPartKind;
  editor: LibraryEditor<PartRow>;
  /** null: a library to look at. */
  session: CollabSession | null;
  /** The library's name. */
  name: string;
  host: HTMLElement;
  button: HTMLButtonElement;
  /** Show all of the part. */
  fit(): void;
  status(text: string): void;
}

export function libraryFieldsPanel({ client, kind, editor, session, name, host, button, fit, status }: LibraryFieldsDeps): FieldsPanel {
  const presets = new OwnPresets(client, kind);
  const title = kind === "symbol" ? "Symbol Fields Table" : "Footprint Fields Table";
  const source: FieldsSource = {
    id: "lib-fields",
    title,
    help: "library-fields",
    item: kind,
    library: true,
    presetsFor: `for your own use, in every ${kind} library`,
    design: `library:${kind}`,
    current: () => (editor.current ? `/${editor.current.kiid}` : null),
    name: () => name,
    editable: () => editor.editable,
    scopes: () => [["all", "Whole Library"], ...(kind === "symbol" ? [["related", "Related Symbols Only"] as ["related", string]] : [])],
    scope: (of) => (of === "related" && editor.current ? { items: [editor.current.kiid] } : {}),
    variant: () => "",
    open: (request) => client.request("sharedcopper.libfields.v1.Open", { kind, ...request }),
    view: () => client.request("sharedcopper.libfields.v1.View", { kind }),
    do: (actions) => client.request("sharedcopper.libfields.v1.Do", { kind, do: actions }),
    apply: () => {
      if (!session) throw new Error("This library can't be edited here.");
      return session.edit(() => client.request("sharedcopper.libfields.v1.Apply", { kind }));
    },
    export: (format) => client.request("sharedcopper.libfields.v1.Export", { kind, format }),
    close: () => client.request("sharedcopper.libfields.v1.Close", { kind }),
    presets: async () => client.request("sharedcopper.libfields.v1.Presets", { kind, own: await presets.get() }),
    savePreset: (change) => presets.change(change),
    // (a part's key is its own ID)
    select: ([key]) => void editor.showPart(key.replace(/^\//, "")).catch((e) => status(String(e))),
    onMessage: status,
  };
  const panel = new FieldsPanel(source, host);
  button.textContent = title;
  button.hidden = false;
  button.addEventListener("click", () => {
    const opens = !panel.shown;
    void panel.show().catch((e) => status(String(e)));
    // (the wide column takes half the canvas: the part is fitted to what is left)
    if (opens) fit();
  });
  return panel;
}
