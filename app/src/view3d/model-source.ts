// SPDX-License-Identifier: AGPL-3.0-or-later
// Where the model a footprint names is fetched from: for the 3D view (models.ts) and Export 3D (../export3d/).

/** A reason (ModelProblem's) as a sentence. */
export const sentence = (why: string) => (/[.!?…]$/.test(why) ? why : `${why}.`);

/** Where a model is fetched from, or why it can't be. */
export type ModelSource = { url: string; library: boolean; /** Its path in KiCad's library or in the project; none for an embedded one. */ path?: string } | { problem: string };

/** The variables KiCad's library models are named with (server/src/models.ts LIBRARY_MODEL_VARS). */
const LIBRARY_VAR = /^(?:KICAD\d+_3DMODEL_DIR|KISYS3DMOD)$/;
/** The variables that a library from KiCad's catalog names its models with (THIRD_PARTY_VARS there). */
const THIRD_PARTY_VAR = /^KICAD\d+_3RD_PARTY$/;
const NAMED = /^\$[{(]([^})]+)[})][/\\]*(.*)$/;

/** "a/./b/../c" as "a/c", or null when it leaves the folder it starts in. */
function within(path: string): string | null {
  const out: string[] = [];
  for (const s of path.split(/[/\\]+/)) {
    if (s === "" || s === ".") continue;
    if (s !== "..") out.push(s);
    else if (out.pop() === undefined) return null;
  }
  return out.join("/");
}

/** A file embedded in a footprint or its board: what it holds, as a hash, and a footprint that uses it. */
export interface Embedded {
  hash: string;
  footprint: string;
}

/** Where models are looked for: the project whose files a board's own models are, and the board (null: there is none). */
export interface ModelPlace {
  project: string | null;
  board: string | null;
}

export const EMBED = "kicad-embed://";
/** The name an embedded file is kept under, when @a file is one. */
export const embeddedName = (file: string) => (file.startsWith(EMBED) ? file.slice(EMBED.length) : null);

/** Where the model a footprint names @a file is: KiCad's library, a package of its catalog, the project's files, or in the board itself. */
export function modelSource(file: string, { project, board }: ModelPlace, embedded?: Embedded): ModelSource {
  const library = (path: string): ModelSource => ({ url: `/api/models3d/${path.split("/").map(encodeURIComponent).join("/")}`, library: true, path });
  const own = (path: string | null): ModelSource => {
    if (path === null) return { problem: "The path points outside the project's folder" };
    if (!project) return { problem: `This ${board ? "board" : "library"} isn't in a project, so it has no model files of its own` };
    return { url: `/api/projects/${encodeURIComponent(project)}/models3d?path=${encodeURIComponent(path)}`, library: false, path };
  };
  if (file.startsWith(EMBED)) {
    if (!embedded || !board) return { problem: `This embedded file isn't in the footprint${board ? " or the board" : ""}` };
    const query = new URLSearchParams({ footprint: embedded.footprint, name: file.slice(EMBED.length), v: embedded.hash });
    return { url: `/api/boards/${encodeURIComponent(board)}/models3d?${query}`, library: false };
  }
  const named = NAMED.exec(file);
  if (named) {
    const path = within(named[2]);
    if (named[1] === "KIPRJMOD") return own(path);
    if (THIRD_PARTY_VAR.test(named[1])) return path && /^3dmodels\/[^/]+\/./.test(path) ? library(`3rd-party/${path}`) : { problem: "This isn't the path of a 3D model from KiCad's catalog" };
    if (!LIBRARY_VAR.test(named[1])) return { problem: `The path variable ${named[1]} isn't set here` };
    if (path === null || path.split("/").length !== 2) return { problem: "This model isn't in KiCad's 3D model library" };
    return library(path);
  }
  if (/^(?:[A-Za-z]:|[/\\]|~)/.test(file)) return { problem: "A path on someone's computer can't be opened here. Embed the file, or add it to the project" };
  const path = within(file);
  // (as KiCad's older boards name them: a path in the library, with nothing before it)
  if (path && /^[^/]+\.3dshapes\/[^/]+$/.test(path)) return library(path);
  return own(path);
}
