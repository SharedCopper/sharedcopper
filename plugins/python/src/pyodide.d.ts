// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What is used of Pyodide here (its own pyodide.d.ts has all of it), and this folder's Python as text.

declare module "@sharedcopper/pyodide/pyodide.asm.mjs" {
  const create: unknown;
  export default create;
}
declare module "@sharedcopper/pyodide/pyodide.mjs" {
  export interface Pyodide {
    FS: { mkdirTree(path: string): void; writeFile(path: string, data: Uint8Array): void; readFile(path: string): Uint8Array };
    globals: { get(name: string): unknown };
    unpackArchive(data: Uint8Array, format: "wheel", options?: { extractDir?: string }): void;
    registerJsModule(name: string, module: object): void;
    runPython(code: string): unknown;
  }
  export function loadPyodide(options: {
    indexURL: string;
    createPyodideModule: unknown;
    lockFileContents: { info: unknown; packages: object };
    stdout(line: string): void;
    stderr(line: string): void;
    env: Record<string, string>;
  }): Promise<Pyodide>;
}
declare module "@sharedcopper/pyodide/pyodide-lock.json" {
  export const info: unknown;
}
declare module "*.py" {
  const text: string;
  export default text;
}
