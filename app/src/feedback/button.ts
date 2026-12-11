// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The Send feedback button (plans/app-feedback.md): in the editor's toolbar (#feedback-btn, index.html) and in the
// header the other pages share (pages/menu.ts), for signed-in users. The dialog (dialog.ts, with the screenshot
// library) loads on the first click.

const ICON = `<svg class="ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/><path d="M5.5 6.2h5M5.5 8.2h3"/></svg>`;

/** Open the dialog (loading it the first time). */
export async function openFeedbackDialog() {
  const { openFeedback } = await import("./dialog");
  await openFeedback();
}

function wire(b: HTMLButtonElement) {
  b.addEventListener("click", () => {
    b.disabled = true;
    openFeedbackDialog()
      .catch((e) => {
        // (Said beside the button, and logged: the dialog that would show errors didn't open)
        console.error("feedback: the dialog didn't open:", e);
        let note = b.nextElementSibling;
        if (!note?.classList.contains("feedback-error")) {
          note = Object.assign(document.createElement("span"), { className: "feedback-error" });
          note.setAttribute("role", "alert");
          b.after(note);
        }
        note.textContent = `Feedback isn't available: ${(e as Error).message ?? e}`;
      })
      .finally(() => (b.disabled = false));
  });
  return b;
}

/** A Feedback button for the shared header (pages/menu.ts). */
export function feedbackButton(): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.id = "feedback-btn";
  b.className = "feedback-btn small";
  b.setAttribute("aria-haspopup", "dialog");
  // (Its text hides on phones: the name stays)
  b.setAttribute("aria-label", "Send feedback");
  b.innerHTML = `${ICON}<span>Feedback</span>`;
  return wire(b);
}

/** The editor's toolbar button (index.html #feedback-btn): shown when @a signedIn. */
export function editorFeedbackButton(signedIn: boolean) {
  const b = document.getElementById("feedback-btn") as HTMLButtonElement | null;
  if (!b || b.dataset.wired) return;
  b.dataset.wired = "1";
  b.hidden = !signedIn;
  if (signedIn) wire(b);
}
