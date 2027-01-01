// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Every icon of the app: toolbars, menus, panels, and pages, and the glyphs of the tool pointers (pointers/art.ts). The
// pages' HTML has them too (`<svg data-icon="name"></svg>`, filled in at build time: ../icon-plugin.ts).
//
// One style, so that any of them can stand beside any other:
//   - drawn on 16 by 16, within 1.5 of the edges, for 16 CSS pixels
//   - one line, 1.5 wide with round ends and corners (iconSvg() sets it); only a bus is thicker, since that's what it is
//   - one color, the text's; no letters from a font
//   - solid: a point (a dot, a junction, a surface-mount pad); tinted: an area of copper; dashed: what isn't there itself
//   - one thing, one icon: whatever draws text has `text`, in every editor

/** A dot. */
const dot = (x: number, y: number, r = 1.1) => `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor" stroke="none"/>`;
const ring = (x: number, y: number, r: number) => `<circle cx="${x}" cy="${y}" r="${r}"/>`;
const line = (d: string) => `<path d="${d}"/>`;
const box = (x: number, y: number, w: number, h: number, rx = 1) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}"/>`;
const TINT = `fill="currentColor" fill-opacity="0.16"`;
/** (Round ends make each dash longer by the line's width.) */
const DASH = `stroke-dasharray="0.8 2.6"`;

const EYE = line("M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8z");
const SHIELD = line("M8 2 3 4.2v3.6c0 3.1 2.1 5.4 5 6.2 2.9-.8 5-3.1 5-6.2V4.2z");
const PENCIL = line("M2.6 13.4l.8-3.4 7.4-7.4a1.3 1.3 0 0 1 1.8 0l.8.8a1.3 1.3 0 0 1 0 1.8L6 12.6zM9.3 4.1l2.6 2.6");
const BRANCH = ring(4.6, 3.7, 1.6) + ring(11.4, 3.7, 1.6) + ring(4.6, 12.3, 1.6) + line("M4.6 5.3v5.4M11.4 5.3c0 2.6-2.2 3.2-6.8 3.4");
const DUPLICATE = box(5.5, 5.5, 8, 8, 1.4) + line("M3.5 10.5H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1h6.5a1 1 0 0 1 1 1v.5");

