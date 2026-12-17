// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Crisp 16x16 stroke SVG icons for the app shell, menus, settings, sharing, and navigation.
// Built via DOM (no innerHTML, no external requests, always aria-hidden="true").

const NS = "http://www.w3.org/2000/svg";

type PathDef = { d: string } | { cx: number; cy: number; r: number } | { x: number; y: number; width: number; height: number; rx?: number };

function svgIcon(parts: PathDef[], className = "ic"): SVGSVGElement {
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  for (const p of parts) {
    if ("d" in p) {
      const el = document.createElementNS(NS, "path");
      el.setAttribute("d", p.d);
      svg.append(el);
    } else if ("cx" in p) {
      const el = document.createElementNS(NS, "circle");
      el.setAttribute("cx", String(p.cx));
      el.setAttribute("cy", String(p.cy));
      el.setAttribute("r", String(p.r));
      svg.append(el);
    } else {
      const el = document.createElementNS(NS, "rect");
      el.setAttribute("x", String(p.x));
      el.setAttribute("y", String(p.y));
      el.setAttribute("width", String(p.width));
      el.setAttribute("height", String(p.height));
      if (p.rx !== undefined) el.setAttribute("rx", String(p.rx));
      svg.append(el);
    }
  }
  return svg;
}

const DEFS = {
  user: [{ cx: 8, cy: 5.2, r: 2.7 }, { d: "M3 13.5c.8-2.4 2.7-3.7 5-3.7s4.2 1.3 5 3.7" }],
  users: [{ cx: 6, cy: 5.5, r: 2.3 }, { d: "M2 13.3c.6-2 2.1-3.1 4-3.1s3.4 1.1 4 3.1" }, { cx: 11.2, cy: 5.8, r: 1.8 }, { d: "M11.5 10.3c1.3.3 2.2 1.2 2.6 2.8" }],
  org: [{ x: 2.5, y: 2.5, width: 11, height: 11, rx: 2 }, { d: "M5.5 5.5h1M9.5 5.5h1M5.5 8.5h1M9.5 8.5h1M6.5 13.5V11h3v2.5" }],
  folder: [{ d: "M2 4.5A1.5 1.5 0 0 1 3.5 3H6.2l1.4 1.5h4.9A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12z" }],
  repo: [{ x: 2.5, y: 2.5, width: 11, height: 11, rx: 2 }, { cx: 5.5, cy: 10.5, r: 1.3 }, { cx: 10.5, cy: 5.5, r: 1.3 }, { d: "M6.5 9.5 9.5 6.5" }],
  settings: [{ cx: 8, cy: 8, r: 2.3 }, { d: "M8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.7 3.7l1.1 1.1M11.2 11.2l1.1 1.1M12.3 3.7l-1.1 1.1M4.8 11.2l-1.1 1.1" }],
  palette: [{ d: "M8 2.2a5.8 5.8 0 1 0 0 11.6c1 0 1.6-.6 1.6-1.4 0-.5-.3-.9-.3-1.3 0-.5.4-.9 1-.9h1.2A2.3 2.3 0 0 0 13.8 8 5.8 5.8 0 0 0 8 2.2z" }, { cx: 5.5, cy: 6.8, r: 0.6 }, { cx: 7.7, cy: 5.2, r: 0.6 }, { cx: 10.2, cy: 6.4, r: 0.6 }],
  shield: [{ d: "M8 2 3 4.2v3.6c0 3.1 2.1 5.4 5 6.2 2.9-.8 5-3.1 5-6.2V4.2z" }],
  key: [{ cx: 5.5, cy: 8.5, r: 2.8 }, { d: "M8.3 8.5H14M11.5 8.5v2M13.5 8.5v1.6" }],
  plug: [{ d: "M6 2.5v3M10 2.5v3M4.5 5.5h7v2a3.5 3.5 0 0 1-7 0zM8 11v2.5" }],
  mail: [{ x: 2, y: 3.5, width: 12, height: 9, rx: 1.5 }, { d: "M2.5 4.5 8 8.6l5.5-4.1" }],
  share: [{ cx: 12, cy: 3.8, r: 1.8 }, { cx: 4, cy: 8, r: 1.8 }, { cx: 12, cy: 12.2, r: 1.8 }, { d: "M5.6 7.1 10.4 4.7M5.6 8.9l4.8 2.4" }],
  lock: [{ x: 3.5, y: 7, width: 9, height: 6.5, rx: 1.5 }, { d: "M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7" }],
  globe: [{ cx: 8, cy: 8, r: 5.8 }, { d: "M2.5 8h11M8 2.2c1.7 1.6 2.5 3.6 2.5 5.8S9.7 12.2 8 13.8M8 2.2C6.3 3.8 5.5 5.8 5.5 8s.8 4.2 2.5 5.8" }],
  link: [{ d: "M6.5 9.5 9.5 6.5M5.3 7.2 4 8.5a2.5 2.5 0 0 0 3.5 3.5l1.3-1.3M10.7 8.8 12 7.5A2.5 2.5 0 0 0 8.5 4L7.2 5.3" }],
  copy: [{ x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.4 }, { d: "M3.5 10.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v.5" }],
  check: [{ d: "M3.2 8.4 6.5 11.6 12.8 4.6" }],
  plus: [{ d: "M8 3.2v9.6M3.2 8h9.6" }],
  gauge: [{ d: "M3.2 11.8a5.8 5.8 0 1 1 9.6 0M8 8.5l2.6-2.6" }, { cx: 8, cy: 8.5, r: 1 }],
  git: [{ cx: 5, cy: 4, r: 1.5 }, { cx: 11, cy: 4, r: 1.5 }, { cx: 5, cy: 12, r: 1.5 }, { d: "M5 5.5v5M11 5.5c0 2.5-1.5 3.5-6 3.5" }],
  image: [{ x: 2.2, y: 3, width: 11.6, height: 10, rx: 1.5 }, { cx: 5.7, cy: 6.3, r: 1 }, { d: "M2.8 11.5 6.2 8.2l2.3 2.3 2-2 2.8 3" }],
  bot: [{ x: 3, y: 5, width: 10, height: 8, rx: 2 }, { d: "M8 5V2.5M6.2 9h.1M9.8 9h.1" }],
  move: [{ d: "M3 8h10M9.5 4.5 13 8l-3.5 3.5" }],
  trash: [{ d: "M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" }],
  signOut: [{ d: "M6 2.5H3.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1H6M10.5 5 13.5 8l-3 3M6.5 8h7" }],
  search: [{ cx: 7, cy: 7, r: 4.3 }, { d: "M10.4 10.4 13.5 13.5" }],
  feedback: [{ d: "M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2zM5.5 6.3h5M5.5 8.3h3" }],
  tag: [{ d: "M2.5 8.2V3.5a1 1 0 0 1 1-1h4.7l5.3 5.3a1 1 0 0 1 0 1.4l-4.3 4.3a1 1 0 0 1-1.4 0z" }, { cx: 5.5, cy: 5.5, r: 0.7 }],
  external: [{ d: "M9.5 2.5h4v4M13.5 2.5 8 8M6.5 3.5H4a1.5 1.5 0 0 0-1.5 1.5v7A1.5 1.5 0 0 0 4 13.5h7a1.5 1.5 0 0 0 1.5-1.5V9.5" }],
  sparkles: [{ d: "M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6z" }],
} as const satisfies Record<string, readonly PathDef[]>;

export type IconName = keyof typeof DEFS;

/** A 16x16 decorative SVG icon. */
export function icon(name: IconName, className = "ic"): SVGSVGElement {
  return svgIcon([...DEFS[name]], className);
}
