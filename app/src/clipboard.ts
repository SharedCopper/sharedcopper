// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's clipboard text on the system clipboard, so what is copied pastes into another document, another project, or
// desktop KiCad. A copy is kept in the page too, for a paste the browser doesn't let the page read.

/** Copy a PNG that is still being made: asked for right away, while the click counts as the user's. */
export function copyPng(png: Promise<Blob>): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return Promise.reject(new Error("This browser can't copy images. Export or save the image instead."));
  return navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

export class TextClipboard {
  private copiedText: string | null = null;
  private copied: Promise<string | null> = Promise.resolve(null);
  /** The browser didn't let the last copy out of the page, so what it pastes is older. */
  private withinPage = false;

  constructor(private readonly message: (text: string) => void) {}

  /**
   * Put @a text there once it arrives (null: nothing was copied). Written while the key's user activation lasts: a
   * ClipboardItem whose text comes later. Resolves to the text once it is there: a paste right after "Copied" gets it.
   */
  write(text: Promise<string | null>): Promise<string | null> {
    this.copied = text
      .catch(() => null)
      .then((t) => t ?? this.copiedText)
      .then((t) => (this.copiedText = t));
    this.withinPage = false;
    const blob = text.then((t) => {
      if (t === null) throw new Error("nothing copied");
      return new Blob([t], { type: "text/plain" });
    });
    blob.catch(() => undefined);
    const fallback = () =>
      text
        .then((t) => (t === null ? undefined : navigator.clipboard.writeText(t)))
        .catch(() => {
          this.withinPage = true;
          this.message("Copied in this tab only. The browser blocked clipboard access.");
        });
    try {
      if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
        return navigator.clipboard
          .write([new ClipboardItem({ "text/plain": blob })])
          .catch(fallback)
          .then(() => text);
      }
    } catch {
      // (an older ClipboardItem without promises)
    }
    return fallback().then(() => text);
  }

  /** What to paste: @a text (the browser's paste event's), or what is on the clipboard, or what this page copied last. */
  async read(text?: string): Promise<string> {
    if (!this.withinPage) {
      const there = text ?? (await navigator.clipboard?.readText().catch(() => ""));
      if (there || text !== undefined) return there ?? "";
    }
    return (await this.copied) ?? "";
  }
}
