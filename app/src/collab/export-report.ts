// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a download for an older KiCad would change or cannot hold (KiCad's "Export for Older KiCad Version"
// report), in the page under the button that asked: a lossy export asks there before downloading, a blocked one
// says why. No alert() or confirm().

export interface ExportReport {
  ok: boolean;
  targetName: string;
  lossy: boolean;
  blocked: boolean;
  entries: { bucket: string; feature: string; detail: string; count: number }[];
  error?: string;
}

const BUCKETS: Record<string, string> = { lower: "approximated", drop: "dropped", block: "blocks export" };

let open: (() => void) | null = null;

/**
 * Show @a report's changes under @a anchor, headed @a title. True when the person chose to download anyway; false
 * when they cancelled, closed a blocked report, or another report replaced this one.
 */
export function askExport(anchor: HTMLElement, title: string, report: ExportReport): Promise<boolean> {
  open?.();
  const box = document.createElement("div");
  box.id = "export-report";
  box.className = "export-report";
  box.setAttribute("role", "alertdialog");
  box.setAttribute("aria-labelledby", "export-report-title");
  box.setAttribute("aria-describedby", "export-report-list");
  const head = Object.assign(document.createElement("strong"), { id: "export-report-title", textContent: title });
  const list = Object.assign(document.createElement("ul"), { id: "export-report-list" });
  for (const e of report.entries.filter((e) => e.bucket !== "keep"))
    list.append(Object.assign(document.createElement("li"), { textContent: `${BUCKETS[e.bucket] ?? e.bucket}: ${e.feature} (${e.count})${e.detail ? `: ${e.detail}` : ""}` }));
  const actions = document.createElement("div");
  actions.className = "dlg-actions";
  box.append(head, list, actions);
  return new Promise((resolve) => {
    const close = (go: boolean) => {
      if (open !== cancel) return;
      open = null;
      box.remove();
      anchor.focus();
      resolve(go);
    };
    const cancel = () => close(false);
    const choice = (label: string, go: boolean, className = "") => {
      const b = Object.assign(document.createElement("button"), { type: "button", textContent: label, className });
      b.addEventListener("click", () => close(go));
      actions.append(b);
      return b;
    };
    const first = choice(report.blocked ? "Close" : "Cancel", false);
    if (!report.blocked) choice("Download Anyway", true, "primary-btn");
    box.addEventListener("keydown", (e) => {
      // (the page's shortcuts stay out of it)
      e.stopPropagation();
      if (e.key === "Escape") cancel();
    });
    open = cancel;
    document.body.append(box);
    const r = anchor.getBoundingClientRect();
    box.style.top = `${Math.round(r.bottom + 6)}px`;
    box.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
    first.focus();
  });
}
