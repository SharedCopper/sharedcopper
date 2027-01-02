// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A project's pin map for its firmware, from the server (server/src/pin-map.ts): of the design now, or of a named version.

import type { PinMap } from "../../../chips/pinmap.ts";
import { saveBlob } from "../save-blob";

export type PinMapFile = "pin-map.h" | "pin-map.json";

/** Where the pin map of @a project is: as it is now, or as it was at the version named @a version. */
export function pinMapUrl(project: string, file: PinMapFile, version?: string): string {
  const query = version === undefined ? "" : `?${new URLSearchParams({ version })}`;
  return new URL(`/api/projects/${encodeURIComponent(project)}/${file}${query}`, location.href).href;
}

async function refused(res: Response): Promise<Error> {
  const { error } = (await res.json().catch(() => ({}))) as { error?: string };
  return new Error(error ?? `HTTP ${res.status}`);
}

/** The map of the newest version with a name; null if none has one. */
export async function publishedPinMap(project: string): Promise<PinMap | null> {
  const res = await fetch(pinMapUrl(project, "pin-map.json", "latest"));
  if (res.ok) return res.json();
  if (res.status === 404) return null;
  throw await refused(res);
}

/** Save it as a file, and say so. */
export async function downloadPinMap(project: string, file: PinMapFile, status: (text: string) => void, version?: string) {
  const what = `the pin map${version === undefined ? "" : ` for ${version}`}`;
  try {
    const res = await fetch(pinMapUrl(project, file, version));
    if (!res.ok) throw await refused(res);
    saveBlob(await res.blob(), file);
    status(version === undefined ? `Downloaded ${file}.` : `Downloaded ${file} for ${version}.`);
  } catch (e) {
    status(`Couldn't download ${what}: ${e instanceof Error ? e.message : e}`);
  }
}
