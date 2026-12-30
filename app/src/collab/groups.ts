// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Groups on a board, in a footprint, or on a sheet (plans/roadmap-push.md, M12 e): the grouping actions, their keys,
// and the note that says a group is entered. The edits are the core's (core-harness/src/groups.cpp, sch_groups.cpp).

import type { EnteredGroup, GroupAction } from "../protocol";
import { keys } from "../keys/keys";
import type { MenuEntry, MenuItem } from "./menu";
import type { SelectMoveTool } from "./tools";

/** The selection, as far as groups go. */
export interface GroupingState {
  /** How many of the selected items are groups, and how many others could go into one. */
  groups: number;
  loose: number;
  /** Something selected is in a group. */
  grouped: boolean;
  /** The group entered. */
  group: EnteredGroup | null;
}

/** An editor's tool that groups its selection. */
export interface GroupingTool {
  editGroup(action: GroupAction): Promise<unknown>;
  enterGroup(): Promise<unknown>;
  leaveGroup(): Promise<unknown>;
}

/** What can be done with the selection (KiCad's GROUP_CONTEXT_MENU, with entering and leaving). */
export function groupingActions({ groups, loose, grouped, group }: GroupingState, editor: "board" | "sch" | "fp"): MenuEntry[] {
  const items: MenuEntry[] = [];
  if (groups + loose > 1) items.push({ id: "group:group", label: "Group", cmd: `${editor}.group`, icon: "group" });
  if (groups) items.push({ id: "group:ungroup", label: "Ungroup", cmd: `${editor}.ungroup`, icon: "ungroup" });
  if (groups === 1 && loose) items.push({ id: "group:add", label: "Add to Group", icon: "plus" });
  if (grouped) items.push({ id: "group:remove", label: "Remove from Group", icon: "minus" });
  if (groups === 1 && !loose) items.push({ id: "group:enter", label: "Enter Group", icon: "edit" });
  if (group) items.push({ id: "group:leave", label: "Leave Group", cmd: "fixed.esc", icon: "close" });
  return items;
}

/**
 * The Grouping submenu for the selection, or nothing. On a board, what belongs to a footprint can't be grouped;
 * in the footprint editor, it can.
 */
export function groupingMenu(tool: SelectMoveTool, editor: "board" | "fp"): MenuItem[] {
  const groups = tool.selectedItems.filter((i) => i.class === "PCB_GROUP").length;
  const loose = tool.selectedItems.filter((i) => i.class !== "PCB_GROUP" && (editor === "fp" || !i.parent)).length;
  const items = groupingActions({ groups, loose, grouped: tool.grouped, group: tool.group }, editor);
  return items.length ? [{ id: "grouping", label: "Grouping", icon: "group", submenu: items }] : [];
}

/** Run one of groupingActions(); false when @a id is not one. */
export function runGrouping(tool: GroupingTool, id: string): boolean {
  switch (id) {
    case "group:group":
    case "group:ungroup":
    case "group:add":
    case "group:remove":
      void tool.editGroup(id.slice("group:".length) as GroupAction);
      return true;
    case "group:enter":
      void tool.enterGroup();
      return true;
    case "group:leave":
      void tool.leaveGroup();
      return true;
  }
  return false;
}

/** Ctrl+G and Ctrl+Shift+G: group the selection, or take the selected groups apart. */
export function groupingKey(tool: GroupingTool, e: KeyboardEvent, editor: "board" | "sch" | "fp"): boolean {
  const group = keys.is(e, `${editor}.group`);
  if (!group && !keys.is(e, `${editor}.ungroup`)) return false;
  e.preventDefault(); // (the browser's Find Next)
  void tool.editGroup(group ? "group" : "ungroup");
  return true;
}

/** What to do while @a group is entered. */
export const insideGroup = (group: EnteredGroup) =>
  `Inside ${group.name ? `group “${group.name}”` : "a group"}: click an item to select it on its own.`;

/** The note over the canvas while a group is entered, with the way out. */
export class GroupHint {
  private readonly el = document.createElement("div");
  private readonly text = Object.assign(document.createElement("span"), { className: "draw-hint-text" });

  private group: EnteredGroup | null = null;
  private allowed = true;

  constructor(host: HTMLElement, leave: () => void) {
    this.el.className = "sch-draw-hint group-hint";
    this.el.setAttribute("aria-live", "polite");
    this.el.hidden = true;
    const actions = Object.assign(document.createElement("div"), { className: "draw-hint-actions" });
    const done = Object.assign(document.createElement("button"), { type: "button", textContent: "Leave Group" });
    done.addEventListener("click", leave);
    actions.append(done);
    this.el.append(this.text, actions);
    host.append(this.el);
  }

  /** Whether the Select tool is in use: another tool has its own note there. */
  allow(on: boolean) {
    this.allowed = on;
    this.sync(this.group);
  }

  sync(group: EnteredGroup | null) {
    this.group = group;
    this.el.hidden = !group || !this.allowed;
    if (group) this.text.textContent = insideGroup(group);
  }
}
