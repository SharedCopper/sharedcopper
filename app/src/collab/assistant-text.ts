// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The assistant's answers (assistant-panel.ts, plans/ai-allowance.md) are Markdown. They're shown from the subset a
// model writes in a review (headings, paragraphs, bulleted and numbered lists, code blocks; bold, italics and inline
// code), parsed here into blocks and built as DOM nodes with text only: nothing the model writes becomes HTML. Anything
// else stays as the text it is.

export type Inline = { kind: "text" | "strong" | "em" | "code"; text: string };

export type Block =
  | { kind: "heading"; level: 1 | 2 | 3; inline: Inline[] }
  | { kind: "paragraph"; inline: Inline[] }
  | { kind: "list"; ordered: boolean; start: number; items: Inline[][] }
  | { kind: "code"; text: string };

/** @a text's inline spans: `code`, **bold**, *italics* or _italics_ (not inside a word). */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  const push = (kind: Inline["kind"], t: string) => {
    if (!t) return;
    const last = out.at(-1);
    if (kind === "text" && last?.kind === "text") last.text += t;
    else out.push({ kind, text: t });
  };
  const re = /`([^`]+)`|\*\*(?=\S)(.+?)(?<=\S)\*\*|(?<![\w*])\*(?=\S)([^*]+?)(?<=\S)\*(?![\w*])|(?<!\w)_(?=\S)([^_]+?)(?<=\S)_(?!\w)/g;
  let at = 0;
  for (const m of text.matchAll(re)) {
    push("text", text.slice(at, m.index));
    if (m[1] !== undefined) push("code", m[1]);
    else if (m[2] !== undefined) push("strong", m[2]);
    else push("em", m[3] ?? m[4]);
    at = m.index + m[0].length;
  }
  push("text", text.slice(at));
  return out;
}

const BULLET = /^\s{0,3}[-*+]\s+(.*)$/;
const NUMBERED = /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE = /^\s{0,3}(```|~~~)/;

/** @a text as blocks. Lines that continue a list item (indented) join it; a nested list is flattened into its parent. */
export function parseAnswer(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let para: string[] = [];
  let list: { ordered: boolean; start: number; items: string[] } | null = null;
  const flush = () => {
    if (para.length) blocks.push({ kind: "paragraph", inline: parseInline(para.join(" ")) });
    para = [];
    if (list) blocks.push({ kind: "list", ordered: list.ordered, start: list.start, items: list.items.map(parseInline) });
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = FENCE.exec(line);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].trimStart().startsWith(fence[1]); i++) code.push(lines[i]);
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    if (!line.trim()) {
      // (a blank line ends a paragraph; a list goes on over one)
      if (para.length) flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", level: Math.min(heading[1].length, 3) as 1 | 2 | 3, inline: parseInline(heading[2]) });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (bullet || numbered) {
      const ordered = !!numbered;
      const nested = /^\s{2,}/.test(line) && list !== null;
      if (para.length || (list && list.ordered !== ordered && !nested)) flush();
      if (!list) list = { ordered, start: numbered ? Number(numbered[1]) : 1, items: [] };
      list.items.push(bullet ? bullet[1] : numbered![2]);
      continue;
    }
    if (list && /^\s+\S/.test(line)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    if (list) flush();
    para.push(line.trim());
  }
  flush();
  return blocks;
}

/** @a blocks as DOM nodes (text only). */
export function answerNodes(blocks: Block[]): Node[] {
  const inline = (spans: Inline[]) =>
    spans.map((s) => {
      if (s.kind === "text") return document.createTextNode(s.text);
      const e = document.createElement(s.kind);
      e.textContent = s.text;
      return e;
    });
  return blocks.map((b) => {
    switch (b.kind) {
      case "heading": {
        // (h3 to h5 under the panel's own h2)
        const h = document.createElement(`h${b.level + 2}` as "h3" | "h4" | "h5");
        h.append(...inline(b.inline));
        return h;
      }
      case "paragraph": {
        const p = document.createElement("p");
        p.append(...inline(b.inline));
        return p;
      }
      case "list": {
        const l = document.createElement(b.ordered ? "ol" : "ul");
        if (b.ordered && b.start !== 1) (l as HTMLOListElement).start = b.start;
        for (const item of b.items) {
          const li = document.createElement("li");
          li.append(...inline(item));
          l.append(li);
        }
        return l;
      }
      case "code": {
        const pre = document.createElement("pre");
        const code = document.createElement("code");
        code.textContent = b.text;
        pre.append(code);
        return pre;
      }
    }
  });
}
