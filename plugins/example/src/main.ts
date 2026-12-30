// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An example of a plugin (docs/guide/writing-plugins.md): it finds the tracks that are thinner than a width, selects them,
// and widens them as one edit.

import { bar, button, LENGTH, number, plugin, text, type App, type Panel } from "@sharedcopper/plugin";
import { board, distance, Track, type Board } from "@sharedcopper/plugin/design";

/** In meters, as LENGTH's units are. */
let width = 0.2e-3;
let found: Awaited<ReturnType<typeof thin>> = [];
let said = "";

const nanometers = () => Math.round(width * 1e9);
const thin = async (b: Board) => (await b.items(Track)).filter((t) => (t.width?.valueNm ?? 0n) < BigInt(nanometers()));

/** Look again, and show how many there are. */
async function look(b: Board, panel: Panel) {
  found = await thin(b);
  said = found.length === 1 ? "1 track is thinner." : `${found.length} tracks are thinner.`;
  panel.update();
}

plugin({
  // The name of the action in plugin.json
  async thin(app: App) {
    const b = await board();
    if (!b) throw new Error("Open a board first");
    const panel = app.panel(
      "thin",
      "Thin Tracks",
      () => [
        number({
          label: "Thinner than",
          value: width,
          units: LENGTH,
          onChange(v) {
            if (!v) return;
            width = v;
            void look(b, panel);
          },
        }),
        text(said),
        bar([
          button({ label: "Select", disabled: !found.length, onPress: () => void b.select(found) }),
          button({
            label: "Widen",
            primary: true,
            disabled: !found.length,
            onPress: () => void b.edit("Widen thin tracks", () => b.update(found.map((t) => ({ ...t, width: distance(nanometers()) })))).then(() => look(b, panel)),
          }),
        ]),
      ],
      { onClose: () => stop() },
    );
    const stop = b.onChange(() => void look(b, panel));
    await look(b, panel);
  },
});
