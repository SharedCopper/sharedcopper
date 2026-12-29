// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Files from this computer: chosen, or dropped (a folder's too). Where the browser gives a handle on a file, it can be
// read again after the design tool wrote it anew.

import type { NamedFile } from "./doc";

/** Hidden files, and what systems leave in folders and zips. */
const isJunk = (name: string) => name.startsWith(".") || name === "Thumbs.db" || name === "desktop.ini" || name === "__MACOSX";

type Picker = (o: { multiple: boolean }) => Promise<FileSystemFileHandle[]>;

/** The files the user chooses, or none. Without the file picker API: @a input opens, and its change event has them. */
export async function pickFiles(input: HTMLInputElement): Promise<NamedFile[]> {
  const picker = (window as { showOpenFilePicker?: Picker }).showOpenFilePicker;
  // (A browser that a test drives has only the input's)
  if (!picker || navigator.webdriver) {
    input.click();
    return [];
  }
  try {
    const handles = await picker.call(window, { multiple: true });
    return await Promise.all(handles.map(async (handle) => ({ name: handle.name, file: await handle.getFile(), handle })));
  } catch (e) {
    if ((e as DOMException).name === "AbortError") return [];
    throw e;
  }
}

/** The files chosen in @a input, which can then choose the same ones again. */
export function chosen(input: HTMLInputElement): NamedFile[] {
  const files = [...(input.files ?? [])].map((file) => ({ name: file.name, file }));
  input.value = "";
  return files;
}

/** Every file dropped, with those in dropped folders. */
export async function dropped(data: DataTransfer): Promise<NamedFile[]> {
  // (Asked for at once: the list is empty after the event)
  const items = [...data.items].filter((i) => i.kind === "file");
  const sources = items.map((i) => ({
    handle: "getAsFileSystemHandle" in i ? (i as DataTransferItem & { getAsFileSystemHandle(): Promise<FileSystemHandle | null> }).getAsFileSystemHandle().catch(() => null) : Promise.resolve(null),
    entry: i.webkitGetAsEntry?.() ?? null,
    file: i.getAsFile(),
  }));
  const out: NamedFile[] = [];
  for (const { handle, entry, file } of sources) {
    const h = await handle;
    if (h) await fromHandle(h, "", out);
    else if (entry) await fromEntry(entry, "", out);
    else if (file) out.push({ name: file.name, file });
  }
  return out;
}

async function fromHandle(h: FileSystemHandle, within: string, out: NamedFile[]) {
  if (isJunk(h.name)) return;
  if (h.kind === "file") {
    const handle = h as FileSystemFileHandle;
    out.push({ name: within + h.name, file: await handle.getFile(), handle });
    return;
  }
  // (The dropped folder's own name says nothing: every file is in it)
  const folder = h as FileSystemDirectoryHandle & { values(): AsyncIterable<FileSystemHandle> };
  for await (const inside of folder.values()) await fromHandle(inside, inside.kind === "directory" ? `${within}${inside.name}/` : within, out);
}

async function fromEntry(e: FileSystemEntry, within: string, out: NamedFile[]) {
  if (isJunk(e.name)) return;
  if (e.isFile) {
    const file = await new Promise<File>((resolve, reject) => (e as FileSystemFileEntry).file(resolve, reject));
    out.push({ name: within + e.name, file });
    return;
  }
  const reader = (e as FileSystemDirectoryEntry).createReader();
  for (;;) {
    // (A part of them at a time, until there are no more)
    const some = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!some.length) break;
    for (const inside of some) await fromEntry(inside, inside.isDirectory ? `${within}${inside.name}/` : within, out);
  }
}
