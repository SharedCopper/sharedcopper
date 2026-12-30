// SPDX-License-Identifier: AGPL-3.0-or-later
//
// (Before Pyodide's own code, which this is imported for) Pyodide refuses a classic Worker, which the box's is: it tells
// one by importScripts(), and needs nothing of what a module's Worker has besides.

Object.assign(globalThis, { importScripts: undefined });

export {};
