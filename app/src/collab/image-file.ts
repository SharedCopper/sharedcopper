// SPDX-License-Identifier: AGPL-3.0-or-later
//
// An image file for the core: chosen, dropped, or pasted. The core's wxWidgets reads PNG, JPEG, and BMP
// (core-harness/src/reference_images.cpp).

const TYPES = ["image/png", "image/jpeg", "image/bmp"];
const ACCEPT = ".png,.jpg,.jpeg,.bmp";

/** The first of @a files that is an image (of any format: the core says which it can't read), or null. */
export const imageIn = (files: Iterable<File> | null | undefined): File | null => [...(files ?? [])].find((f) => TYPES.includes(f.type) || f.type.startsWith("image/")) ?? null;

/** The browser's file picker, for one image; null when it's cancelled. (Within a click's user activation.) */
export function pickImageFile(): Promise<File | null> {
  const input = Object.assign(document.createElement("input"), { type: "file", accept: ACCEPT });
  return new Promise((resolve) => {
    input.addEventListener("change", () => resolve(input.files?.[0] ?? null));
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

export function base64Of(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve((reader.result as string).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
