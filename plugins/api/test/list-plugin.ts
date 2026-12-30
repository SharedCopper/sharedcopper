// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The plugin of app/test/plugin-list.mjs: it says what is in its package, uses the person's files and clipboard, and
// asks a host.

import { button, plugin, text, type App, type Panel, type Refused } from "@sharedcopper/plugin";

let said = "";
let panel: Panel | null = null;

const does = (what: () => Promise<string>) => () =>
  void what()
    .catch((e: Refused) => `${e.code}: ${e.message}`)
    .then((t) => {
      said = t;
      panel?.update();
    });

plugin({
  async hello(app: App) {
    const about = new TextDecoder().decode(await app.file("about.txt"));
    panel = app.panel("hello", "Hello", () => [
      text(about),
      text(said),
      button({
        label: "Open",
        onPress: does(async () => {
          const f = await app.open([".csv"]);
          return f ? `${f.name}: ${new TextDecoder().decode(f.data)}` : "none";
        }),
      }),
      button({ label: "Save", onPress: does(() => app.save("result.csv", "1,2").then(() => "saved")) }),
      // (A browser forgets a press after 5 s)
      button({ label: "Later", onPress: does(() => new Promise((r) => setTimeout(r, 6000)).then(() => app.save("late.csv", "1,2")).then(() => "saved late")) }),
      button({ label: "Bad name", onPress: does(() => app.save("../x.csv", "1,2").then(() => "saved")) }),
      button({ label: "Copy", onPress: does(() => app.copy("copied by a plugin").then(() => "copied")) }),
      button({
        label: "Price",
        onPress: does(async () => {
          const r = await app.fetch("https://other.example.com/price", { method: "POST", headers: { "content-type": "text/plain" }, body: "4.7k" });
          return `${r.ok} ${r.status} ${r.headers["content-type"]}: ${r.json<{ of: string }>().of}`;
        }),
      }),
    ]);
  },
});
