// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Jobsets: a project's jobsets (jobset.ts), each a list of jobs and the downloads that get their files. Running one shows how
// each job goes, and goes on when the dialog is closed. A row's pencil opens what can be changed there; a change is saved by
// itself. Exports with options of their own are added from their dialogs (add()), which have the options already.

import "./jobsets.css";
import { formatBytes } from "../bytes";
import { Segmented, Switch } from "../collab/controls";
import { DialogShell } from "../collab/dialog-shell";
import { plural } from "../collab/history-report";
import { PopupMenu, type MenuItem } from "../collab/menu";
import { icon, type IconName } from "../icons";
import { h } from "../pages/ui";
import { listFiles, readFile, saveTextFile } from "../project-file-io";
import { saveBlob } from "../save-blob";
import { attachTooltip } from "../tooltip";
import { zipFiles } from "../zip";
import {
  destinationFiles,
  destinationTitle,
  downloadName,
  JOBSET_EXT,
  jobsFor,
  jobTitle,
  jobTypeName,
  newDestination,
  newJobset,
  parseJobset,
  runJobset,
  withMovedJob,
  withoutJob,
  writeJobset,
  type Destination,
  type Job,
  type JobRun,
  type Jobset,
  type JobsetAt,
  type JobsetReply,
} from "./jobset";
import { textVariables, type PathVariables } from "./paths";

/** An export with its options, as its dialog asks the server for it. */
export interface ExportRequest {
  of: "board" | "schematic";
  command: string;
  params: string;
  /** What of the job's settings no option of kicad-cli's says. */
  settings?: Record<string, unknown>;
}

export interface JobsetsDeps {
  project: { id: string; name: string };
  /** Whoever is here may change the project. */
  write: boolean;
  /** Resolves once the server has this page's edits. */
  settled(): Promise<unknown>;
  /** The dialogs that jobs are added from: their names, and what opens them. */
  exports: { label: string; open(): void }[];
  hasBoard: boolean;
  say(text: string): void;
}

interface OpenJobset {
  path: string;
  set: Jobset;
  /** The file, as it was read or saved last. */
  saved: string;
}

