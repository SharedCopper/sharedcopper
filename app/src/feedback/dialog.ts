// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Send feedback dialog (plans/app-feedback.md): the kind (chips), the message, screenshots marked up in the
// page (capture.ts, annotate.ts), things pointed at (pick.ts), the details to include (each a switch that shows
// exactly what it sends), a copy of the document's file, and, when this server sends them, a copy for the
// SharedCopper developers. Sent to POST /api/feedback (server/src/feedback.ts). Loaded on first use.

import "./feedback.css";
import { FEEDBACK_LIMITS, type FeedbackConfig, type FeedbackKind, type FeedbackSubmit } from "../feedback-types";
import { h, segmented, toggle } from "../pages/ui";
import { annotate } from "./annotate";
import { captureWindow, drawMarkers, encode } from "./capture";
import { recentErrors } from "./errors";
import { feedbackPage, shown } from "./hooks";
import { pickLabel, pickThings, type Picked } from "./pick";

const KINDS: { value: FeedbackKind; label: string; placeholder: string }[] = [
  { value: "bug", label: "Bug", placeholder: "What happened, and what did you expect?" },
  { value: "idea", label: "Idea", placeholder: "What would make SharedCopper better for you?" },
  { value: "question", label: "Question", placeholder: "What would you like to know?" },
  { value: "other", label: "Other", placeholder: "Tell us what's on your mind." },
];

/** A section of details the sender may include. */
interface Detail {
  key: string;
  label: string;
  about: string;
  on: boolean;
  value(): unknown;
}

interface Shot {
  blob: Blob;
  url: string;
}

let config: Promise<{ feedback: FeedbackConfig; revision: string | null }> | null = null;

/** What this server offers (GET /api/feedback) and the app's revision (/health), asked once. */
function loadConfig() {
  config ??= Promise.all([
    fetch("/api/feedback", { headers: { accept: "application/json" } }).then(async (r) => {
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `${r.status} ${r.statusText}`);
      return (await r.json()) as FeedbackConfig;
    }),
    fetch("/health")
      .then((r) => r.json() as Promise<{ revision?: string | null }>)
      .then((b) => b.revision ?? null)
      .catch(() => null),
  ]).then(([feedback, revision]) => ({ feedback, revision }));
  config.catch(() => (config = null));
  return config;
}

/** Two frames: the page has drawn without the dialog. */
const repainted = () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

const ICON_X = `<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>`;

const iconButton = (label: string, attrs: Record<string, string> = {}) => {
  const b = h("button", { type: "button", className: "fb-icon-btn", "aria-label": label, ...attrs });
  b.innerHTML = ICON_X;
  return b;
};

class FeedbackDialog {
  readonly dialog: HTMLDialogElement;
  private kind: FeedbackKind = "bug";
  private shots: Shot[] = [];
  private picks: Picked[] = [];
  private readonly details: Detail[];
  private fileOn = false;
  private upstream = false;
  private reply = false;
  private busy = false;

  private readonly form: HTMLFormElement;
  private readonly text: HTMLTextAreaElement;
  private readonly counter: HTMLSpanElement;
  private readonly shotList: HTMLUListElement;
  private readonly pickList: HTMLUListElement;
  private readonly addShot: HTMLButtonElement;
  private readonly point: HTMLButtonElement;
  private readonly error: HTMLParagraphElement;
  private readonly send: HTMLButtonElement;
  private readonly detailBox: HTMLDivElement;
  private readonly upstreamBox: HTMLDivElement;
  private readonly note: HTMLParagraphElement;

