// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a file of a project is, by its path. No imports, and nothing but erasable types: the core's worker reads this, and
// scripts/ runs the worker in plain Node.

/** A drawing sheet of the project's. */
export const isDrawingSheet = (path: string) => /\.kicad_wks$/i.test(path);

/** A file only libraries are made of, or a drawing sheet: an import of these alone is taken into open pages without
 *  reloading them. */
export const isLibraryFile = (path: string) =>
  /(^|\/)(sym-lib-table|fp-lib-table|design-block-lib-table)$/.test(path) || /\.(kicad_sym|kicad_mod)$/i.test(path) || inDesignBlock(path) || isDrawingSheet(path);

/** A 3D model of the project's (server/src/projects.ts isModelFile): only the 3D view reads it. */
export const isModelFile = (path: string) => /\.(stp|step|stpz|stepz|igs|iges|wrl|wrz|x3d)$|\.(stp|step)\.gz$/i.test(path);

/** A file of models for the simulator (server/src/projects.ts isSimulationFile): only simulations and the ERC read it. */
export const isSimulationFile = (path: string) => /\.(lib|sub|subckt|cir|ckt|mod|model|mdl|inc|sp|spi|spice|ibs)$/i.test(path);

/** The simulator's workbook: what a project runs and shows. Only the simulator reads it. */
export const isWorkbook = (path: string) => /\.wbk$/i.test(path);

/** A jobset: only the Jobsets dialog reads it. */
export const isJobset = (path: string) => /\.kicad_jobset$/i.test(path);

/** A file of a design block: its sheet and layout are none of the project's own. */
export const inDesignBlock = (path: string) => /\.kicad_block\//.test(path);
