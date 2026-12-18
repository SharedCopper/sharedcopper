// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The assistant's answers as the panel shows them (app/src/collab/assistant-text.ts, plans/ai-allowance.md): the
// Markdown a model writes in a review, parsed into blocks and spans; nothing else is markup. Run: `bun test` in app/.

import { expect, test } from "bun:test";
import { parseAnswer, parseInline } from "../../src/collab/assistant-text";

test("inline: code, bold and italics; anything else is text", () => {
  expect(parseInline("Move **C4** next to `U3` pin 7, *within 2 mm*.")).toEqual([
    { kind: "text", text: "Move " },
    { kind: "strong", text: "C4" },
    { kind: "text", text: " next to " },
    { kind: "code", text: "U3" },
    { kind: "text", text: " pin 7, " },
    { kind: "em", text: "within 2 mm" },
    { kind: "text", text: "." },
  ]);
  expect(parseInline("_note_ and net_name_here")).toEqual([
    { kind: "em", text: "note" },
    { kind: "text", text: " and net_name_here" },
  ]);
  // (a star with spaces, or an unclosed one, is a star; HTML is text)
  expect(parseInline("2 * 3 * 4 and **open")).toEqual([{ kind: "text", text: "2 * 3 * 4 and **open" }]);
  expect(parseInline("<img src=x onerror=alert(1)>")).toEqual([{ kind: "text", text: "<img src=x onerror=alert(1)>" }]);
  expect(parseInline("`**not bold**`")).toEqual([{ kind: "code", text: "**not bold**" }]);
});

test("blocks: headings, paragraphs, lists and code", () => {
  const blocks = parseAnswer(
    [
      "## DRC",
      "Two errors, both",
      "clearance:",
      "",
      "1. **R7** to the GND pour",
      "2. U3 pad 4",
      "   to a via",
      "",
      "3. J1's shell",
      "- a bullet after numbers",
      "  - nested, flattened",
      "",
      "```",
      "  kept  as is",
      "# not a heading",
      "```",
      "Done.",
    ].join("\r\n"),
  );
  expect(blocks).toEqual([
    { kind: "heading", level: 2, inline: [{ kind: "text", text: "DRC" }] },
    { kind: "paragraph", inline: [{ kind: "text", text: "Two errors, both clearance:" }] },
    {
      kind: "list",
      ordered: true,
      start: 1,
      items: [
        [
          { kind: "strong", text: "R7" },
          { kind: "text", text: " to the GND pour" },
        ],
        [{ kind: "text", text: "U3 pad 4 to a via" }],
        [{ kind: "text", text: "J1's shell" }],
      ],
    },
    {
      kind: "list",
      ordered: false,
      start: 1,
      items: [[{ kind: "text", text: "a bullet after numbers" }], [{ kind: "text", text: "nested, flattened" }]],
    },
    { kind: "code", text: "  kept  as is\n# not a heading" },
    { kind: "paragraph", inline: [{ kind: "text", text: "Done." }] },
  ]);
  expect(parseAnswer("#### Deep")).toEqual([{ kind: "heading", level: 3, inline: [{ kind: "text", text: "Deep" }] }]);
  expect(parseAnswer("5. fifth\n6. sixth")).toEqual([{ kind: "list", ordered: true, start: 5, items: [[{ kind: "text", text: "fifth" }], [{ kind: "text", text: "sixth" }]] }]);
  // (an unclosed fence runs to the end: a streamed answer mid-block)
  expect(parseAnswer("```\npartial")).toEqual([{ kind: "code", text: "partial" }]);
  expect(parseAnswer("")).toEqual([]);
});
