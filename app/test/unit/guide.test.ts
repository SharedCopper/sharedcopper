// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The user guide (docs/guide/*.md) as the app renders it at build time (app/guide-plugin.ts; plans/app-docs.md):
// GitHub's heading anchors, links rewritten to /docs/<page>, shortcuts.md's tables as the overlay's data, and the
// real guide's links between its pages all landing on a page and a heading that exist. Run: `bun test` in app/.

import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderGuidePage } from "../../guide-plugin";

const SHORTCUTS = `# Keyboard shortcuts

Intro.

## Everywhere

| Keys | Action |
|---|---|
| \`?\` | Show keyboard shortcuts |

## Board editor

### Tools

| Keys | Action |
|---|---|
| \`X\` | Route a track |
| \`Delete\` or \`Backspace\` | Delete the **selection** |
| \`Ctrl+Shift+L\` | Draw lines |
| \`\` \` \`\` | Highlight the net under the pointer |

## 3D view

| Keys | Action |
|---|---|
| \`F\` | Turn the board over |

## Schematic editor

| Keys | Action |
|---|---|
| \`W\` | Draw a wire |

## Symbol editor

| Keys | Action |
|---|---|
| \`P\` | Draw pins |

## Footprint editor

| Keys | Action |
|---|---|
| \`Ctrl+D\` | Duplicate |

## Drawing sheet editor

| Keys | Action |
|---|---|
| \`N\` | Next grid |

## Gerber viewer

| Keys | Action |
|---|---|
| \`Ctrl+O\` | Open files |
`;

test("headings get GitHub's anchors, unique within the page; the H1 is the title, not the body", () => {
  const p = renderGuidePage("# Board editor\n\nIntro.\n\n## Placement (M6)\n\n## Placement (M6)\n\n### `Ctrl+T`: Create Array…\n", "board-editor");
  expect(p.title).toBe("Board editor");
  expect(p.html).not.toContain("<h1");
  expect(p.html).toContain('<h2 id="placement-m6">');
  expect(p.html).toContain('<h2 id="placement-m6-1">');
  expect(p.html).toContain('<h3 id="ctrlt-create-array">');
});

test("links between guide pages go to /docs/<page>; operator docs to the repository; others as written", () => {
  const p = renderGuidePage(
    '# T\n\n[a](history.md#the-history-panel) [b](index.md) [c](../deploy.md#autoroute) [d](https://kicad.org "KiCad") [e](#here) [f](/settings)\n',
    "git",
  );
  expect(p.html).toContain('href="/docs/history#the-history-panel"');
  expect(p.html).toContain('href="/docs"');
  expect(p.html).toContain('href="https://github.com/sharedcopper/sharedcopper/blob/master/docs/deploy.md#autoroute" rel="noopener"');
  expect(p.html).toContain('href="https://kicad.org" rel="noopener"');
  expect(p.html).not.toContain("title=");
  expect(p.html).toContain('href="#here"');
  expect(p.html).toContain('href="/settings"');
});

