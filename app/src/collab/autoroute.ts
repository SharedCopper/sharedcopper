// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Autoroute in the board editor (plans/autoroute.md): the toolbar's Autoroute button opens a menu
// (route all nets, or the nets of the selection, and with which router where the server has more than one;
// Cancel while a run goes), and the Inspector's board
// health rows show the run: anyone's progress, and what the finished run did. The run is a server job
// (CollabSession.autoroute); its routes arrive as one group of the client that asked, so one undo
// takes them back.

import type { CoreClient } from "../client";
import type { AutorouteOptions, AutorouterId, AutorouteSwapped } from "./protocol";
import { PopupMenu, type MenuItem } from "./menu";
import { exclusiveBoth, type CollabSession } from "./session";
import { plannedSwaps } from "./swapped-plans";

/** What the menu's runs ask the router for: existing tracks stay as they are. */
const RUN_OPTIONS: AutorouteOptions = { keepExisting: true };

/** The router picked last, remembered by this browser. */
const ROUTER_KEY = "sharedcopper.autorouter";

function pickedRouter(): string | null {
  try {
    return localStorage.getItem(ROUTER_KEY);
  } catch {
    return null;
  }
}

/** The most moved pins the row names. */
const MOVES_SHOWN = 8;

/** The most warnings it shows. */
const WARNINGS_SHOWN = 3;

