// SPDX-License-Identifier: AGPL-3.0-or-later
//
// KiCad's clipboard text on the system clipboard, so what is copied pastes into another document, another project, or
// desktop KiCad. A copy is kept in the page too, for a paste the browser doesn't let the page read.

export class TextClipboard {
  private copiedText: string | null = null;
  private copied: Promise<string | null> = Promise.resolve(null);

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
    const blob = text.then((t) => {
      if (t === null) throw new Error("nothing copied");
      return new Blob([t], { type: "text/plain" });
    });
    blob.catch(() => undefined);
    const fallback = () =>
      text
        .then((t) => (t === null ? undefined : navigator.clipboard?.writeText(t)))
        .catch(() => this.message("Copied within this page only: the browser blocked clipboard access"));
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
    if (text !== undefined) return text;
    try {
      const there = await navigator.clipboard?.readText();
      if (there) return there;
    } catch {
      // (not allowed)
    }
    return (await this.copied) ?? "";
  }
}
