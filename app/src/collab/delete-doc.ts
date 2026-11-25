// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Deleting a board or a project (DELETE /api/boards/<id>, /api/projects/<id>): the request and its
// wording, shared with the list page, and the editor's Delete board… / Delete project… dialog. The
// server moves the files to its trash and tells every open page ("This board was deleted. …"). A
// project's board is deleted with its project, never alone (the server answers 409).

import type { DeletedDoc } from "./protocol";
import { DialogShell } from "./dialog-shell";

export type DeletableKind = "board" | "project";

/** What a page whose board (or project) was deleted says (collab/session.ts). */
export const deletedNotice = (kind: DeletableKind) => `This ${kind} was deleted. An admin can restore it.`;

/** What a page offers to delete: the board, or the project it belongs to. */
export interface DeleteTarget {
  kind: DeletableKind;
  id: string;
  /** As the page shows it (its title, else its file name). */
  name: string;
  /** A project: whether it has a board (that goes with it, as its schematic does). */
  hasBoard?: boolean;
}

/** The server refused (its status, its reason, and for a project's board the project). */
export class DeleteRefused extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    readonly project: { name: string; title: string | null } | null,
  ) {
    super(`${reason} (HTTP ${status})`);
  }
}

/** The request never got an answer. */
export class DeleteUnreachable extends Error {}

/** Delete it on the server; throws DeleteRefused or DeleteUnreachable. */
export async function deleteDocument(kind: DeletableKind, id: string): Promise<DeletedDoc[]> {
  let res: Response;
  try {
    res = await fetch(`/api/${kind === "board" ? "boards" : "projects"}/${encodeURIComponent(id)}`, { method: "DELETE" });
  } catch (err) {
    throw new DeleteUnreachable(String(err));
  }
  const body = (await res.json().catch(() => null)) as {
    deleted?: DeletedDoc[];
    error?: string;
    project?: { name: string; title: string | null };
  } | null;
  if (!res.ok || !body?.deleted) throw new DeleteRefused(res.status, body?.error ?? (res.statusText || "no reason given"), body?.project ?? null);
  return body.deleted;
}

/** The confirm's question: what goes, for whom. */
export function deletePrompt(t: DeleteTarget) {
  if (t.kind === "board") return `Delete "${t.name}"? This removes it for everyone.`;
  return `Delete "${t.name}" with its ${t.hasBoard ? "board and schematic" : "schematic"}? This removes them for everyone.`;
}

/** After a delete: the list page's status line. */
export const deletedStatus = (name: string) => `Deleted "${name}". An admin can restore it.`;

/** Why a delete of @a name failed, for the row or the dialog. */
export function deleteFailure(name: string, err: unknown) {
  if (err instanceof DeleteUnreachable) return `Could not delete "${name}": server unreachable.`;
  if (err instanceof DeleteRefused) {
    if (err.status === 404) return `"${name}" was already deleted.`;
    if (err.status === 409 && err.project) return `"${name}" belongs to project "${err.project.title || err.project.name}". Delete the project instead.`;
    return `Could not delete "${name}" (HTTP ${err.status}): ${err.reason}`;
  }
  return `Could not delete "${name}": ${err instanceof Error ? err.message : String(err)}`;
}

/**
 * The editor's Delete board… / Delete project…: the question with Cancel and Delete board (or
 * project); Esc cancels. A refusal shows in the dialog; after a delete, @a onDeleted gets the page's
 * notice ("This board was deleted. An admin can restore it.").
 */
export class DeleteDialog {
  private readonly shell: DialogShell;
  private readonly question: HTMLParagraphElement;
  private readonly okLabel: string;

  constructor(
    private readonly target: DeleteTarget,
    private readonly onDeleted: (notice: string) => void,
  ) {
    this.okLabel = `Delete ${target.kind}`;
    this.shell = new DialogShell("delete-doc-dialog", this.okLabel, this.okLabel, () => this.apply());
    this.shell.dialog.classList.add("delete-dialog");
    this.shell.ok.className = "danger-btn";
    this.question = document.createElement("p");
    this.question.className = "dlg-question";
    this.shell.body.append(this.question);
  }

  get kind() {
    return this.target.kind;
  }

  open() {
    this.question.textContent = deletePrompt(this.target);
    this.shell.ok.disabled = false;
    this.shell.ok.textContent = this.okLabel;
    this.shell.open();
    // The safe choice has the focus: Enter alone does not delete
    this.shell.form.querySelector<HTMLButtonElement>('button[type="button"]')?.focus();
  }

  private async apply() {
    this.shell.ok.disabled = true;
    this.shell.ok.textContent = "Deleting…";
    try {
      const deleted = await deleteDocument(this.target.kind, this.target.id);
      this.onDeleted(deletedNotice(deleted[0]?.kind ?? this.target.kind));
      return true;
    } catch (err) {
      this.shell.ok.disabled = false;
      this.shell.ok.textContent = this.okLabel;
      this.shell.error.textContent = deleteFailure(this.target.name, err);
      return false;
    }
  }
}