  constructor(private readonly cfg: { feedback: FeedbackConfig; revision: string | null }) {
    const page = feedbackPage();
    this.details = [
      {
        key: "app",
        label: "App and page",
        about: "SharedCopper's version, the page's title, and the open document's IDs.",
        on: true,
        value: () => ({ revision: cfg.revision, page: location.pathname + location.search, title: document.title, ...(page?.app() ?? {}) }),
      },
      {
        key: "browser",
        label: "Browser and device",
        about: "Your browser, system, screen and window size, language, and time zone.",
        on: true,
        value: () => ({
          userAgent: navigator.userAgent,
          platform: (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform,
          languages: [...navigator.languages],
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          screen: `${screen.width}×${screen.height}`,
          window: `${innerWidth}×${innerHeight}`,
          pixelRatio: devicePixelRatio,
          touchPoints: navigator.maxTouchPoints,
          colorScheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
        }),
      },
      {
        key: "graphics",
        label: "Graphics",
        about: "Whether WebGPU works, the renderer in use, and your GPU.",
        on: true,
        value: () => ({ webgpu: "gpu" in navigator, ...(page?.graphics() ?? {}) }),
      },
      {
        key: "errors",
        label: "Recent errors",
        about: "The last errors this page logged (up to 20).",
        on: true,
        value: () => recentErrors(),
      },
      ...(page?.collab()
        ? [
            {
              key: "collab",
              label: "Live session",
              about: "The connection, how many people are here, and the sizes of recent edits (not what they changed).",
              on: true,
              value: () => page.collab(),
            },
          ]
        : []),
    ];

    const kinds = segmented<FeedbackKind>("Kind of feedback", KINDS, this.kind, (v) => {
      this.kind = v;
      this.text.placeholder = KINDS.find((k) => k.value === v)!.placeholder;
    });
    kinds.el.id = "fb-kind";
    this.text = h("textarea", { id: "fb-text", rows: 5, maxlength: FEEDBACK_LIMITS.text, required: true, placeholder: KINDS[0].placeholder, spellcheck: "true" });
    this.counter = h("span", { className: "fb-counter", id: "fb-counter" });
    this.text.setAttribute("aria-describedby", "fb-counter");
    this.text.addEventListener("input", () => this.count());
    this.addShot = h("button", { type: "button", className: "fb-btn", id: "fb-add-shot", text: "Add screenshot" });
    this.point = h("button", { type: "button", className: "fb-btn", id: "fb-point", text: "Point at something" });
    this.addShot.addEventListener("click", () => void this.screenshot());
    this.point.addEventListener("click", () => void this.pointAt());
    this.shotList = h("ul", { className: "fb-shots", "aria-label": "Screenshots" });
    this.pickList = h("ul", { className: "fb-picks", "aria-label": "Things you pointed at" });
    this.detailBox = h("div", { className: "fb-details" });
    this.upstreamBox = h("div", { className: "fb-upstream" });
    this.note = h("p", { className: "fb-note" });
    this.error = h("p", { className: "fb-error", role: "alert" });
    this.send = h("button", { type: "submit", className: "fb-btn fb-primary", id: "fb-send", text: "Send" });
    const cancel = h("button", { type: "button", className: "fb-btn", text: "Cancel" });
    cancel.addEventListener("click", () => this.dialog.close());
    const close = iconButton("Close");
    close.addEventListener("click", () => this.dialog.close());

    this.form = h(
      "form",
      { method: "dialog", noValidate: true },
      h("div", { className: "fb-head" }, h("h2", { id: "fb-title", text: "Send feedback" }), close),
      h(
        "div",
        { className: "fb-body" },
        h("div", { className: "fb-field" }, h("span", { className: "fb-label", id: "fb-kind-label", text: "Kind" }), kinds.el),
        h("div", { className: "fb-field" }, h("label", { className: "fb-label", for: "fb-text", text: "Your message" }), this.text, this.counter),
        h(
          "section",
          { className: "fb-section", "aria-labelledby": "fb-attach-title" },
          h("h3", { id: "fb-attach-title", text: "Attachments" }),
          h("div", { className: "fb-row" }, this.addShot, this.point),
          h("p", { className: "fb-hint", text: "Screenshots show this window without the dialog; you can highlight or black out parts first." }),
          this.shotList,
          this.pickList,
        ),
        h("section", { className: "fb-section", "aria-labelledby": "fb-details-title" }, h("h3", { id: "fb-details-title", text: "Details to include" }), this.detailBox),
        this.upstreamBox,
        this.note,
      ),
      this.error,
      h("div", { className: "fb-actions" }, cancel, this.send),
    );
    kinds.el.setAttribute("aria-labelledby", "fb-kind-label");
    kinds.el.removeAttribute("aria-label");
    this.form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.submit();
    });
    this.dialog = h("dialog", { id: "feedback-dialog", className: "fb fb-dialog", "data-feedback-ui": true, "aria-labelledby": "fb-title" }, this.form);
    // Keep the page's shortcuts away from the dialog
    this.dialog.addEventListener("keydown", (e) => e.stopPropagation());
    document.body.append(this.dialog);
    this.renderDetails();
    this.renderUpstream();
    this.renderAttachments();
    this.count();
  }

  open() {
    this.error.textContent = "";
    // (The page may have changed since the dialog was made: its file, its errors)
    this.renderDetails();
    if (!this.dialog.open) this.dialog.showModal();
    this.text.focus();
  }

  private count() {
    this.counter.textContent = `${this.text.value.length.toLocaleString("en-US")} / ${FEEDBACK_LIMITS.text.toLocaleString("en-US")} characters`;
  }

  private renderDetails() {
    const page = feedbackPage();
    const file = page?.file() ?? null;
    if (!file) this.fileOn = false;
    const rows = this.details.map((d) => this.detailRow(d.label + (d.key === "errors" ? ` (${recentErrors().length})` : ""), d.about, d.on, (on) => (d.on = on), () => JSON.stringify(d.value(), null, 2), d.key));
    if (file)
      rows.push(
        this.detailRow(file.label, `${file.name}, as it is now. Off by default.`, this.fileOn, (on) => (this.fileOn = on), null, "file"),
      );
    this.detailBox.replaceChildren(...rows);
  }

  /** A detail's switch, with a disclosure that shows exactly what it sends (@a show: its JSON, null: none). */
  private detailRow(label: string, about: string, on: boolean, set: (on: boolean) => void, show: (() => string) | null, key: string) {
    const sw = toggle(label, on, set);
    sw.el.classList.add("fb-switch");
    sw.el.querySelector("button")!.id = `fb-detail-${key}`;
    const row = h("div", { className: "fb-detail" }, sw.el, h("p", { className: "fb-hint", text: about }));
    if (show) {
      const pre = h("pre", { className: "fb-pre", id: `fb-show-${key}`, hidden: true, tabindex: 0 });
      const b = h("button", { type: "button", className: "fb-link", "aria-expanded": "false", "aria-controls": pre.id, "aria-label": `Show what's sent for ${label}`, text: "Show what's sent" });
      b.addEventListener("click", () => {
        const open = pre.hidden;
        if (open) pre.textContent = show();
        pre.hidden = !open;
        b.setAttribute("aria-expanded", String(open));
        b.textContent = open ? "Hide" : "Show what's sent";
        b.setAttribute("aria-label", `${open ? "Hide" : "Show"} what's sent for ${label}`);
      });
      row.append(b, pre);
    }
    return row;
  }

  private renderUpstream() {
    if (!this.cfg.feedback.upstream) {
      this.upstreamBox.replaceChildren();
      this.renderNote();
      return;
    }
    const reply = toggle("Let the developers reply to me (sends my email)", this.reply, (on) => (this.reply = on));
    reply.el.classList.add("fb-switch", "fb-nested");
    reply.el.querySelector("button")!.id = "fb-reply";
    reply.el.hidden = !this.upstream;
    const up = toggle("Also send a copy to the SharedCopper developers", this.upstream, (on) => {
      this.upstream = on;
      reply.el.hidden = !on;
      if (!on) {
        this.reply = false;
        reply.set(false);
      }
      this.renderNote();
    });
    up.el.classList.add("fb-switch");
    up.el.querySelector("button")!.id = "fb-upstream";
    this.upstreamBox.replaceChildren(up.el, h("p", { className: "fb-hint", text: "The copy goes to sharedcopper.com with your message, what you include above (a file over 10 MB stays here), and this server's and page's addresses. Your name isn't in it, and your email is only if you let them reply." }), reply.el);
    this.renderNote();
  }

  private renderNote() {
    const admins = "Your feedback goes to this server's admins, with your name, email, and this page's address";
    this.note.textContent = this.upstream ? `${admins}, and a copy goes to the SharedCopper developers.` : `${admins}.`;
  }

  private renderAttachments() {
    this.shotList.replaceChildren(
      ...this.shots.map((s, i) => {
        const remove = iconButton(`Remove screenshot ${i + 1}`);
        remove.addEventListener("click", () => {
          URL.revokeObjectURL(s.url);
          this.shots.splice(i, 1);
          this.renderAttachments();
          this.addShot.focus();
        });
        return h("li", { className: "fb-shot" }, h("img", { src: s.url, alt: `Screenshot ${i + 1}` }), h("span", { text: `Screenshot ${i + 1}` }), remove);
      }),
    );
    this.pickList.replaceChildren(
      ...this.picks.map((p, i) => {
        const remove = iconButton(`Remove item ${i + 1}: ${pickLabel(p.pick)}`);
        remove.addEventListener("click", () => {
          this.picks.splice(i, 1);
          this.renderAttachments();
          this.point.focus();
        });
        return h("li", { className: "fb-chip" }, h("span", { className: "fb-chip-n", "aria-hidden": "true", text: String(i + 1) }), h("span", { text: pickLabel(p.pick) }), remove);
      }),
    );
    this.addShot.disabled = this.shots.length >= FEEDBACK_LIMITS.screenshots;
    this.addShot.textContent = this.shots.length ? `Add screenshot (${this.shots.length} of ${FEEDBACK_LIMITS.screenshots})` : "Add screenshot";
    this.point.disabled = this.picks.length >= FEEDBACK_LIMITS.picks;
    this.point.textContent = this.picks.length ? `Point at something (${this.picks.length} of ${FEEDBACK_LIMITS.picks})` : "Point at something";
  }

  /** The dialog steps aside for @a f (a capture, picking), then comes back. */
  private async aside(f: () => Promise<void>) {
    this.error.textContent = "";
    this.dialog.close();
    try {
      await repainted();
      await f();
    } catch (e) {
      this.error.textContent = (e as Error).message;
    } finally {
      if (!this.dialog.open) this.dialog.showModal();
      this.renderAttachments();
    }
  }

  private screenshot() {
    return this.aside(async () => {
      const surfaces = feedbackPage()?.surfaces().filter((s) => shown(s.canvas)) ?? [];
      const { canvas, scale } = await captureWindow(surfaces);
      drawMarkers(
        canvas,
        scale,
        this.picks.flatMap((p, i) => {
          const box = p.box();
          return box ? [{ n: i + 1, box }] : [];
        }),
      );
      const marked = await annotate(canvas);
      if (!marked) return;
      const blob = await encode(marked);
      this.shots.push({ blob, url: URL.createObjectURL(blob) });
    }).then(() => this.addShot.focus());
  }

  private pointAt() {
    return this.aside(() =>
      pickThings({
        surfaces: feedbackPage()?.surfaces().filter((s) => shown(s.canvas)) ?? [],
        count: () => this.picks.length,
        max: FEEDBACK_LIMITS.picks,
        onPick: (p) => this.picks.push(p),
      }),
    ).then(() => this.point.focus());
  }

  private async submit() {
    if (this.busy) return;
    const text = this.text.value.trim();
    if (!text) {
      this.error.textContent = "Write a message first.";
      this.text.focus();
      return;
    }
    this.busy = true;
    this.send.disabled = true;
    this.send.textContent = "Sending…";
    this.error.textContent = "";
    try {
      const metadata: Record<string, unknown> = {};
      for (const d of this.details) if (d.on) metadata[d.key] = d.value();
      const body: FeedbackSubmit = {
        kind: this.kind,
        text,
        page: location.pathname + location.search,
        picks: this.picks.map((p) => p.pick),
        metadata,
        upstream: this.upstream,
        reply: this.upstream && this.reply,
      };
      const form = new FormData();
      form.set("feedback", JSON.stringify(body));
      this.shots.forEach((s, i) => form.set(`screenshot-${i}`, s.blob, `screenshot-${i}.${s.blob.type === "image/png" ? "png" : "webp"}`));
      const file = this.fileOn ? feedbackPage()?.file() : null;
      if (file) {
        const r = await fetch(file.url);
        if (!r.ok) throw new Error(`Couldn't get a copy of ${file.name} (${r.status} ${r.statusText}).`);
        const blob = await r.blob();
        if (blob.size > FEEDBACK_LIMITS.fileBytes)
          throw new Error(`${file.name} is larger than ${FEEDBACK_LIMITS.fileBytes >> 20} MB. Turn off “${file.label}” to send the rest.`);
        form.set("file", blob, file.name);
      }
      const r = await fetch("/api/feedback", { method: "POST", body: form, headers: { accept: "application/json" } });
      const answer = (await r.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!r.ok) throw new Error(answer.error ?? `${r.status} ${r.statusText}`);
      this.thanks(answer.id ?? "");
    } catch (e) {
      this.error.textContent = (e as Error).message;
    } finally {
      this.busy = false;
      this.send.disabled = false;
      this.send.textContent = "Send";
    }
  }

  /** Sent: say so, and start the next one empty. */
  private thanks(id: string) {
    for (const s of this.shots) URL.revokeObjectURL(s.url);
    this.shots = [];
    this.picks = [];
    this.text.value = "";
    this.count();
    this.renderAttachments();
    const done = h("button", { type: "button", className: "fb-btn fb-primary", id: "fb-thanks-close", text: "Close" });
    const panel = h(
      "div",
      { className: "fb-thanks", role: "status" },
      h("h2", { id: "fb-thanks-title", text: "Feedback sent" }),
      h("p", {}, "Thanks. Its reference is ", h("code", { id: "fb-thanks-id", text: id }), "."),
      h("div", { className: "fb-actions" }, done),
    );
    this.form.hidden = true;
    this.dialog.setAttribute("aria-labelledby", "fb-thanks-title");
    this.dialog.append(panel);
    const restore = () => {
      panel.remove();
      this.form.hidden = false;
      this.dialog.setAttribute("aria-labelledby", "fb-title");
    };
    done.addEventListener("click", () => this.dialog.close());
    this.dialog.addEventListener("close", restore, { once: true });
    done.focus();
  }
}

let dialog: FeedbackDialog | null = null;

/** Open the Send feedback dialog (made on first use; a draft stays until it's sent). */
export async function openFeedback() {
  dialog ??= new FeedbackDialog(await loadConfig());
  dialog.open();
}
