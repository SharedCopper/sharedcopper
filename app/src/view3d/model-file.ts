// SPDX-License-Identifier: AGPL-3.0-or-later
// A footprint's 3D model as the file it is (the server's &file=1): for Export 3D (../export3d/) and Embed 3D Models
// (../models3d/embed-models.ts). The 3D view itself takes models as binary glTF (models.ts).

/** A model file as fetched: its own name (a library's STEP file stands for a VRML one), or why there is none. */
export type FetchedModel = { name: string; data: Uint8Array<ArrayBuffer> } | { problem: string };

export const extension = (path: string) => /\.[^./]*$/.exec(path)?.[0] ?? "";
export const withExtension = (path: string, ext: string) => path.slice(0, path.length - extension(path).length) + ext;
export const isVrml = (path: string) => /\.wr[lz]$/i.test(path);

/** The model file at one of modelSource()'s URLs. */
export async function fetchModelFile(url: string, signal?: AbortSignal): Promise<FetchedModel> {
  try {
    const res = await fetch(`${url}${url.includes("?") ? "&" : "?"}file=1`, { signal });
    if (res.status === 404) return { problem: url.startsWith("/api/projects/") ? "The file isn't in the project. Add it with Update Files… in the project's ⋯ menu" : "This model isn't in KiCad's 3D model library" };
    if (!res.ok) return { problem: ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `It couldn't be downloaded (HTTP ${res.status})` };
    const name = /filename\*=UTF-8''([^;]+)/i.exec(res.headers.get("Content-Disposition") ?? "");
    return { name: name ? decodeURIComponent(name[1]) : url, data: new Uint8Array(await res.arrayBuffer()) };
  } catch {
    return { problem: "The server couldn't be reached" };
  }
}
