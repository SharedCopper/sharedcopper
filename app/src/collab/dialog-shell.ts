// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The page's modal dialog in its look: a form with a title, a body, an inline error line, Cancel and
// OK (the placement dialogs, Delete board/project). No alert/confirm: errors show in the dialog.

import { helpLink, type HelpTopic } from "../help";

/** A modal dialog shell in the page's look: a form, an inline error line, Cancel and OK. */
export class DialogShell {
  readonly dialog: HTMLDialogElement;
  readonly form: HTMLFormElement;
  readonly body: HTMLDivElement;
  readonly error: HTMLDivElement;
  readonly ok: HTMLButtonElement;
  readonly cancel: HTMLButtonElement;
  private busy = false;

  /** @a help: the user guide's section for this dialog (a help button in its heading). */
  constructor(id: string, title: string, okLabel: string, private readonly submit: () => Promise<boolean>, help?: HelpTopic) {
    this.dialog = document.createElement("dialog");
    this.dialog.id = id;
    this.dialog.className = "place-dialog";
    this.dialog.setAttribute("aria-labelledby", `${id}-title`);
    this.form = document.createElement("form");
    this.form.method = "dialog";
    const head = document.createElement("div");
    head.className = "dialog-head";
    const h = document.createElement("h3");
    h.id = `${id}-title`;
    h.textContent = title;
    head.append(h);
    if (help) head.append(helpLink(help, title));
    this.body = document.createElement("div");
    this.body.className = "dlg-stack";
    this.error = document.createElement("div");
    this.error.className = "dlg-error";
    this.error.setAttribute("role", "alert");
    const actions = document.createElement("div");
    actions.className = "dlg-actions";
    this.cancel = document.createElement("button");
    this.cancel.type = "button";
    this.cancel.textContent = "Cancel";
    this.cancel.addEventListener("click", () => this.dialog.close("cancel"));
    this.ok = document.createElement("button");
    this.ok.type = "submit";
    this.ok.className = "primary-btn";
    this.ok.textContent = okLabel;
    actions.append(this.cancel, this.ok);
    this.form.append(head, this.body, this.error, actions);
    this.dialog.append(this.form);
    this.form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (this.busy) return;
      this.busy = true;
      this.error.textContent = "";
      void this.submit()
        .then((done) => {
          if (done) this.dialog.close("ok");
        })
        .catch((err) => (this.error.textContent = String(err)))
        .finally(() => (this.busy = false));
    });
    // Keep the page's shortcuts away from the dialog
    this.dialog.addEventListener("keydown", (e) => e.stopPropagation());
    document.body.append(this.dialog);
  }

  open() {
    this.error.textContent = "";
    if (!this.dialog.open) this.dialog.showModal();
    // Its first control; with none, its main button (Cancel, when that one deletes), not the heading's help link
    const first = [...this.body.querySelectorAll<HTMLElement>("input:not(:disabled), button:not(:disabled)")].find((el) => el.getClientRects().length);
    (first ?? (this.ok.disabled || this.ok.classList.contains("danger-btn") ? this.cancel : this.ok)).focus();
  }

  /** Resolves with the dialog's return value when it closes. */
  closed() {
    return new Promise<string>((resolve) => this.dialog.addEventListener("close", () => resolve(this.dialog.returnValue), { once: true }));
  }
}
