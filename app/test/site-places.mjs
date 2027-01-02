// SPDX-License-Identifier: AGPL-3.0-or-later
// What the website's pictures of places (app/src/places/places.ts) show, for site-features.mjs's scene "places": each
// is opened by its link, on RoyalBlue54L Feather. The picture is the panel's settings with the part of the board or the
// sheet beside them that they are about.
//
//   at      what is in the middle of what shows of the board or the sheet: a part or symbol, or [x, y] in mm
//   on      a symbol of the sheet that [x, y] is on
//   mm      how wide that is
//   set     entries for a page that is empty in this project (pointers into the panel's page, not applied)
//   after   a button to press then

import { PLACES } from "../src/places/places.ts";

const BOARD = { at: "U5", mm: 17 };
const SHEET = { at: "U2", mm: 104 };
const PARTS = { at: "C21", mm: 80 };
const USB = { at: "U3", mm: 13 };

const USB_RULES = `(version 1)

# USB: matched, and short
(rule usb
  (condition
    "A.hasNetclass('USB_DIFF')")
  (constraint skew (max 0.15mm))
  (constraint length (max 30mm)))

# Keep copper off the battery net
(rule battery
  (condition
    "A.NetName == '+BATT'")
  (constraint clearance (min 0.2mm)))
`;
const profile = (order, o) => ({
  order, type: 0, target_impedance: 50, frequency: 1e9, model_solder_mask: true, enable_time_domain_tuning: false,
  via_prop_delay: 0, net_chain_bridge_prop_delay: 0, layer_entries: [], via_overrides: [], ...o,
});

export const SETUP_PAGES = {
  "board-setup/component-classes": {
    ...BOARD,
    set: {
      "/assignments": [
        { component_class: "RF", conditions_operator: "ALL", conditions: { SHEET_NAME: { primary: "nRF54L15" }, SIDE: { primary: "Front" } } },
        { component_class: "POWER", conditions_operator: "ANY", conditions: { REFERENCE: { primary: "U2, L1" } } },
      ],
    },
  },
  "board-setup/constraints": BOARD,
  "board-setup/defaults": { at: [162, 105], mm: 20 },
  "board-setup/drill-chart": { at: [150, 105], mm: 20 },
  "board-setup/embedded-files": { at: "J3", mm: 16 },
  "board-setup/finish": { at: [133, 105], mm: 20 },
  "board-setup/layers": BOARD,
  "board-setup/length-tuning": USB,
  "board-setup/mask-paste": { at: "U2", mm: 10, set: { "/solder_mask_expansion": 0.05, "/solder_mask_min_width": 0.1, "/solder_paste_margin_ratio": -0.05 } },
  "board-setup/microvia-stacks": {
    at: "U1", mm: 12,
    set: {
      "/via_stack_presets": [
        { name: "Fan-out", start_layer: "F.Cu", end_layer: "In2.Cu", staggered: true, via_size: 0.25, via_drill: 0.1, use_netclass: false, filled: true, capped: false, pitch: 0.3 },
      ],
    },
  },
  "board-setup/net-classes": USB,
  "board-setup/rules": { ...USB, set: { "/sharedcopper/design_rules": USB_RULES }, after: "Check Rule Syntax" },
  "board-setup/severities": BOARD,
  "board-setup/sizes": {
    at: "U2", mm: 12,
    set: { "/track_widths": [0, 0.15, 0.3], "/via_dimensions": [{ diameter: 0, drill: 0 }, { diameter: 0.45, drill: 0.2 }, { diameter: 0.6, drill: 0.3 }] },
  },
  "board-setup/teardrops": { at: [157, 106.3], mm: 8 },
  "board-setup/text-variables": { at: [142, 105], mm: 20, set: { "/text_variables": { REVISION: "1.2", ASSEMBLY_DATE: "2027-01" } } },
  "board-setup/tuning-profiles": {
    ...USB,
    set: {
      "/profiles": {
        "USB 90 ohm": profile(0, {
          type: 1, target_impedance: 90, enable_time_domain_tuning: true,
          layer_entries: [{ signal_layer: "F.Cu", top_reference_layer: "", bottom_reference_layer: "In1.Cu", width: 125000, diff_pair_gap: 150000, delay: 0 }],
        }),
      },
    },
  },
  "board-setup/zones": { at: "U2", mm: 10 },
  "sch-setup/annotation": PARTS,
  "sch-setup/bus-aliases": { at: [88, 110], on: "J1", mm: 62, set: { "/schematic/bus_aliases": { SPI: ["SCK", "MOSI", "MISO"], UART: ["TX", "RX"] } } },
  "sch-setup/field-templates": {
    ...PARTS,
    set: { "/schematic/drawing/field_names": [{ name: "MPN", visible: false, url: false }, { name: "Supplier link", visible: false, url: true }] },
  },
  "sch-setup/formatting": SHEET,
  "sch-setup/net-chains": {
    at: "J8", mm: 66,
    set: {
      "/chains": {
        SWDCLK: { nets: ["/Debugger/TRG_SWDCLK_NRF52", "/Debugger/SWD_TRG.SWDCLK", "Net-(J8-SWCLK)"] },
        SWDIO: { nets: ["/Debugger/TRG_SWDIO_NRF52", "/Debugger/SWD_TRG.SWDIO", "Net-(J8-SWDIO)"] },
      },
      "/net_chain_classes": { SWDCLK: "SWD", SWDIO: "SWD" },
    },
  },
  "sch-setup/net-classes": { at: "J3", mm: 90 },
  "sch-setup/pin-map": SHEET,
  "sch-setup/severities": PARTS,
  "sch-setup/symbol-parity": SHEET,
};