/** The board's rules a run may have broken. */
function warningsText(warnings: string[]): string {
  if (!warnings.length) return "";
  const more = warnings.length - WARNINGS_SHOWN;
  return `. Warning${warnings.length === 1 ? "" : "s"}: ${warnings.slice(0, WARNINGS_SHOWN).join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
}

/** Which nets moved: "U1 A3→B4" is the net that was at A3 and is at B4 now, "U1 A3↔B4" two that traded. */
function movesText(swapped: AutorouteSwapped[]): string {
  const all = swapped.flatMap(({ part, moves }) => {
    const to = new Map(moves.flatMap((m) => m.from.map((pin, i) => [pin, m.to[i]] as const)));
    const texts: string[] = [];
    for (const [pin, at] of to) {
      if (to.get(at) !== pin) texts.push(`${part} ${pin}→${at}`);
      else {
        texts.push(`${part} ${pin}↔${at}`);
        to.delete(at);
      }
    }
    return texts;
  });
  if (!all.length) return "";
  const more = all.length - MOVES_SHOWN;
  return `. Pins swapped: ${all.slice(0, MOVES_SHOWN).join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
}

export class AutorouteControl {
  private readonly menu = new PopupMenu(document.body);
  private readonly button: HTMLButtonElement;
  private readonly label: HTMLElement;
  private readonly badge: HTMLElement;
  private readonly row: HTMLElement;
  private readonly summary: HTMLElement;

  constructor(
    private readonly deps: {
      client: CoreClient;
      session: CollabSession;
      /** The board's selection (KIIDs). */
      selection: () => string[];
      status: (text: string) => void;
      /** A peer's display name. */
      nameOf: (clientId: string) => string;
    },
  ) {
    const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    this.button = $("autoroute");
    this.label = $("autoroute-label");
    this.badge = $("autoroute-badge");
    this.row = $("autoroute-row");
    this.summary = $("autoroute-summary");
    this.button.addEventListener("click", (e) => {
      e.stopPropagation();
      if (this.menu.isOpen) this.menu.cancel();
      else void this.open();
    });
  }

  /** The nets of the selection: tracks, vias and pads directly, a footprint's through its pads. */
  private async selectedNets(): Promise<string[]> {
    const nets = new Set<string>();
    for (const kiid of this.deps.selection()) {
      const { info } = await this.deps.client.request("sharedcopper.edit.v1.ItemInfo", { kiid });
      if (info?.net) nets.add(info.net);
      else if (info?.class === "FOOTPRINT") {
        const fp = (await this.deps.client.request("sharedcopper.edit.v1.FootprintInfo", { kiid })).info;
        for (const p of fp?.pads ?? []) if (p.net) nets.add(p.net);
      }
    }
    return [...nets].sort();
  }

  /** Whether KiCad can't read the board's custom rules. That stops a run, unless the user says to route without them. */
  private async rulesBroken(): Promise<boolean> {
    const { client } = this.deps;
    const page = (await client.request("sharedcopper.boardsetup.v1.Get", {})).pages["design-rules"] as { sharedcopper?: { design_rules?: string } };
    const rules = page?.sharedcopper?.design_rules;
    return !!rules && !(await client.request("sharedcopper.boardsetup.v1.CheckRules", { rules })).ok;
  }

  private async open() {
    const { session } = this.deps;
    const job = session.autorouteJob;
    const r = this.button.getBoundingClientRect();
    const done = () => this.button.setAttribute("aria-expanded", "false");
    this.button.setAttribute("aria-expanded", "true");
    if (job?.status === "running") {
      this.menu.open({
        at: { x: r.right, y: r.bottom + 2 },
        label: "Autoroute",
        header: job.progress?.message ?? "Routing…",
        returnFocus: this.button,
        items: [{ id: "cancel", label: "Cancel Autoroute", danger: true }],
        onChoose: () => {
          done();
          session.cancelAutoroute();
        },
        onCancel: done,
      });
      return;
    }
    const nets = await this.selectedNets().catch(() => [] as string[]);
    const broken = await this.rulesBroken().catch(() => false);
    let skipBrokenRules = false;
    const routers = session.autorouters;
    const picked = pickedRouter();
    let router: AutorouterId | undefined = (routers.find((r) => r.id === picked) ?? routers[0])?.id;
    const choice: MenuItem[] = [];
    if (routers.length > 1)
      choice.push(
        {
          choice: "Router",
          options: routers.map((r) => [r.id, r.label]),
          value: router!,
          onChange: (id) => {
            router = id as AutorouterId;
            try {
              localStorage.setItem(ROUTER_KEY, id);
            } catch {
              // private window: not remembered
            }
          },
        },
        "separator",
      );
    if (broken)
      choice.push(
        {
          choice: "Custom rules",
          options: [
            ["stop", "Stop on Error"],
            ["skip", "Skip Custom Rules"],
          ],
          value: "stop",
          onChange: (id) => {
            skipBrokenRules = id === "skip";
          },
        },
        "separator",
      );
    this.menu.open({
      at: { x: r.right, y: r.bottom + 2 },
      label: "Autoroute",
      header: broken ? "Custom rules have an error" : "Existing tracks stay as they are",
      returnFocus: this.button,
      items: [
        ...choice,
        { id: "all", label: "Route All Nets" },
        { id: "selected", label: nets.length ? `Route Selected Nets (${nets.length})` : "Route Selected Nets", disabled: !nets.length },
      ],
      onChoose: (id) => {
        done();
        const options = { ...RUN_OPTIONS, router, ...(skipBrokenRules ? { skipBrokenRules } : {}) };
        void this.start(id === "selected" ? { ...options, nets } : options);
      },
      onCancel: done,
    });
  }

  /** Start a run; our router gets the pins that the schematic's Swap fields and the chips' pin plans let it swap (a wrong
   *  field stops the run). */
  private async start(options: AutorouteOptions) {
    const { client, session, status } = this.deps;
    const { schematic } = session;
    let started = false;
    if (options.router === "sharedcopper" && schematic && !schematic.readOnly) {
      if (!(await session.settled()) || !(await schematic.settled())) {
        status("Autoroute not started: your edits haven't synced yet. Try again in a moment.");
        return;
      }
      const r = await exclusiveBoth(session, schematic, async () => {
        const fields = await client.request("sharedcopper.project.v1.Swaps", {});
        if (!fields.ok) return fields;
        const planned = await plannedSwaps(client, schematic.chips, fields.swaps ?? []);
        return { ok: true, error: undefined, swaps: planned.swaps, notes: [...new Set([...(fields.notes ?? []), ...planned.notes])] };
      }).catch((e: unknown) => ({ ok: false, error: String(e), swaps: undefined, notes: undefined }));
      if (!r.ok) {
        session.autorouteRefused(r.error ?? "the schematic's Swap fields could not be read");
        return;
      }
      started = session.autoroute(options, r.swaps, r.notes);
    } else {
      started = session.autoroute(options);
    }
    if (!started) status("Autoroute not started: not connected, or a run is going");
  }

  /** Show the board's run (on every render). */
  render() {
    const job = this.deps.session.autorouteJob;
    const mine = job?.by === this.deps.session.clientId;
    const who = job && !mine ? ` · by ${this.deps.nameOf(job.by)}` : "";
    const notes = mine ? this.deps.session.autorouteNotes.map((n) => `. ${n}`).join("") : "";
    this.row.hidden = !job;
    this.badge.hidden = true;
    this.label.textContent = "Autoroute";
    if (!job) return;
    if (job.status === "running") {
      const p = job.progress;
      this.label.textContent = p?.stage === "queued" ? "Waiting…" : p?.stage === "paused" ? "Paused…" : "Routing…";
      if (p?.unrouted !== undefined) {
        this.badge.hidden = false;
        this.badge.className = "drc-badge stale";
        this.badge.textContent = String(p.unrouted);
      }
      this.summary.textContent = `${p?.message ?? "Routing"}${who}`;
    } else if (job.status === "done" && job.result) {
      const r = job.result;
      const mins = r.ms / 60000;
      const took = mins >= 1 ? `${mins.toFixed(1)} min` : `${(r.ms / 1000).toFixed(0)} s`;
      const applied = mine && job.applied === undefined && r.ops.length ? " · applying…" : "";
      this.summary.textContent =
        `Added ${r.added} track${r.added === 1 ? "" : "s"} and vias` +
        (r.removed ? `, replaced ${r.removed}` : "") +
        `; ${r.unconnected} unconnected (${r.router}, ${took})${applied}${who}${movesText(r.swapped)}${notes}${warningsText(r.warnings)}`;
      this.badge.hidden = false;
      this.badge.className = `drc-badge ${r.unconnected === 0 ? "ok" : ""}`;
      this.badge.textContent = String(r.unconnected);
    } else if (job.status === "cancelled") {
      this.summary.textContent = `Cancelled${who}`;
    } else {
      this.summary.textContent = `Failed: ${job.error ?? "unknown error"}${who}`;
    }
  }
}