export const ICONS = {
  // ---- The editors' tools (a pointer has the same drawing: pointers/art.ts)
  select: line("M3.5 2.5 12.5 8l-4 1.2L6.8 13z"),
  barcode: line("M2.5 3v10M5.2 3v7M7.9 3v7M10.6 3v7M13.4 3v10M5.2 13h5.4"),
  lasso: `<path d="M6.2 10C3.8 9.6 2 8.2 2 6.4 2 4.1 4.7 2.3 8 2.3s6 1.8 6 4.1-2.7 4.1-6 4.1" stroke-dasharray="2.2 2.4"/>` + ring(6.2, 11, 1.5) + line("M5.3 12.3c-.4 1-1.4 1.4-2.5 1.3"),
  route: ring(3.7, 12.3, 1.7) + ring(12.3, 3.7, 1.7) + line("M5 11 8 8h2.2L11 5"),
  zone: `<path d="M3 4 12 2.8l1.2 9L4.3 13.2z" ${TINT}/>`,
  ruleArea: line("M3 4 12 2.8l1.2 9L4.3 13.2zM6.4 6.4l3.4 3.4M9.8 6.4 6.4 9.8"),
  draw: PENCIL,
  measure: line("M1.8 10.7 10.7 1.8l3.5 3.5-8.9 8.9zM4.4 8.1l1.4 1.4M6.8 5.7l1.8 1.8M9.1 3.4l1.4 1.4"),
  // The tip of a test lead
  probe: line("M13.6 2.4 7.4 8.6M9.7 3.9l2.4 2.4M7.9 5.7l2.4 2.4-3 3-3.1.7.7-3.1zM4.4 11.6 2.2 13.8"),
  tune: line("M2.2 5h5.4M11.2 5h2.6M2.2 11h2.6M8.4 11h5.4") + ring(9.4, 5, 1.8) + ring(6.6, 11, 1.8),
  toWindow: box(2, 2.5, 12, 11, 1.4) + `<rect x="5" y="5.2" width="6" height="5" rx="0.8" ${TINT}/>`,
  toUnder: box(2, 2.5, 12, 11, 1.4) + `<path d="M2 8.6h12v3.5a1.4 1.4 0 0 1-1.4 1.4H3.4A1.4 1.4 0 0 1 2 12.1z" ${TINT}/>`,
  simulator: line("M2.2 2.2v11.6h11.6M4.4 9.4c.7-6.4 2.9-6.4 4.2-1.4s3.3 4.6 4.6-3.4"),
  text: line("M3.2 5V3h9.6v2M8 3v10M6 13h4"),
  textBox: box(2, 2.5, 12, 11) + line("M5.3 6.6V5.8h5.4v.8M8 5.8v4.7"),
  table: box(2, 2.5, 12, 11) + line("M2 6.2h12M2 9.8h12M6.2 6.2v7.3"),
  drillChart: box(2, 2.5, 12, 11) + line("M6.6 2.5v11M2 8h12") + ring(4.3, 5.2, 1.1) + line("M3.4 9.9l1.8 1.8M5.2 9.9l-1.8 1.8"),
  drillMap: box(2, 2.5, 12, 11, 1.4) + ring(5.2, 5.8, 1.3) + line("M9.6 4.8l2 2M11.6 4.8l-2 2M9.4 10.3h2.6M10.7 9v2.6M4 9.2h2.4v2.4H4z"),
  image: box(2, 2.5, 12, 11, 1.4) + line("M2.4 11.6 6 8l2.4 2.4 1.9-1.9 3.4 3.4") + dot(10.8, 5.7),
  importGraphics: line("M8.5 2.5H12A1.5 1.5 0 0 1 13.5 4v8a1.5 1.5 0 0 1-1.5 1.5H8.5M2.2 8h7.3M6.8 5.2 9.6 8l-2.8 2.8"),

  line: line("M3 13 13 3"),
  arc: line("M3 13A10 10 0 0 1 13 3"),
  rectangle: box(2.2, 3.8, 11.6, 8.4),
  circle: ring(8, 8, 5.7),
  polygon: line("M8 2.3 13.8 6.5 11.6 13.2H4.4L2.2 6.5z"),
  bezier: line("M2.5 12.5C4 2.5 12 13.5 13.5 3.5"),
  ellipse: `<ellipse cx="8" cy="8" rx="6" ry="3.9"/>`,
  ellipseArc: line("M8 11.9A6 3.9 0 1 1 14 8"),

  alignedDimension: `<g transform="rotate(-45 8 8)">${line("M0.8 4.9v6.2M15.2 4.9v6.2M3.4 8h9.2M5.2 6.2 3.4 8l1.8 1.8M10.8 6.2 12.6 8l-1.8 1.8")}</g>`,
  orthogonalDimension: line("M1.8 3.5v9M14.2 3.5v9M4.4 8h7.2M6.2 6.2 4.4 8l1.8 1.8M9.8 6.2 11.6 8 9.8 9.8"),
  centerDimension: line("M8 2v2.6M8 11.4V14M2 8h2.6M11.4 8H14M8 6.8v2.4M6.8 8h2.4"),
  radialDimension: ring(6.6, 9.4, 4.6) + line("M6.6 9.4 13.5 2.5M10.3 2.5h3.2v3.2"),
  leader: line("M2.6 13.4 8 5.5h6M2.6 13.4l.4-3.6M2.6 13.4l3.3-1.4"),

  tuneSingle: line("M1.8 11h2.4V5h2.6v6h2.6V5H12v6h2.2"),
  tuneDiffPair: line("M1.5 11.2h2V2.5h9v8.7h2M1.5 14h5V5.5h3V14h5"),
  tuneSkew: line("M1.5 9.5H5V2.8h6v6.7h3.5M1.5 13.2h13"),

  via: ring(8, 8, 5.3) + ring(8, 8, 2),
  microwaveGap: line("M1.5 5.2h4v5.6h-4M14.5 5.2h-4v5.6h4"),
  microwaveStub: line("M1.5 10h4.2V2.5h4.6V10h4.2M1.5 13.5h13"),
  microwaveArcStub: line("M1.5 13.5h13M8 13.5 3 5.6a9 9 0 0 1 10 0z"),
  microwaveInductor: line("M1.5 8h1.7V4.5a1.2 1.2 0 0 1 2.4 0v7a1.2 1.2 0 0 0 2.4 0v-7a1.2 1.2 0 0 1 2.4 0v7a1.2 1.2 0 0 0 2.4 0V8h1.7"),
  viaStack: ring(10.6, 5.2, 3.6) + ring(5.4, 10.8, 3.6) + dot(10.6, 5.2) + dot(5.4, 10.8),
  viaStitch: `<rect x="2.2" y="2.2" width="11.6" height="11.6" rx="1" ${TINT}/>` + dot(5.6, 5.6) + dot(10.4, 5.6) + dot(5.6, 10.4) + dot(10.4, 10.4),
  point: line("M8 1.8v3.6M8 10.6v3.6M1.8 8h3.6M10.6 8h3.6") + ring(8, 8, 2.6),
  subGrid: `<g transform="rotate(-18 8 8)">${box(2.8, 2.8, 10.4, 10.4, 0.6) + line("M6.3 2.8v10.4M9.7 2.8v10.4M2.8 6.3h10.4M2.8 9.7h10.4")}</g>`,
  anchor: ring(8, 3.6, 1.6) + line("M8 5.2V14M5.4 7.6h5.2M2.5 9.4C2.8 12.2 5 14 8 14s5.2-1.8 5.5-4.6"),
  pad: box(2, 5.6, 8, 8, 2) + line("M12.4 1.9v5M9.9 4.4h5"),
  padTht: box(2.7, 2.7, 10.6, 10.6, 2) + ring(8, 8, 2.2),
  padSmd: `<rect x="3" y="4.5" width="10" height="7" rx="1.6" fill="currentColor"/>`,
  padNpth: `<circle cx="8" cy="8" r="5.6" ${DASH}/>`,
  padPaste: `<rect x="2.6" y="4" width="10.8" height="8" rx="1.6" ${DASH}/>`,

  wire: line("M3 12h5V4h5.5") + dot(3, 12, 1.8),
  bus: `<path d="M3 12h5V4h5" stroke-width="2.8"/>`,
  busEntry: `<path d="M3.6 3v10" stroke-width="2.8"/>` + line("M4.2 10.4 8 6.5h6"),
  unfoldBus: `<path d="M3.6 2.4v11.2" stroke-width="2.8"/>` + line("M4.2 8.2 6.8 5.4H14M4.2 13 6.8 10.2H14"),
  noConnect: line("M1.8 8h8.4M7.2 5l6 6M13.2 5l-6 6"),
  junction: line("M2 8h12M8 8v6") + dot(8, 8, 2.6),
  label: line("M2 13.5h12M5 10.2l3-7.6 3 7.6M6.1 7.6h3.8"),
  classLabel: ring(8, 4.7, 2.5) + line("M8 7.2v6.3M5.4 13.5h5.2"),
  globalLabel: line("M1.8 8 5 4.4h6L14.2 8 11 11.6H5z"),
  hierLabel: line("M2.3 2.5v11M2.3 4.8h8.2L13.8 8l-3.3 3.2H2.3"),
  symbol: line("M4.8 3v10L12 8zM1.8 5.8h3M1.8 10.2h3M12 8h2.2"),
  power: line("M8 2v6.5M2.5 8.5h11M4.8 11.2h6.4M7 13.9h2"),
  sheet: box(2, 2.8, 12, 10.4) + line("M2 6.4h3M2 9.6h3"),
  sheetPin: `<path d="M6.5 13.2h6a1 1 0 0 0 1-1V3.8a1 1 0 0 0-1-1h-6" ${DASH}/>` + line("M6.5 2.4v11.2M1.8 8h4.7M9.9 5.6 6.5 8l3.4 2.4"),
  pageSettings: box(2, 2.8, 12, 10.4) + line("M8 13.2V9.6h6"),
  everySheet: box(4.8, 2, 9.2, 7.6) + line("M11.2 12H3.4a1 1 0 0 1-1-1V5.2M8.6 14H1.6"),
  pin: ring(3.7, 8, 1.9) + line("M5.6 8h7M12.6 3.4v9.2"),
  // (A pushpin: a library kept at the top)
  pinned: line("M5.4 2.3h5.2M6.4 2.3v4.2L4.2 9.2h7.6L9.6 6.5V2.3M8 9.2v4.6"),
  footprint: box(4.5, 3, 7, 10) + line("M1.8 5.5h2.7M1.8 8h2.7M1.8 10.5h2.7M11.5 5.5h2.7M11.5 8h2.7M11.5 10.5h2.7"),

  model: line("M8 1.9 13.4 5v6L8 14.1 2.6 11V5zM2.6 5 8 8.1 13.4 5M8 8.1v6"),

  // ---- Editing
  undo: line("M4.2 6H10a3.75 3.75 0 0 1 0 7.5H6.8M6.7 3.3 4 6l2.7 2.7"),
  redo: line("M11.8 6H6a3.75 3.75 0 0 0 0 7.5h3.2M9.3 3.3 12 6 9.3 8.7"),
  cut: ring(4.4, 12, 1.9) + ring(11.6, 12, 1.9) + line("M5.5 10.4 11.2 2.5M10.5 10.4 4.8 2.5"),
  copy: DUPLICATE,
  copyReference: DUPLICATE + dot(9.5, 9.5, 1.4),
  paste: box(3, 3.3, 10, 10.7, 1.4) + line("M6 3.3V2.6a.6.6 0 0 1 .6-.6h2.8a.6.6 0 0 1 .6.6v.7a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1M5.8 8h4.4M5.8 11h4.4"),
  pasteSpecial: box(3, 3.3, 10, 10.7, 1.4) + line("M6 3.3V2.6a.6.6 0 0 1 .6-.6h2.8a.6.6 0 0 1 .6.6v.7a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1M5.4 7.9h5.2M5.4 11.1h5.2") + dot(9.1, 7.9, 1.4) + dot(6.9, 11.1, 1.4),
  duplicate: DUPLICATE + line("M9.5 7.8v3.4M7.8 9.5h3.4"),
  eraser: line("M6.1 13.2 2.8 9.9a1 1 0 0 1 0-1.4l5.7-5.7a1 1 0 0 1 1.4 0l3.3 3.3a1 1 0 0 1 0 1.4l-5.7 5.7zM5.65 5.65l4.7 4.7M6.1 13.2h7.4"),
  trash: line("M2.8 4.5h10.4M6 4.5V3.2a.7.7 0 0 1 .7-.7h2.6a.7.7 0 0 1 .7.7v1.3M4.2 4.5l.6 8a1 1 0 0 0 1 1h4.4a1 1 0 0 0 1-1l.6-8"),
  edit: PENCIL,
  home: line("M2.2 7.6 8 2.6l5.8 5M4 6.4v6.8h8V6.4M6.6 13.2V9.4h2.8v3.8"),
  rotateCcw: line("M3.4 6.4A5.2 5.2 0 1 1 3 9.6M3 2.9v3.6h3.6"),
  rotateCw: line("M12.6 6.4A5.2 5.2 0 1 0 13 9.6M13 2.9v3.6H9.4"),
  mirrorH: line("M6 4v8L1.8 8zM10 4v8l4.2-4z") + `<path d="M8 2v12" ${DASH}/>`,
  mirrorV: line("M4 6h8L8 1.8zM4 10h8l-4 4.2z") + `<path d="M2 8h12" ${DASH}/>`,
  // The part moves and its wire stays on it
  drag: line("M1.6 12.6h4V8M3.4 3.4h4.4V8H3.4zM10.4 5.7h4M12.6 3.9l1.8 1.8-1.8 1.8"),
  flip: `<path d="M8 2v12" ${DASH}/>` + line("M5.2 4.4v7.2H2z") + `<path d="M10.8 4.4v7.2H14z" ${TINT}/>`,
  lock: box(3.5, 7, 9, 6.5, 1.5) + line("M5.5 7V5.2a2.5 2.5 0 0 1 5 0V7"),
  unlock: box(3.5, 7, 9, 6.5, 1.5) + line("M5.5 7V5.2a2.5 2.5 0 0 1 4.7-1.2"),
  compare: line("M2.2 4h4.3v8H2.2zM9.5 4h4.3v8H9.5zM8 1.8v12.4"),
  changeTo: box(2, 2, 5.4, 5.4) + ring(11.3, 11.3, 2.7) + line("M10 4.4h1.6v2.4M9.9 5.4l1.7 1.6 1.7-1.6"),
  swap: line("M3 5.3h10M10.5 2.8 13 5.3l-2.5 2.5M13 10.7H3M5.5 8.2 3 10.7l2.5 2.5"),
  clarify: dot(3.4, 4.2) + dot(3.4, 8) + dot(3.4, 11.8) + line("M6.8 4.2h6.7M6.8 8h6.7M6.8 11.8h6.7"),
  outline: box(2.2, 2.2, 11.6, 11.6) + `<rect x="5.6" y="5.6" width="4.8" height="4.8" rx="0.5" ${DASH}/>`,
  constraint: line("M2.5 13.2h11M2.5 13.2 10.7 5M7.8 13.2a5.3 5.3 0 0 0-1.6-3.7") + ring(12, 3.7, 1.7),

  // ---- Placement: a guide line and bars
  alignLeft: line("M2.5 2v12") + box(5, 3.6, 8.5, 3) + box(5, 9.4, 5, 3),
  alignCenterX: line("M8 2v1.6M8 6.6v2.8M8 12.4V14") + box(2.8, 3.6, 10.4, 3) + box(5, 9.4, 6, 3),
  alignRight: line("M13.5 2v12") + box(2.5, 3.6, 8.5, 3) + box(6, 9.4, 5, 3),
  alignTop: line("M2 2.5h12") + box(3.6, 5, 3, 8.5) + box(9.4, 5, 3, 5),
  alignCenterY: line("M2 8h1.6M6.6 8h2.8M12.4 8H14") + box(3.6, 2.8, 3, 10.4) + box(9.4, 5, 3, 6),
  alignBottom: line("M2 13.5h12") + box(3.6, 2.5, 3, 8.5) + box(9.4, 6, 3, 5),
  alignGrid: dot(3, 3) + dot(8, 3) + dot(13, 3) + dot(3, 8) + dot(13, 8) + dot(3, 13) + dot(8, 13) + dot(13, 13) + ring(8, 8, 2.3),
  justifyLeft: line("M2.5 4h11M2.5 8h6.5M2.5 12h9"),
  justifyCenter: line("M2.5 4h11M4.8 8h6.4M3.5 12h9"),
  justifyRight: line("M2.5 4h11M7 8h6.5M4.5 12h9"),
  fillet: line("M2.5 13.8V9a6.5 6.5 0 0 1 6.5-6.5h4.8") + `<path d="M2.5 6V2.5H6" ${DASH}/>`,
  // A line cut off at the one it crosses, and one that goes on to the next
  trim: line("M6.6 2v12M1.6 8h5M10.2 5.8l4.4 4.4M14.6 5.8l-4.4 4.4"),
  extend: line("M13 2v12M2 8h4.6M9.2 5.8 11.4 8 9.2 10.2") + `<path d="M6.6 8h4.8" ${DASH}/>`,
  breakWire: line("M2 12.2 8 5l6 7.2") + dot(8, 5, 2),
  sliceWire: line("M1.8 8h4.4M9.8 8h4.4M9.4 3.2 6.6 12.8"),
  repeat: line("M2.8 7.6V6.5a2 2 0 0 1 2-2h7.9M10.4 2.2l2.3 2.3-2.3 2.3M13.2 8.4v1.1a2 2 0 0 1-2 2H3.3M5.6 9.2l-2.3 2.3 2.3 2.3"),
  distributeCentersX: line("M4.4 2v2.5M4.4 11.5V14M11.6 2v1M11.6 13v1") + box(2.6, 4.5, 3.6, 7) + box(9.8, 3, 3.6, 10),
  distributeGapsX: line("M2 2.5v11M14 2.5v11") + box(6, 4.5, 4, 7),
  distributeCentersY: line("M2 4.4h2.5M11.5 4.4H14M2 11.6h1M13 11.6h1") + box(4.5, 2.6, 7, 3.6) + box(3, 9.8, 10, 3.6),
  distributeGapsY: line("M2.5 2h11M2.5 14h11") + box(4.5, 6, 7, 4),
  position: line("M8 2v12M2 8h12M6.2 3.8 8 2l1.8 1.8M6.2 12.2 8 14l1.8-1.8M3.8 6.2 2 8l1.8 1.8M12.2 6.2 14 8l-1.8 1.8"),
  array: box(2.2, 2.2, 4, 4) + box(9.8, 2.2, 4, 4) + box(2.2, 9.8, 4, 4) + box(9.8, 9.8, 4, 4),
  group: `<path d="M2.2 5V2.2H5M11 2.2h2.8V5M13.8 11v2.8H11M5 13.8H2.2V11"/>` + box(4.6, 4.6, 4.2, 4.2) + box(7.2, 7.2, 4.2, 4.2),
  appendBoard: box(1.8, 2.5, 7.4, 11, 1.4) + line("M11.4 8h3.4M13.1 6.3v3.4") + dot(4.4, 5.4) + dot(6.6, 10.6),
  repeatLayout: box(1.8, 3, 5, 10) + dot(4.3, 5.7) + dot(4.3, 10.3) + `<rect x="9.2" y="3" width="5" height="10" rx="1" ${DASH}/>` + dot(11.7, 5.7) + dot(11.7, 10.3),
  designBlock: box(2, 2.5, 12, 11, 1.6) + box(4.7, 5.6, 3.6, 4.8, 0.6) + line("M8.3 8h2") + dot(11.2, 8),
  ungroup: box(2.2, 2.2, 5, 5) + box(8.8, 8.8, 5, 5) + `<path d="M10.4 2.2h3.4v3.4M5.6 13.8H2.2v-3.4" ${DASH}/>`,
  moveExact: line("M6 10 12.8 3.2M8.6 3.2h4.2v4.2") + `<path d="M2.6 6v7.4H10" ${DASH}/>`,
  positionRelative: ring(3.9, 12.1, 1.9) + box(8.8, 2.4, 4.8, 4.8) + `<path d="M5.6 10.4 9 7" ${DASH}/>`,

  // ---- The schematic's edit bar
  annotate: line("M2.5 12.5v-9h2.7a2.5 2.5 0 0 1 0 5H2.5M5 8.5l2.7 4M10.3 5.3l2.2-1.8v9M10.3 12.5h4"),
  syncPins: line("M7.5 2.5h5.3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H7.5M8.6 5.2H2M4 3.2l-2 2 2 2M2 10.8h6.6M6.6 8.8l2 2-2 2"),
  rulesCheck: SHIELD + line("M5.7 8l1.6 1.6 3.2-3.4"),
  updatePcb: line("M6 4.6V3.5a1 1 0 0 1 1-1h6.3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-1.1M1.6 8h5.2M4.6 5.8 6.8 8l-2.2 2.2") + ring(10.7, 8, 1.6),
  updateSch: line("M10 4.6V3.5a1 1 0 0 0-1-1H2.7a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1H9a1 1 0 0 0 1-1v-1.1M14.4 8H9.2M11.4 5.8 9.2 8l2.2 2.2M4.4 6h1.8M4.4 10h1.8"),
  decoupling: line("M8 1.8v4.4M2.8 6.2h10.4M2.8 9.8h10.4M8 9.8v4.4"),
  pins: box(4.6, 4.6, 6.8, 6.8, 1) + line("M6.4 4.6V2M9.6 4.6V2M6.4 14v-2.6M9.6 14v-2.6M4.6 6.4H2M4.6 9.6H2M14 6.4h-2.6M14 9.6h-2.6"),
  changeSymbols: line("M2.4 2.2v6.6L8 5.5zM13.9 9.2a4.3 4.3 0 0 1-7.6 2.6M6 14.2v-2.7h2.7M10.4 5.4a4.3 4.3 0 0 1 2.9 1.9M13.7 4.6v2.8h-2.8"),
  variants: BRANCH,
  search: ring(7, 7, 4.4) + line("M10.3 10.3 13.6 13.6"),
  origin: line("M8 1.8v12.4M1.8 8h12.4M8 4.6a3.4 3.4 0 1 0 .01 0z"),
  netChain: line("M1.6 8h2.2M7.2 8h1.6M12.2 8h2.2M3.8 6.2h3.4v3.6H3.8zM8.8 6.2h3.4v3.6H8.8z"),
  netNav: line("M2 8h4.6M6.6 3.4v9.2M6.6 3.4h4M6.6 8h4M6.6 12.6h4") + dot(12.4, 3.4, 1.6) + dot(12.4, 8, 1.6) + dot(12.4, 12.6, 1.6),
  plot: line("M4.6 5.8V2.2h6.8v3.6M4.6 11.2H3.4A1.4 1.4 0 0 1 2 9.8V7.2a1.4 1.4 0 0 1 1.4-1.4h9.2A1.4 1.4 0 0 1 14 7.2v2.6a1.4 1.4 0 0 1-1.4 1.4h-1.2") + box(4.6, 9, 6.8, 5, 0.6),
  datasheet: line("M9.2 2H4.4a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h7.2a1 1 0 0 0 1-1V5.4zM9.2 2v3.4h3.4M6 8.3h4M6 11h4"),
  netlist: line("M8.5 2H4.2a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h2.6M8.5 2l4 4v1.6M8.5 2v3a1 1 0 0 0 1 1h3M8.4 11.4h5.4M11.9 9.4l2 2-2 2"),

  // ---- The board's toolbar and menus
  fit: line("M2.5 6V3.5a1 1 0 0 1 1-1H6M10 2.5h2.5a1 1 0 0 1 1 1V6M13.5 10v2.5a1 1 0 0 1-1 1H10M6 13.5H3.5a1 1 0 0 1-1-1V10"),
  mcad: line("M8 1.8 13.5 4.9v6.2L8 14.2l-5.5-3.1V4.9zM2.7 5 8 8l5.3-3M8 8v6"),
  bot: box(2.8, 5, 10.4, 8.2, 2) + line("M8 5V2.4") + dot(5.9, 9) + dot(10.1, 9),
  autoroute: ring(3.7, 12.3, 1.7) + ring(12.3, 3.7, 1.7) + line("M5.4 12.3h4l2.9-2.9v-4") + `<path d="M4.6 1.6 5.4 3.8 7.6 4.6 5.4 5.4 4.6 7.6 3.8 5.4 1.6 4.6 3.8 3.8z" fill="currentColor" stroke="none"/>`,
  layers: line("M8 2.2 14 5.6 8 9 2 5.6zM2.4 8.8 8 12l5.6-3.2M2.4 11.6"),
  net: ring(3.6, 8, 1.8) + ring(12.4, 8, 1.8) + line("M5.4 8h5.2"),
  sliders: line("M2 4.5h6M12 4.5h2M2 11.5h2M8 11.5h6") + ring(10, 4.5, 1.9) + ring(6, 11.5, 1.9),
  history: line("M2.9 5.5A5.7 5.7 0 1 1 2.3 8M2.5 2.6v3.1h3.1M8 4.9V8l2.1 1.4"),
  refresh: line("M13.2 8a5.2 5.2 0 1 1-1.5-3.7l1.5 1.4M13.2 2.6v3.1h-3.1"),
  palette: line("M8 2.2a5.8 5.8 0 1 0 0 11.6c1 0 1.6-.6 1.6-1.4 0-.5-.3-.9-.3-1.3 0-.5.4-.9 1-.9h1.2A2.3 2.3 0 0 0 13.8 8 5.8 5.8 0 0 0 8 2.2z") + dot(5.2, 7.4, 0.95) + dot(7.2, 5.1, 0.95) + dot(10.2, 5.7, 0.95),
  eye: EYE + ring(8, 8, 1.9),
  eyeOff: EYE + line("M2.8 2.8l10.4 10.4"),

  // ---- What every page has
  close: line("M4 4l8 8M12 4l-8 8"),
  play: line("M5 3.2v9.6L12.8 8z"),
  stop: box(3.8, 3.8, 8.4, 8.4),
  cursors: line("M5 2.2v11.6M11 2.2v11.6M7 8h2"),
  check: line("M3.2 8.4 6.5 11.6 12.8 4.6"),
  plus: line("M8 3.2v9.6M3.2 8h9.6"),
  equal: line("M3.2 5.8h9.6M3.2 10.2h9.6"),
  notEqual: line("M3.2 5.8h9.6M3.2 10.2h9.6M10.4 2.8 5.6 13.2"),
  matchProperties: box(2, 2, 5, 5) + `<rect x="9" y="9" width="5" height="5" rx="1" ${TINT}/>` + line("M10 2.5h1.5a1 1 0 0 1 1 1V6M10.8 4.6l1.7 1.7 1.7-1.7"),
  minus: line("M3.2 8h9.6"),
  more: dot(3.5, 8, 1.4) + dot(8, 8, 1.4) + dot(12.5, 8, 1.4),
  chevronUp: line("M4 10l4-4 4 4"),
  chevronDown: line("M4 6l4 4 4-4"),
  chevronLeft: line("M10 4 6 8l4 4"),
  chevronRight: line("M6 4l4 4-4 4"),
  newTab: line("M7 3.5H4.2a1 1 0 0 0-1 1v7.3a1 1 0 0 0 1 1h7.3a1 1 0 0 0 1-1V9M9.6 2.8h3.6v3.6M13 3 7.8 8.2"),
  arrowUp: line("M8 13V3.2M3.8 7.4 8 3.2l4.2 4.2"),
  arrowDown: line("M8 3v9.8M3.8 8.6 8 12.8l4.2-4.2"),
  toTop: line("M3.5 2.8h9M8 13.4V6M4.4 9.4 8 5.8l3.6 3.6"),
  toBottom: line("M3.5 13.2h9M8 2.6V10M4.4 6.6 8 10.2l3.6-3.6"),
  download: line("M8 2.4v7.8M4.8 7.2 8 10.4l3.2-3.2M3 13.4h10"),
  warning: line("M8 2.4 14.2 13H1.8zM8 6.4v3") + dot(8, 11.2, 0.9),
  help: ring(8, 8, 5.9) + line("M6.2 6.3a1.9 1.9 0 0 1 3.7.6c0 1.3-1.9 1.5-1.9 2.6") + dot(8, 11.5, 0.9),
  feedback: line("M3.3 3h9.4a.8.8 0 0 1 .8.8v6.1a.8.8 0 0 1-.8.8H7.5l-3 2.5v-2.5H3.3a.8.8 0 0 1-.8-.8V3.8a.8.8 0 0 1 .8-.8zM5.5 5.8h5M5.5 8h3"),
  settings: line("M12.57 8.56L14.05 9.37L13.24 11.31L11.63 10.83L10.83 11.63L11.31 13.24L9.37 14.05L8.56 12.57L7.44 12.57L6.63 14.05L4.69 13.24L5.17 11.63L4.37 10.83L2.76 11.31L1.95 9.37L3.43 8.56L3.43 7.44L1.95 6.63L2.76 4.69L4.37 5.17L5.17 4.37L4.69 2.76L6.63 1.95L7.44 3.43L8.56 3.43L9.37 1.95L11.31 2.76L10.83 4.37L11.63 5.17L13.24 4.69L14.05 6.63L12.57 7.44z") + ring(8, 8, 1.8),
  share: ring(12, 3.8, 1.8) + ring(4, 8, 1.8) + ring(12, 12.2, 1.8) + line("M5.6 7.1 10.4 4.7M5.6 8.9l4.8 2.4"),
  user: ring(8, 5.2, 2.7) + line("M3 13.5c.8-2.4 2.7-3.7 5-3.7s4.2 1.3 5 3.7"),
  users: ring(6, 5.5, 2.3) + line("M2 13.3c.6-2 2.1-3.1 4-3.1s3.4 1.1 4 3.1") + ring(11.2, 5.8, 1.8) + line("M11.5 10.3c1.3.3 2.2 1.2 2.6 2.8"),
  org: box(2.5, 2.5, 11, 11, 2) + line("M5.5 5.5h1M9.5 5.5h1M5.5 8.5h1M9.5 8.5h1M6.5 13.5V11h3v2.5"),
  folder: line("M2 4.5A1.5 1.5 0 0 1 3.5 3H6.2l1.4 1.5h4.9A1.5 1.5 0 0 1 14 6v6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 12z"),
  repo: box(2.5, 2.5, 11, 11, 2) + ring(5.5, 10.5, 1.3) + ring(10.5, 5.5, 1.3) + line("M6.5 9.5 9.5 6.5"),
  shield: SHIELD,
  key: ring(5.5, 8.5, 2.8) + line("M8.3 8.5H14M11.5 8.5v2M13.5 8.5v1.6"),
  plugin: line("M6.2 4.1V3.7a1.8 1.8 0 0 1 3.6 0v.4h2.4a1 1 0 0 1 1 1v2.3h-.4a1.8 1.8 0 0 0 0 3.6h.4v1.9a1 1 0 0 1-1 1H3.3a1 1 0 0 1-1-1V5.1a1 1 0 0 1 1-1z"),
  plug: line("M6 2.5v3M10 2.5v3M4.5 5.5h7v2a3.5 3.5 0 0 1-7 0zM8 11v2.5"),
  mail: box(2, 3.5, 12, 9, 1.5) + line("M2.5 4.5 8 8.6l5.5-4.1"),
  globe: ring(8, 8, 5.8) + line("M2.5 8h11M8 2.2c1.7 1.6 2.5 3.6 2.5 5.8S9.7 12.2 8 13.8M8 2.2C6.3 3.8 5.5 5.8 5.5 8s.8 4.2 2.5 5.8"),
  unlink: line("M5.3 7.2 4 8.5a2.5 2.5 0 0 0 3.5 3.5l1.3-1.3M10.7 8.8 12 7.5A2.5 2.5 0 0 0 8.5 4L7.2 5.3M2.8 2.8l10.4 10.4"),
  link: line("M6.5 9.5 9.5 6.5M5.3 7.2 4 8.5a2.5 2.5 0 0 0 3.5 3.5l1.3-1.3M10.7 8.8 12 7.5A2.5 2.5 0 0 0 8.5 4L7.2 5.3"),
  gauge: line("M3.2 11.8a5.8 5.8 0 1 1 9.6 0M8 8.5l2.6-2.6") + ring(8, 8.5, 1),
  git: BRANCH,
  move: line("M3 8h10M9.5 4.5 13 8l-3.5 3.5"),
  signOut: line("M6 2.5H3.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1H6M10.5 5 13.5 8l-3 3M6.5 8h7"),
  tag: line("M2.5 8.2V3.5a1 1 0 0 1 1-1h4.7l5.3 5.3a1 1 0 0 1 0 1.4l-4.3 4.3a1 1 0 0 1-1.4 0z") + dot(5.5, 5.5),
  sparkles: line("M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6z"),
} as const satisfies Record<string, string>;

export type IconName = keyof typeof ICONS;

/** The icon as markup, for innerHTML and the menus (it is decorative: what it stands for has a name of its own). */
export const iconSvg = (name: IconName, className = "ic") =>
  `<svg class="${className}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

/** The icon as an element. */
export function icon(name: IconName, className?: string): SVGSVGElement {
  const t = document.createElement("template");
  t.innerHTML = iconSvg(name, className);
  return t.content.firstChild as SVGSVGElement;
}
