// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Autoroute in the board editor (plans/autoroute.md): the toolbar's Autoroute button opens a menu
// (route all nets, or the nets of the selection, and with which router where the server has more than one;
// Cancel while a run goes), and the Inspector's board
// health rows show the run: anyone's progress, and what the finished run did. The run is a server job
// (CollabSession.autoroute); its routes arrive as one group of the client that asked, so one undo
// takes them back.

import type { CoreClient } from "../client";
import type { AutorouteOptions, AutorouterId } from "./protocol";
import { PopupMenu, type MenuItem } from "./menu";
import type { CollabSession } from "./session";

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
    this.menu.open({
      at: { x: r.right, y: r.bottom + 2 },
      label: "Autoroute",
      header: "Existing tracks stay as they are",
      returnFocus: this.button,
      items: [
        ...choice,
        { id: "all", label: "Route All Nets" },
        { id: "selected", label: nets.length ? `Route Selected Nets (${nets.length})` : "Route Selected Nets", disabled: !nets.length },
      ],
      onChoose: (id) => {
        done();
        const options = { ...RUN_OPTIONS, router };
        const started = session.autoroute(id === "selected" ? { ...options, nets } : options);
        if (!started) this.deps.status("Autoroute not started: not connected, or a run is going");
      },
      onCancel: done,
    });
  }

  /** Show the board's run (on every render). */
  render() {
    const job = this.deps.session.autorouteJob;
    const mine = job?.by === this.deps.session.clientId;
    const who = job && !mine ? ` · by ${this.deps.nameOf(job.by)}` : "";
    this.row.hidden = !job;
    this.badge.hidden = true;
    this.label.textContent = "Autoroute";
    if (!job) return;
    if (job.status === "running") {
      const p = job.progress;
      this.label.textContent = "Routing…";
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
        `; ${r.unconnected} unconnected (${r.router}, ${took})${applied}${who}`;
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
