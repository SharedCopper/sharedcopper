// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A board's custom design rules (KiCad's .kicad_dru) live in its document's .kicad_pro under our own key
// (core-harness/src/design_rules.h), so every load of the board (rebuilds, jobs, joiners) has them. These are the
// server's two directions: into a project file, and back out as KiCad's two files for downloads and git commits.

import type { KiCadCore } from "./core.ts";

const utf8 = new TextDecoder();
const encode = new TextEncoder();

/** @a pro split as KiCad's files: the .kicad_pro without our key, and the rules (null: it holds none). */
export function splitRules(core: KiCadCore, pro: Uint8Array): { pro: Uint8Array; rules: string | null } {
  const out = core.projectFileSplitRules(utf8.decode(pro));
  if (!out) throw new Error("the board's project file is not a KiCad project file (a JSON object)");
  const r = JSON.parse(out) as { text: string; rules: string | null };
  return { pro: r.rules === null ? pro : encode.encode(r.text), rules: r.rules };
}

/** @a pro holding @a rules. */
export function withRules(core: KiCadCore, pro: Uint8Array, rules: string): Uint8Array {
  const out = core.projectFileWithRules(utf8.decode(pro), rules);
  if (!out) throw new Error("the board's project file is not a KiCad project file (a JSON object)");
  return encode.encode(out);
}
