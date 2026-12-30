// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The files and the clipboard of a person, for their plugins: only right after something that the person pressed, so that
// no plugin opens a file dialog, saves a file, or replaces what was copied by itself.

import { saveBlob } from "../save-blob";
import { Refusal, type Payload } from "./host";
import { LIMITS } from "./limits";

function pressed() {
  if (!navigator.userActivation.isActive) throw new Refusal("not-allowed", "This works only right after something is pressed");
}
const field = (body: unknown, key: string) => (typeof body === "object" && body !== null ? (body as Record<string, unknown>)[key] : undefined);

/** file.open: { accept: [".csv"] } gives { name } and the bytes, or nothing when none was chosen. */
export async function openFile(body: unknown): Promise<Payload | void> {
  const accept = field(body, "accept") ?? [];
  if (!Array.isArray(accept) || accept.some((a) => typeof a !== "string" || !/^\.[-_.a-z0-9]{1,20}$/i.test(a))) throw new Refusal("bad-request", '"accept" must be a list of endings, such as ".csv"');
  pressed();
  const input = Object.assign(document.createElement("input"), { type: "file", accept: accept.join(",") });
  const file = await new Promise<File | null>((resolve) => {
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null));
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
  if (!file) return;
  if (file.size > LIMITS.messageBytes) throw new Refusal("failed", `${file.name} is larger than ${LIMITS.messageBytes / 1024 / 1024} MB`);
  return { body: JSON.stringify({ name: file.name }), data: new Uint8Array(await file.arrayBuffer()) };
}

/** file.save: { name }, with the bytes. */
export function saveFile(body: unknown, data: Uint8Array | undefined) {
  const name = field(body, "name");
  // (A name, not a path, and nothing in it that can't be seen)
  if (typeof name !== "string" || !name.trim() || name.length > 200 || /[\\/:*?"<>|\p{C}]/u.test(name) || !data) throw new Refusal("bad-request", "A file has a name of up to 200 characters, and contents");
  pressed();
  saveBlob(new Blob([data as Uint8Array<ArrayBuffer>], { type: "application/octet-stream" }), name.trim());
}

/** clipboard.write: { text }. */
export async function copyText(body: unknown) {
  const text = field(body, "text");
  if (typeof text !== "string") throw new Refusal("bad-request", '"text" must be a text');
  pressed();
  await navigator.clipboard.writeText(text);
}