/** The picture's size, in CSS pixels. (It's shown about 560 wide.) */
const W = 640, H = 420;

/** Put the entries of @a id in its page of a setup panel, which is open. */
const fill = (page, id) =>
  page.evaluate(({ sch, set }) => {
    const panel = sch ? window.sharedcopper.project.setup : window.sharedcopper.collab.boardSetup;
    for (const [ptr, value] of Object.entries(set)) panel.set(ptr, value);
    panel.render();
  }, { sch: id.startsWith("sch-"), set: SETUP_PAGES[id].set ?? {} });

/**
 * What sticks out of each page of Board Setup (@a of "board-setup") or Schematic Setup ("sch-setup") at its right, with
 * the entries above in it: {} if every page fits its panel. (For board-setup.mjs and sch-setup.mjs. Nothing is applied.)
 */
export async function tooWide(page, of) {
  const wide = {};
  for (const id of Object.keys(SETUP_PAGES).filter((id) => id.startsWith(`${of}/`))) {
    const { open } = PLACES.find((p) => p.id === id);
    await page.evaluate(({ sch, to }) => (sch ? window.sharedcopper.project.setup : window.sharedcopper.collab.boardSetup).show(to), { sch: of === "sch-setup", to: open.page });
    await page.waitForTimeout(150);
    await fill(page, id);
    const out = await page.locator(`#${of} .setup-body`).evaluate((body) => {
      const edge = body.parentElement.getBoundingClientRect().right + 0.5;
      return [...body.querySelectorAll("*")].filter((e) => e.checkVisibility() && e.getBoundingClientRect().right > edge).map((e) => `${e.className || e.tagName} ${e.textContent.trim().slice(0, 40)}`);
    });
    if (out.length) wide[id] = out.slice(0, 3);
  }
  return wide;
}

/** Fill and frame the page of a setup panel that is open on @a page; the part of the page the picture is. */
export async function frameSetup(page, id) {
  const { at, on, mm, after } = SETUP_PAGES[id];
  const sch = id.startsWith("sch-");
  await fill(page, id);
  const body = page.locator(".setup-body:visible");
  if (after) {
    await body.getByRole("button", { name: after }).click();
    await page.waitForTimeout(700);
  }
  const canvas = await page.locator(sch ? "#sch-canvas" : "#stage").boundingBox();
  // The settings start at the top of the canvas, or as near as they get
  const top = await body.evaluate((el, want) => {
    for (let e = el.parentElement; e; e = e.parentElement) {
      if (e.scrollHeight <= e.clientHeight || !/auto|scroll/.test(getComputedStyle(e).overflowY)) continue;
      e.scrollTop += el.getBoundingClientRect().top - want;
      break;
    }
    return el.getBoundingClientRect().top;
  }, canvas.y + 6);
  const box = await body.boundingBox();
  const y = Math.round(Math.min(Math.max(top - 3, canvas.y), canvas.y + canvas.height - H));
  const left = box.x < 640;
  const clip = { x: left ? 0 : page.viewportSize().width - W, y, width: W, height: H };
  // The middle of what shows of the canvas
  const from = Math.max(clip.x, canvas.x), to = Math.min(clip.x + W, canvas.x + canvas.width, left ? Infinity : box.x - 8);
  const px = (from + to) / 2 - canvas.x, py = y + H / 2 - canvas.y, k = (mm * 1e6) / (to - from);
  await page.evaluate(async ({ sch, at, on, px, py, k, w, h }) => {
    const { collab, project } = window.sharedcopper;
    if (sch) {
      const [s] = await project.findSymbols([on ?? at]);
      if (s.path) await project.pane.showSheet(s.path);
      const [x, y] = on ? at.map((v) => v * 1e6) : [s.bbox[0] + s.bbox[2] / 2, s.bbox[1] + s.bbox[3] / 2];
      await project.pane.setViewport({ cx: x + (w / 2 - px) * k, cy: y + (h / 2 - py) * k, nmPerCssPixel: k });
    } else {
      const middle = ({ bbox: [x, y, w, h] }) => [x + w / 2, y + h / 2];
      const [x, y] = Array.isArray(at) ? at.map((v) => v * 1e6) : middle((await collab.list("FOOTPRINT")).find((f) => (f.ref ?? f.reference) === at));
      await collab.view.setViewport(x - px * k, y - py * k, k);
    }
  }, { sch, at, on, px, py, k, w: canvas.width, h: canvas.height });
  return clip;
}
