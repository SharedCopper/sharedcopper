// SPDX-License-Identifier: AGPL-3.0-or-later
// A new, empty KiCad project (parity P6): the files KiCad's own New Project writes
// (upstream/kicad/kicad/kicad_manager_frame.cpp, KICAD_MANAGER_FRAME::CreateNewProject), saved through the core so
// they come out in the file versions this server's KiCad writes, as KiCad's first save of them would.
//  - <name>.kicad_pro: KiCad's project template (resources/project_template/kicad.kicad_pro), renamed
//  - <name>.kicad_sch: the root sheet's stub (A4, no items)
//  - <name>.kicad_pcb: the board's stub (KiCad's default board: two copper layers, default design rules)
// POST /api/projects with a JSON body (main.ts) makes one into a new repo; ProjectStore.create takes the files as it
// takes an upload's.

import { randomUUID } from "node:crypto";
import type { KiCadCore } from "./core.ts";

/** The longest project name: it is the project's file names' stem. */
export const MAX_PROJECT_NAME = 100;

/** KiCad's project template (resources/project_template/kicad.kicad_pro), as KiCad copies it for a new project. */
const PROJECT_TEMPLATE = {
  board: {
    design_settings: {
      defaults: {},
      diff_pair_dimensions: [],
      drc_exclusions: [],
      rules: {},
      track_widths: [],
      via_dimensions: [],
    },
  },
  boards: [],
  libraries: {
    pinned_footprint_libs: [],
    pinned_symbol_libs: [],
  },
  meta: {
    filename: "kicad.kicad_pro",
    version: 1,
  },
  net_settings: {
    classes: [],
    meta: {
      version: 0,
    },
  },
  pcbnew: {
    page_layout_descr_file: "",
  },
  sheets: [],
  text_variables: {},
};

// The stubs' file versions: KiCad 10.0's (any version this KiCad reads; the save through the core writes its own)
const STUB_SCH_VERSION = 20250114;
const STUB_PCB_VERSION = 20250324;

/**
 * A project name as its file names' stem, or an Error saying what's wrong with it: letters, digits, spaces and
 * `.`, `_`, `-` (what KiCad's file names and every platform's file systems take), not starting with a dot.
 */
export function projectName(raw: unknown): string | Error {
  if (typeof raw !== "string" || !raw.trim()) return new Error("enter a project name");
  const name = raw.trim();
  if (name.length > MAX_PROJECT_NAME) return new Error(`a project name must be ${MAX_PROJECT_NAME} characters or fewer`);
  if (!/^[A-Za-z0-9 ._-]+$/.test(name)) return new Error("a project name can contain only letters, digits, spaces, dots, underscores, and hyphens");
  if (name.startsWith(".")) return new Error("a project name can't start with a dot");
  return name;
}

/** The files of a new, empty project named @a name (projectName), by path, as an upload gives them. */
export function emptyProjectFiles(core: KiCadCore, name: string): Map<string, Uint8Array> {
  const utf8 = new TextEncoder();
  const pro = utf8.encode(`${JSON.stringify({ ...PROJECT_TEMPLATE, meta: { ...PROJECT_TEMPLATE.meta, filename: `${name}.kicad_pro` } }, null, 2)}\n`);

  const root = `${name}.kicad_sch`;
  const schStub = utf8.encode(
    `(kicad_sch\n\t(version ${STUB_SCH_VERSION})\n\t(generator "eeschema")\n\t(generator_version "10.0")\n\t(uuid ${randomUUID()})\n` +
      `\t(paper "A4")\n\t(lib_symbols)\n\t(sheet_instances\n\t\t(path "/"\n\t\t\t(page "1")\n\t\t)\n\t)\n\t(embedded_fonts no)\n)\n`,
  );
  const s = core.schLoad({ [`${name}.kicad_pro`]: pro, [root]: schStub }, root);
  let sch: string | undefined;
  try {
    sch = (JSON.parse(core.schCollabSave(s)) as Record<string, string>)[root];
  } finally {
    core.schFree(s);
  }
  if (sch === undefined) throw new Error(`the core's save of a new schematic has no ${root}`);

  return new Map([
    [`${name}.kicad_pro`, pro],
    [root, utf8.encode(sch)],
    [`${name}.kicad_pcb`, emptyBoardFile(core, pro, name)],
  ]);
}

/** The .kicad_pcb of an empty board, for the project whose .kicad_pro is @a pro. */
export function emptyBoardFile(core: KiCadCore, pro: Uint8Array, name: string): Uint8Array {
  const stub = new TextEncoder().encode(`(kicad_pcb (version ${STUB_PCB_VERSION}) (generator "pcbnew") (generator_version "10.0")\n)\n`);
  const b = core.loadBoardNamed(stub, pro, name);
  try {
    return core.saveBoard(b);
  } finally {
    core.freeBoard(b);
  }
}
