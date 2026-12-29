// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Groups on a board or in a footprint (plans/roadmap-push.md, M12 e): the Grouping menu, its keys, and the note that
// says a group is entered. The edits are the core's (core-harness/src/groups.cpp).

import type { EnteredGroup } from "../protocol";
import type { MenuItem } from "./menu";
import type { SelectMoveTool } from "./tools";

/**
 * The Grouping submenu for the selection (pcbnew's GROUP_CONTEXT_MENU, with entering and leaving), or nothing. On a
 * board, what belongs to a footprint can't be grouped; @a inFootprint: in the footprint editor, it can.
 */
export function groupingMenu(tool: SelectMoveTool, inFootprint = false): MenuItem[] {
  const groups = tool.selectedItems.filter((i) => i.class === "PCB_GROUP").length;
  const loose = tool.selectedItems.filter((i) => i.class !== "PCB_GROUP" && (inFootprint || !i.parent)).length;
  const items: MenuItem[] = [];
  if (groups + loose > 1) items.push({ id: "group:group", label: "Group", key: "Ctrl+G", accel: "", icon: "group" });
  if (groups) items.push({ id: "group:ungroup", label: "Ungroup", key: "Ctrl+Shift+G", accel: "", icon: "ungroup" });
  if (groups === 1 && loose) items.push({ id: "group:add", label: "Add to Group", icon: "plus" });
  if (tool.grouped) items.push({ id: "group:remove", label: "Remove from Group", icon: "minus" });
  if (groups === 1 && !loose) items.push({ id: "group:enter", label: "Enter Group", icon: "edit" });
  if (tool.group) items.push({ id: "group:leave", label: "Leave Group", key: "Esc", accel: "", icon: "close" });
  return items.length ? [{ id: "grouping", label: "Grouping", icon: "group", submenu: items }] : [];
}

/** Run an entry of groupingMenu(); false when @a id is not one. */
export function runGrouping(tool: SelectMoveTool, id: string): boolean {
  switch (id) {
    case "group:group":
    case "group:ungroup":
    case "group:add":
    case "group:remove":
      void tool.editGroup(id.slice("group:".length) as "group" | "ungroup" | "add" | "remove");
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
export function groupingKey(tool: SelectMoveTool, e: KeyboardEvent): boolean {
  if (e.key.toLowerCase() !== "g" || !(e.ctrlKey || e.metaKey) || e.altKey) return false;
  e.preventDefault(); // (the browser's Find Next)
  void tool.editGroup(e.shiftKey ? "ungroup" : "group");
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
