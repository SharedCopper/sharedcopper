// SPDX-License-Identifier: AGPL-3.0-or-later
//
// One file of a design (a board's project file, a sheet) downloaded in the format that the toolbar's Export has chosen.

import { askExport, type ExportReport } from "./export-report";

export const formatName = (format: string) => (format === "kicad10" ? "KiCad 10.0" : "native format");

/** Save a download's response as the file it names. */
export async function saveResponse(res: Response, fallback: string) {
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const fileName = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1] ?? fallback);
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: fileName });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return fileName;
}

/** Download the file at @a url (its format= is the toolbar's). What an older KiCad's file would lose is asked about under
 *  @a anchor. */
export async function downloadFile(url: string, d: { what: string; fallback: string; status(text: string): void; anchor: HTMLElement }) {
  const format = (document.getElementById("download-format") as HTMLSelectElement).value;
  const from = `${url}${url.includes("?") ? "&" : "?"}format=${format}`;
  const failed = async (res: Response) => d.status(`Download failed: ${((await res.json().catch(() => ({}))) as { error?: string }).error ?? res.status}`);
  try {
    let res = await fetch(from);
    if (res.status === 409) {
      const { report } = (await res.clone().json()) as { report?: ExportReport };
      if (!report) return void (await failed(res));
      if (report.blocked) {
        await askExport(d.anchor, `The ${d.what} cannot be exported for ${report.targetName}:`, report);
        return;
      }
      if (!(await askExport(d.anchor, `Exporting the ${d.what} for ${report.targetName} changes or drops these settings:`, report))) return;
      res = await fetch(`${from}&force=1`);
    }
    if (!res.ok) return void (await failed(res));
    d.status(`Downloaded ${await saveResponse(res, d.fallback)} (${formatName(format)})`);
  } catch (e) {
    d.status(`Download failed: ${e}`);
  }
}
