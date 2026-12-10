// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The user guide (docs/guide/*.md) as modules, rendered at build time (plans/app-docs.md): importing a guide page
// gives its title, its HTML (GitHub's heading anchors, links between pages rewritten to /docs/<page>), and, for
// shortcuts.md, its tables as data for the editors' keyboard shortcut overlay. A shortcuts.md that doesn't follow
// its format stops the build.

import { Marked, type Token, type Tokens } from "marked";
import type { Plugin } from "vite";
import type { GuidePage, ShortcutSection } from "./src/docs/types";

/** Where operator docs outside the guide (../deploy.md) are read: the repository on GitHub. */
const REPO_DOCS = "https://github.com/sharedcopper/sharedcopper/blob/master/docs/";
const SECTIONS = ["Everywhere", "Board editor", "Schematic editor"] as const;

const isGuidePage = (id: string) => /[\\/]docs[\\/]guide[\\/][a-z0-9-]+\.md$/.test(id);

/** A heading's anchor as GitHub makes it, unique within the page (@a seen counts the ones so far). */
function anchor(text: string, seen: Map<string, number>): string {
  const base = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, "")
    .replace(/ /g, "-");
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return n === 0 ? base : `${base}-${n}`;
}

/** Text without tags or entities (a heading's rendered HTML, for its anchor). */
const plain = (html: string) =>
  html
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

/** A link in a guide page, as the app serves it. */
function href(target: string, page: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/") || target.startsWith("#")) return target;
  const [path, frag] = target.split("#", 2);
  const hash = frag ? `#${frag}` : "";
  const m = /^(?:\.\/)?([a-z0-9-]+)\.md$/.exec(path);
  if (m) return `${m[1] === "index" ? "/docs" : `/docs/${m[1]}`}${hash}`;
  const out = /^\.\.\/([A-Za-z0-9/._-]+\.md)$/.exec(path);
  if (out) return `${REPO_DOCS}${out[1]}${hash}`;
  throw new Error(`docs/guide/${page}.md: a link the app can't serve: ${target}`);
}

/** The shortcut tables of shortcuts.md, by section (Everywhere, Board editor, Schematic editor). */
function shortcuts(tokens: Token[], md: Marked): ShortcutSection[] {
  const sections: ShortcutSection[] = [];
  let group: string | undefined;
  for (const t of tokens) {
    if (t.type === "heading" && t.depth === 2) {
      sections.push({ name: t.text, groups: [] });
      group = undefined;
    } else if (t.type === "heading" && t.depth === 3) group = t.text;
    else if (t.type === "table") {
      const table = t as Tokens.Table;
      const section = sections.at(-1);
      const head = table.header.map((c) => c.text).join("|");
      if (!section || head !== "Keys|Action") throw new Error(`docs/guide/shortcuts.md: a table must be under an H2 section with columns "Keys | Action" (found "${head}")`);
      section.groups.push({
        name: group,
        rows: table.rows.map((r) => {
          const keys = r[0].text.split(/\s+or\s+/).map((k) => {
            // a code span, `X` (or `` ` `` for the backtick key itself)
            const m = /^(`+) ?(.+?) ?\1$/.exec(k.trim());
            if (!m) throw new Error(`docs/guide/shortcuts.md: keys go in backticks, alternatives separated by " or " (found "${r[0].text}")`);
            return m[2];
          });
          return { keys, action: plain(md.parseInline(r[1].text) as string) };
        }),
      });
    }
  }
  const names = sections.map((s) => s.name);
  if (names.join("|") !== SECTIONS.join("|")) throw new Error(`docs/guide/shortcuts.md: H2 sections must be exactly ${SECTIONS.join(", ")} (found ${names.join(", ")})`);
  for (const s of sections) if (!s.groups.length) throw new Error(`docs/guide/shortcuts.md: "${s.name}" has no Keys | Action table`);
  return sections;
}

/** A guide page (@a src, the file's Markdown) as its module's default export. */
export function renderGuidePage(src: string, page: string): GuidePage {
  const seen = new Map<string, number>();
  const md = new Marked({ gfm: true });
  md.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        return `<h${depth} id="${anchor(plain(inner), seen)}">${inner}</h${depth}>\n`;
      },
      // (a link's Markdown title is dropped: no title= tooltips)
      link({ href: target, tokens }) {
        const url = href(target, page);
        const external = /^https?:/.test(url);
        return `<a href="${url}"${external ? ' rel="noopener"' : ""}>${this.parser.parseInline(tokens)}</a>`;
      },
      html({ text }) {
        throw new Error(`docs/guide/${page}.md: raw HTML isn't allowed in the guide: ${text.trim().slice(0, 60)}`);
      },
    },
  });
  const tokens = md.lexer(src);
  const h1 = tokens.find((t): t is Tokens.Heading => t.type === "heading" && t.depth === 1);
  if (!h1) throw new Error(`docs/guide/${page}.md: the page needs a "# Title" heading`);
  // The title is the page's heading in the app; the body follows it
  const body = tokens.filter((t) => t !== h1) as Token[] & { links: typeof tokens.links };
  body.links = tokens.links;
  return {
    slug: page,
    title: h1.text,
    html: md.parser(body),
    ...(page === "shortcuts" ? { shortcuts: shortcuts(tokens, md) } : {}),
  };
}

/** Vite: docs/guide/<page>.md imports as its GuidePage. */
export function guidePlugin(): Plugin {
  return {
    name: "sharedcopper-guide",
    enforce: "pre",
    transform(src, id) {
      const path = id.split("?")[0];
      if (!isGuidePage(path)) return null;
      const page = /([a-z0-9-]+)\.md$/.exec(path)![1];
      return { code: `export default ${JSON.stringify(renderGuidePage(src, page))};`, map: null };
    },
  };
}
