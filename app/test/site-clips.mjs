// SPDX-License-Identifier: AGPL-3.0-or-later
// Looping clips for the public website, recorded by site-shots.mjs (--clips) on the scenes it stages. A clip is a
// run of frames, each a PNG screenshot at the page's device scale (2×, as crisp as the stills; not Playwright's
// recordVideo), taken one at a time as the scene is stepped: a frame per 1/30 s of the clip, whatever the page took
// to get there (the server's DRC, an update's round trip). Each frame is taken twice, in the light and the dark
// theme (prefers-color-scheme), so the two clips match frame for frame. A page's own pointer isn't in a screenshot:
// an arrow drawn over the page stands for it. scripts/site-shots-test.sh encodes the frames.
import { link, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const FPS = 30;

// A plain arrow pointer, black with a white edge (the tip at 1,1)
const ARROW =
  '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="22" viewBox="0 0 15 22"><path d="M1 1v17.5l4.3-4.2 3.1 7 3-1.3-3-6.9h6z" fill="#111" stroke="#fff" stroke-width="1.3" stroke-linejoin="round"/></svg>';

/** The arrow that stands for @a page's pointer in its frames. */
export async function addPointer(page) {
  await page.evaluate((svg) => {
    const el = document.createElement("div");
    el.id = "clip-pointer";
    el.innerHTML = svg;
    Object.assign(el.style, { position: "fixed", left: "0", top: "0", width: "15px", height: "22px", pointerEvents: "none", zIndex: "2147483647", transform: "translate(-100px, -100px)" });
    document.body.append(el);
  }, ARROW);
}

export const removePointer = (page) => page.evaluate(() => document.getElementById("clip-pointer")?.remove());

/** Move @a page's pointer (a real move: its presence and hover) and the arrow drawn for it. */
export async function pointTo(page, x, y) {
  await page.mouse.move(x, y);
  await page.evaluate(([x, y]) => (document.getElementById("clip-pointer").style.transform = `translate(${x - 1}px, ${y - 1}px)`), [x, y]);
}

/** Ease in and out, for a pointer's glide: @a t in [0, 1]. */
export const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

export class Clip {
  /**
   * @a page: the page recorded; @a dir: where the frames go (<dir>/<name>-light/, <name>-dark/); @a scan: what must
   * not ship, checked on each frame taken ({ leaks, popups }); @a ready: waited for before each frame. @a dry: a
   * rehearsal: the scene is stepped and waited for as when recording, but no frames are taken.
   */
  constructor({ page, dir, name, scan, ready, dry = false }) {
    Object.assign(this, { page, name, scan, ready, dry });
    this.dirs = { light: join(dir, `${name}-light`), dark: join(dir, `${name}-dark`) };
    this.count = 0;
    this.taken = 0;
    this.last = null;
    this.leaks = [];
    this.popups = new Set();
  }

  async init() {
    if (this.dry) return this;
    for (const d of Object.values(this.dirs)) await mkdir(d, { recursive: true });
    return this;
  }

  file(theme, i) {
    return join(this.dirs[theme], `${String(i).padStart(5, "0")}.png`);
  }

  /** One frame of the scene as it is now, in both themes, shown for @a frames frames. */
  async take(frames = 1) {
    await this.ready();
    if (this.dry) return;
    const found = await this.scan();
    for (const l of found.leaks) this.leaks.push(`frame ${this.count}: ${l}`);
    for (const p of found.popups) this.popups.add(p);
    const header = () => this.page.evaluate(() => getComputedStyle(document.querySelector(".toolbar")).backgroundColor);
    const light = await this.page.screenshot({ type: "png" });
    const lightHeader = await header();
    await this.page.emulateMedia({ colorScheme: "dark" });
    await this.page.waitForTimeout(200);
    if ((await header()) === lightHeader) throw new Error(`${this.name} frame ${this.count}: the dark frame has the light header`);
    const dark = await this.page.screenshot({ type: "png" });
    await this.page.emulateMedia({ colorScheme: "light" });
    await this.page.waitForTimeout(200);
    await writeFile(this.file("light", this.count), light);
    await writeFile(this.file("dark", this.count), dark);
    this.last = this.count++;
    this.taken++;
    await this.hold(frames - 1);
  }

  /** The last frame shown for @a frames more frames. */
  async hold(frames) {
    if (this.dry) return;
    for (let i = 0; i < frames; i++, this.count++) for (const t of ["light", "dark"]) await link(this.file(t, this.last), this.file(t, this.count));
  }

  /** @a frames frames of a change: @a step(t) for t from 1/frames to 1, a frame after each. */
  async tween(frames, step) {
    for (let i = 1; i <= frames; i++) {
      await step(i / frames);
      await this.take();
    }
  }

  summary() {
    return { frames: this.count, seconds: this.count / FPS, taken: this.taken, leaks: this.leaks, popups: [...this.popups] };
  }
}