test("a link the app can't serve, raw HTML, or a page without a title stops the build", () => {
  expect(() => renderGuidePage("# T\n\n[x](../../server/src/main.ts)\n", "x")).toThrow(/can't serve/);
  expect(() => renderGuidePage("# T\n\n<script>alert(1)</script>\n", "x")).toThrow(/raw HTML/);
  expect(() => renderGuidePage("Just text.\n", "x")).toThrow(/Title/);
});

test("shortcuts.md's tables become the overlay's sections, groups, keys, and plain-text actions", () => {
  const s = renderGuidePage(SHORTCUTS, "shortcuts").shortcuts!;
  expect(s.map((x) => x.name)).toEqual(["Everywhere", "Board editor", "3D view", "Schematic editor", "Symbol editor", "Footprint editor", "Drawing sheet editor", "Gerber viewer"]);
  expect(s[1].groups[0].name).toBe("Tools");
  expect(s[1].groups[0].rows).toEqual([
    { keys: ["X"], action: "Route a track" },
    { keys: ["Delete", "Backspace"], action: "Delete the selection" },
    { keys: ["Ctrl+Shift+L"], action: "Draw lines" },
    { keys: ["`"], action: "Highlight the net under the pointer" },
  ]);
  expect(s[2].groups[0].name).toBeUndefined();
  // only shortcuts.md carries them
  expect(renderGuidePage(SHORTCUTS, "board-editor").shortcuts).toBeUndefined();
});

test("a shortcuts.md out of its format stops the build", () => {
  expect(() => renderGuidePage(SHORTCUTS.replace("## Schematic editor", "## Schematic"), "shortcuts")).toThrow(/sections must be exactly/);
  expect(() => renderGuidePage(SHORTCUTS.replace("| Keys | Action |\n|---|---|\n| `W`", "| Key | Action |\n|---|---|\n| `W`"), "shortcuts")).toThrow(/Keys \| Action/);
  expect(() => renderGuidePage(SHORTCUTS.replace("| `W` |", "| W |"), "shortcuts")).toThrow(/backticks/);
});

test("the real guide renders, and every link between its pages lands on a page and a heading that exist", () => {
  const dir = join(import.meta.dir, "../../../docs/guide");
  const files = readdirSync(dir).filter((f) => f.endsWith(".md"));
  expect(files).toContain("index.md");
  expect(files).toContain("shortcuts.md");
  const pages = new Map(files.map((f) => [f.slice(0, -3), renderGuidePage(readFileSync(join(dir, f), "utf8"), f.slice(0, -3))]));
  const ids = new Map([...pages].map(([slug, p]) => [slug, new Set([...p.html.matchAll(/<h[1-6] id="([^"]+)"/g)].map((m) => m[1]))]));
  const broken: string[] = [];
  for (const [slug, p] of pages)
    for (const [, href] of p.html.matchAll(/href="(\/docs[^"]*|#[^"]*)"/g)) {
      const [path, frag] = href.split("#");
      const target = path === "" ? slug : path === "/docs" ? "index" : path.replace(/^\/docs\//, "");
      if (!pages.has(target) || (frag && !ids.get(target)!.has(frag))) broken.push(`${slug}: ${href}`);
    }
  expect(broken).toEqual([]);
});

test("every contextual help topic (src/help.ts) lands on a guide page and heading that exist", async () => {
  const { HELP } = await import("../../src/help");
  const dir = join(import.meta.dir, "../../../docs/guide");
  const missing: string[] = [];
  for (const [topic, target] of Object.entries(HELP)) {
    const [slug, frag] = target.split("#");
    let html: string;
    try {
      html = renderGuidePage(readFileSync(join(dir, `${slug}.md`), "utf8"), slug).html;
    } catch {
      missing.push(`${topic}: no page ${slug}`);
      continue;
    }
    if (frag && !html.includes(`id="${frag}"`)) missing.push(`${topic}: no heading #${frag} in ${slug}`);
  }
  expect(missing).toEqual([]);
});

test("the pages' own links into the guide (app/*.html) land on a page and heading that exist", () => {
  const dir = join(import.meta.dir, "../../../docs/guide");
  const app = join(import.meta.dir, "../..");
  const broken: string[] = [];
  for (const f of readdirSync(app).filter((f) => f.endsWith(".html")))
    for (const m of readFileSync(join(app, f), "utf8").matchAll(/href="\/docs(?:\/([a-z0-9-]+))?(?:#([^"]+))?"/g)) {
      const slug = m[1] ?? "index";
      let html = "";
      try {
        html = renderGuidePage(readFileSync(join(dir, `${slug}.md`), "utf8"), slug).html;
      } catch {
        broken.push(`${f}: /docs/${slug}`);
        continue;
      }
      if (m[2] && !html.includes(`id="${m[2]}"`)) broken.push(`${f}: /docs/${slug}#${m[2]}`);
    }
  expect(broken).toEqual([]);
});