const CHANGED = "Somebody else changed this jobset, so your last change wasn't saved. This is their version.";
const nameOf = (path: string) => path.replace(/^.*\//, "").replace(JOBSET_EXT, "");
const unsaved = ({ set, saved }: OpenJobset) => !saved || writeJobset(set) !== writeJobset(parseJobset(saved));
/** Jobs with no dialog of their own, and what they start with. */
const PLAIN: [type: string, board: boolean, settings: Record<string, unknown>][] = [
  ["pcb_drc", true, { fail_on_error: true, parity: true }],
  ["sch_erc", false, { fail_on_error: true }],
  ["special_archive", false, {}],
];
const STATES: Record<JobRun["state"], [IconName, string]> = {
  waiting: ["more", "Waiting"],
  running: ["refresh", "Running…"],
  done: ["check", "Done"],
  failed: ["warning", "Failed"],
  "left out": ["minus", "Skipped"],
  stopped: ["stop", "Stopped"],
};

export class JobsetsDialog {
  /** How the last run's jobs went (tests read it). */
  readonly runs = new Map<string, JobRun>();
  /** The last download (tests read it). */
  last: { name: string; size: number } | null = null;
  /** The project's; none of them until they were read. */
  private sets: OpenJobset[] = [];
  private loaded = false;
  private at = 0;
  private stop: AbortController | null = null;
  /** The run is of these destinations. */
  private asked: Destination[] = [];
  /** The job or destination whose row shows what can be changed. */
  private editing: string | null = null;
  /** The jobs whose messages are open. */
  private readonly unfolded = new Set<string>();
  private vars: PathVariables;
  private saving: Promise<void> = Promise.resolve();
  private saveSoon: ReturnType<typeof setTimeout> | undefined;
  private readonly shell: DialogShell;
  private readonly main = h("div", { className: "jobsets" });
  private readonly status = h("div", { className: "dlg-note", role: "status" });
  private readonly bar = h("div", { className: "dlg-progress", role: "progressbar", "aria-label": "Run" });
  private readonly menu: PopupMenu;

  constructor(private readonly deps: JobsetsDeps) {
    this.vars = { project: deps.project.name, text: {} };
    this.shell = new DialogShell("jobsets", "Jobsets", "Run", async () => (this.stop ? this.stopRun() : void this.run(this.current?.set.outputs ?? []), false), "jobsets");
    this.shell.dialog.classList.add("jobsets-dialog");
    this.shell.cancel.textContent = "Close";
    this.shell.body.append(this.main, h("div", { className: "jobsets-foot" }, this.bar, this.status));
    this.shell.dialog.addEventListener("close", () => void this.save());
    this.menu = new PopupMenu(this.shell.dialog);
  }

  private get current(): OpenJobset | undefined {
    return this.sets[this.at];
  }

  get shown() {
    return this.shell.dialog.open;
  }

  async open() {
    this.render();
    this.shell.open();
    if (this.stop) return;
    if (!this.runs.size) this.status.textContent = "";
    await this.read();
  }

  /** The project's jobsets as they are now, and the variables their paths may name. */
  private async read() {
    try {
      const { id, name } = this.deps.project;
      const files = await listFiles(id);
      const was = this.current?.path;
      const [pro, ...texts] = await Promise.all(
        [`${name}.kicad_pro`, ...files.filter((f) => f.path.endsWith(JOBSET_EXT)).map((f) => f.path)].map(async (path) => ({ path, data: await readFile(id, path) })),
      );
      this.vars = { project: name, text: textVariables(pro.data && new Uint8Array(pro.data)) };
      const sets: OpenJobset[] = [];
      for (const { path, data } of texts) {
        if (!data) continue;
        const saved = new TextDecoder().decode(data);
        try {
          sets.push({ path, set: parseJobset(saved), saved });
        } catch (e) {
          this.shell.error.textContent = `${path} can't be read: ${(e as Error).message}`;
        }
      }
      const same = JSON.stringify(sets.map((s) => s.saved)) === JSON.stringify(this.sets.map((s) => s.saved));
      if (same && this.loaded) return;
      this.runs.clear();
      this.sets = sets;
      this.at = Math.max(0, sets.findIndex((s) => s.path === was));
      this.loaded = true;
    } catch (e) {
      this.shell.error.textContent = (e as Error).message;
    }
    this.render();
  }

  /** One of the files changed: show it as it is now, but not over what is being changed here (saving that says so). */
  filesChanged() {
    const { activeElement: at } = document;
    const typing = at instanceof HTMLInputElement && this.shell.dialog.contains(at) && at.value !== at.defaultValue;
    if (this.shown && !this.stop && !typing && !this.sets.some(unsaved)) void this.read();
  }

  // ---- Changing it

  /** Change the jobset shown; it is saved a moment later, with what else changes until then. */
  private change(set: Jobset) {
    this.current!.set = set;
    this.shell.error.textContent = "";
    this.render();
    clearTimeout(this.saveSoon);
    this.saveSoon = setTimeout(() => void this.save(), 1200);
  }

  /** Save what changed. */
  private save(): Promise<void> {
    clearTimeout(this.saveSoon);
    this.saving = this.saving.then(async () => {
      for (const open of this.sets) {
        if (!unsaved(open)) continue;
        const text = writeJobset(open.set);
        try {
          await saveTextFile(this.deps.project.id, open.path, text, open.saved, CHANGED);
          open.saved = text;
        } catch (e) {
          if ((e as Error).message === CHANGED) await this.read();
          this.shell.error.textContent = (e as Error).message;
          if (!this.shown) this.deps.say((e as Error).message);
        }
      }
    });
    return this.saving;
  }

  private create() {
    const names = new Set(this.sets.map((s) => nameOf(s.path).toLowerCase()));
    let name = this.deps.project.name;
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${this.deps.project.name} ${n}`;
    this.sets.push({ path: `${name}${JOBSET_EXT}`, set: newJobset(), saved: "" });
    this.at = this.sets.length - 1;
    this.runs.clear();
    this.change(this.current!.set);
  }

  /** Add an export, with its options, to a jobset (@a at: which of jobsets(); none: a new one). Returns the jobset's name. */
  async add({ settings, ...request }: ExportRequest, at: number): Promise<string> {
    await this.deps.settled();
    const res = await fetch(`/api/projects/${encodeURIComponent(this.deps.project.id)}/job/entry`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request) });
    const answer = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as { type: string; settings: Record<string, unknown>; error?: string };
    if (!res.ok) throw new Error(answer.error ?? `HTTP ${res.status}`);
    if (at < this.sets.length) this.at = at;
    else this.create();
    this.addJob(answer.type, { ...answer.settings, ...settings });
    this.shell.error.textContent = "";
    await this.save();
    if (this.shell.error.textContent) throw new Error(this.shell.error.textContent);
    return nameOf(this.current!.path);
  }

  /** The names of the project's jobsets, read again. */
  async jobsets(): Promise<string[]> {
    if (!this.stop) await this.read();
    return this.sets.map((s) => nameOf(s.path));
  }

  private addJob(type: string, settings: Record<string, unknown>) {
    const { set } = this.current!;
    this.change({ ...set, jobs: [...set.jobs, { id: crypto.randomUUID(), type, description: "", settings }] });
  }

  private changeJob(job: Job, change: Partial<Job>) {
    const { set } = this.current!;
    if (change.settings) this.runs.delete(job.id);
    this.change({ ...set, jobs: set.jobs.map((j) => (j.id === job.id ? { ...j, ...change } : j)) });
  }

  private changeDestination(d: Destination, change: Partial<Destination>) {
    const { set } = this.current!;
    this.change({ ...set, outputs: set.outputs.map((o) => (o.id === d.id ? { ...o, ...change } : o)) });
  }

  // ---- Running it

  private stopRun() {
    this.stop?.abort();
    this.status.textContent = "Stopping after this job…";
  }

  private async run(destinations: Destination[]) {
    const open = this.current;
    if (!open || this.stop) return;
    const stop = (this.stop = new AbortController());
    this.asked = destinations;
    this.editing = null;
    this.shell.error.textContent = "";
    this.status.textContent = "Getting ready…";
    this.render();
    await this.save();
    await this.deps.settled();
    const url = `/api/projects/${encodeURIComponent(this.deps.project.id)}/job`;
    const send = async ({ type, settings }: Job, at?: JobsetAt) => {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ type, settings, at }) });
      const answer = (await res.json().catch(() => ({ error: `HTTP ${res.status}` }))) as JobsetReply;
      if (!res.ok) throw new Error(answer.error ?? `HTTP ${res.status}`);
      return answer;
    };
    await runJobset(open.set, destinations, this.runs, send, () => this.render(), stop.signal);
    this.stop = null;
    const all = [...this.runs.values()];
    const violations = all.filter((r) => r.violations).length;
    const failed = all.filter((r) => r.state === "failed").length - violations;
    const found = violations ? ` Violations in ${plural(violations, "check")}.` : "";
    this.status.textContent = stop.signal.aborted ? "Stopped." : failed ? `${plural(failed, "job")} of ${all.length} failed.${found}` : found ? `Done.${found}` : all.length ? "All jobs are done." : "This jobset has no jobs yet.";
    this.render();
    // One download is what was asked for; of several, each has its button
    if (!stop.signal.aborted && destinations.length === 1) this.download(open.set, destinations[0]);
    if (!this.shown) this.deps.say(`${nameOf(open.path)}: ${this.status.textContent}`);
  }

  private download(set: Jobset, d: Destination) {
    const { files, error } = destinationFiles(set, d, this.runs);
    if (error) return;
    const [first] = files;
    const single = files.size === 1 && d.type !== "archive";
    const name = single ? first[0].split("/").pop()! : `${downloadName(d, this.vars)}.zip`;
    const blob = new Blob([single ? first[1] : (zipFiles([...files].map(([name, data]) => ({ name, data }))) as Uint8Array<ArrayBuffer>)]);
    saveBlob(blob, name);
    this.last = { name, size: blob.size };
    this.status.textContent = `Downloaded ${name}`;
  }

  // ---- What it shows

  private render() {
    const open = this.current;
    const running = !!this.stop;
    const focus = this.shell.dialog.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined;
    const parts: HTMLElement[] = [];
    if (this.sets.length > 1 || (this.sets.length && this.deps.write)) {
      const tabs = new Segmented("Jobset", this.sets.map((s, i): [string, string] => [String(i), nameOf(s.path)]), String(this.at), (v) => {
        this.at = Number(v);
        this.editing = null;
        this.runs.clear();
        this.status.textContent = "";
        this.render();
      });
      tabs.el.classList.add("wrap");
      tabs.el.inert = running;
      parts.push(h("div", { className: "jobsets-pick" }, tabs.el, this.deps.write && this.iconButton("new-jobset", "plus", "New Jobset", () => this.create())));
    }
    if (open) {
      const { set } = open;
      parts.push(
        this.section("Jobs", this.deps.write && this.textButton("add-job", "plus", "Add Job", (b) => this.openAddMenu(b)), set.jobs.map((j, i) => this.jobRow(j, i, set)),
          this.deps.write ? "No jobs yet. Each job makes one kind of output, such as Gerbers, a BOM, or a PDF, or runs a check." : "This jobset has no jobs."),
        this.section("Downloads", this.deps.write && this.textButton("add-destination", "plus", "Add Download", () => this.change({ ...set, outputs: [...set.outputs, newDestination()] })), set.outputs.map((d) => this.destinationRow(d, set)),
          "No downloads yet. A download gets the files of all the jobs, or only the ones you choose."),
      );
    } else if (this.loaded)
      parts.push(
        h("div", { className: "jobsets-none" }, h("p", { text: `${this.deps.write ? "" : "This project has no jobsets yet. "}A jobset runs a project's exports and checks (Gerbers, a BOM, PDFs, DRC, and ERC) in one go. It works in desktop KiCad too.` }),
          this.deps.write && h("button", { type: "button", className: "primary-btn", text: "New Jobset", "data-focus": "new-jobset", onclick: () => this.create() })),
      );
    this.main.replaceChildren(...parts);
    if (focus) this.main.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focus)}"]`)?.focus();

    const { ok } = this.shell;
    ok.hidden = !open;
    ok.textContent = running ? "Stop" : "Run";
    ok.disabled = !running && !(open?.set.jobs.length && open.set.outputs.length);
    const all = [...this.runs.values()];
    const done = all.filter((r) => r.state !== "waiting" && r.state !== "running").length;
    this.bar.classList.toggle("is-on", running);
    this.bar.style.setProperty("--done", String(all.length ? done / all.length : 0));
    this.bar.setAttribute("aria-valuenow", String(all.length ? Math.round((100 * done) / all.length) : 0));
    const now = open?.set.jobs.find((j) => this.runs.get(j.id)?.state === "running");
    if (running && now && !this.stop!.signal.aborted) this.status.textContent = `${done + 1} of ${all.length}: ${jobTitle(now)}`;
  }

  private section(title: string, action: HTMLElement | false, rows: HTMLElement[], none: string) {
    return h("section", { "aria-label": title }, h("div", { className: "jobsets-head" }, h("h4", { text: title }), !this.stop && action),
      rows.length ? h("ul", {}, ...rows) : h("p", { className: "dlg-note", text: none }));
  }

  private jobRow(job: Job, i: number, set: Jobset) {
    const run = this.runs.get(job.id);
    const title = jobTitle(job);
    const [mark, state] = run?.violations ? (["warning", "Found violations"] as const) : run ? STATES[run.state] : [];
    const lines = run?.report.filter((l) => l.text.trim()) ?? [];
    const note = run?.error ?? (run ? state! : job.description ? jobTypeName(job.type) : "");
    const edit = () => {
      const output = "output_dir" in job.settings ? "output_dir" : "output_filename";
      const check = job.type === "pcb_drc" || job.type === "sch_erc";
      return [
        this.field(`name:${job.id}`, "Name", job.description, jobTypeName(job.type), (description) => this.changeJob(job, { description })),
        job.type !== "special_copyfiles" && job.type !== "special_execute" &&
          this.field(`output:${job.id}`, "Save as", String(job.settings[output] ?? ""), "Default name", (v) => this.changeJob(job, { settings: { ...job.settings, [output]: v } })),
        check && new Switch("Warn when it finds violations", job.settings.fail_on_error === true, (on) => this.changeJob(job, { settings: { ...job.settings, fail_on_error: on } })).el,
        h("div", { className: "jobsets-row-actions" },
          this.textButton(`up:${job.id}`, "arrowUp", "Move Up", () => this.change(withMovedJob(set, job.id, -1)), i === 0),
          this.textButton(`down:${job.id}`, "arrowDown", "Move Down", () => this.change(withMovedJob(set, job.id, 1)), i === set.jobs.length - 1),
          this.textButton(`remove:${job.id}`, "trash", "Remove", () => this.remove(title, withoutJob(set, job.id)))),
      ];
    };
    return this.row(job.id, title, note, run && mark ? h("span", { className: `jobsets-mark is-${run.violations ? "violations" : run.state.replace(" ", "-")}` }, icon(mark)) : null, null, edit,
      lines.map((l) => l.text.trimEnd()));
  }

  private destinationRow(d: Destination, set: Jobset) {
    const jobs = jobsFor(set, d);
    const { files, error } = destinationFiles(set, d, this.runs);
    const ran = this.asked.some((a) => a.id === d.id) && this.runs.size > 0 && !this.stop;
    const size = [...files.values()].reduce((n, f) => n + f.length, 0);
    const wants = d.only.length ? (jobs.length ? plural(jobs.length, "job") : "No jobs") : "All jobs";
    const note = ran && error ? `No files: ${error}` : ran ? `${wants}: ${plural(files.size, "file")}, ${formatBytes(size)}` : wants;
    const button = ran && !error
      ? this.textButton(`get:${d.id}`, "download", "Download", () => this.download(set, d), false, destinationTitle(d, this.vars))
      : this.textButton(`run:${d.id}`, "play", "Run", () => void this.run([d]), !!this.stop || !jobs.length, destinationTitle(d, this.vars));
    const only = new Set(jobs.map((j) => j.id));
    const edit = () => [
      this.field(`name:${d.id}`, "Name", d.description, destinationTitle({ ...d, description: "" }, this.vars), (description) => this.changeDestination(d, { description })),
      this.field(`path:${d.id}`, d.type === "archive" ? "File name" : "Folder", String(d.settings.output_path ?? ""), "", (v) => this.changeDestination(d, { settings: { ...d.settings, output_path: v } })),
      h("div", { className: "jobsets-only", role: "group", "aria-label": "Include jobs" }, h("span", { text: "Include jobs" }), ...set.jobs.map((j) => {
        const s = new Switch(jobTitle(j), only.has(j.id), (on) => {
          const wanted = set.jobs.filter((x) => (x.id === j.id ? on : only.has(x.id))).map((x) => x.id);
          // (None at all would mean every job in KiCad)
          if (!wanted.length) this.shell.error.textContent = "A download needs at least one job.";
          if (!wanted.length) return this.render();
          this.changeDestination(d, { only: wanted.length === set.jobs.length ? [] : wanted });
        });
        s.el.dataset.focus = `only:${d.id}:${j.id}`;
        return s.el;
      })),
      h("div", { className: "jobsets-row-actions" },
        this.textButton(`remove:${d.id}`, "trash", "Remove", () => this.remove(destinationTitle(d, this.vars), { ...set, outputs: set.outputs.filter((o) => o.id !== d.id) }))),
    ];
    return this.row(d.id, destinationTitle(d, this.vars), note, null, button, edit);
  }

  private row(id: string, title: string, note: string, mark: HTMLElement | null, action: HTMLElement | null, edit: () => (HTMLElement | false)[], report: string[] = []) {
    const editing = this.editing === id && !this.stop;
    const pencil = this.deps.write && !this.stop && this.iconButton(`edit:${id}`, "edit", editing ? "Close" : `Edit ${title}`, () => {
      this.editing = editing ? null : id;
      this.render();
    });
    if (pencil) pencil.setAttribute("aria-expanded", String(editing));
    const messages = plural(report.length, "message");
    const said = report.length
      ? h("details", { className: "jobsets-report", open: this.unfolded.has(id) }, h("summary", { className: "dlg-note jobsets-note", "data-focus": `report:${id}`, text: note ? `${note}, ${messages}` : messages }), h("pre", { text: report.join("\n") }))
      : note && h("span", { className: "dlg-note jobsets-note", text: note });
    if (said instanceof HTMLDetailsElement) said.addEventListener("toggle", () => this.unfolded[said.open ? "add" : "delete"](id));
    return h("li", { className: editing ? "is-editing" : "", "data-id": id },
      h("div", { className: "jobsets-row" }, mark, h("div", { className: "jobsets-text" }, h("b", { text: title }), said), action, pencil),
      editing && h("div", { className: "jobsets-edit" }, ...edit()));
  }

  /** Take a job or a download out, with a way back. */
  private remove(what: string, without: Jobset) {
    const { set: before } = this.current!;
    this.editing = null;
    this.change(without);
    this.status.replaceChildren(`Removed ${what}. `, h("button", { type: "button", className: "link-btn", text: "Undo", onclick: () => {
      this.status.textContent = "";
      this.change(before);
    } }));
  }

  private field(focus: string, label: string, value: string, placeholder: string, changed: (value: string) => void) {
    const input = h("input", { type: "text", value, placeholder, spellcheck: false, autocomplete: "off", "data-focus": focus });
    input.addEventListener("change", () => changed(input.value.trim()));
    input.addEventListener("keydown", (e) => {
      // (Enter would run the jobset)
      if (e.key !== "Enter") return;
      e.preventDefault();
      input.blur();
    });
    return h("label", { className: "jobsets-field" }, h("span", { text: label }), input);
  }

  private textButton(focus: string, mark: IconName, text: string, click: (button: HTMLButtonElement) => void, disabled = false, of = "") {
    const b = h("button", { type: "button", "data-focus": focus, disabled }, icon(mark), text);
    if (of) b.setAttribute("aria-label", `${text} ${of}`);
    b.addEventListener("click", () => click(b));
    return b;
  }

  private iconButton(focus: string, mark: IconName, label: string, click: () => void) {
    const b = h("button", { type: "button", className: "icon-btn", "data-focus": focus, "aria-label": label }, icon(mark));
    b.addEventListener("click", click);
    attachTooltip(b, label, this.shell.dialog);
    return b;
  }

  private openAddMenu(button: HTMLButtonElement) {
    const { bottom, left } = button.getBoundingClientRect();
    const items: MenuItem[] = [
      ...this.deps.exports.map((e, i) => ({ id: `export:${i}`, label: e.label })),
      "separator",
      ...PLAIN.filter(([, board]) => !board || this.deps.hasBoard).map(([type]) => ({ id: type, label: jobTypeName(type).replace(/^\w+: /, "") })),
    ];
    this.menu.open({
      at: { x: left, y: bottom + 4 },
      label: "Add Job",
      items,
      onChoose: (id) => {
        const plain = PLAIN.find(([type]) => type === id);
        if (plain) return this.addJob(plain[0], plain[2]);
        this.shell.dialog.close("cancel");
        this.deps.exports[Number(id.slice(7))].open();
      },
    });
  }
}
