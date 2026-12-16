// SPDX-License-Identifier: AGPL-3.0-or-later
// What a client's user sees of the board, for the browser tests: the stage as composited on screen
// (either renderer), and whether something is drawn along given world polylines.

/** The stage of a Playwright page (the board, composited), as base64 PNG. */
export async function stageShot(page) {
  const clip = await page.evaluate(() => {
    const r = document.getElementById("stage").getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  });
  return (await page.screenshot({ clip })).toString("base64");
}

/**
 * Is something drawn over @a under along these world polylines? @a under shows the board without
 * the items in question (their layer hidden), @a shot with them: points on the middle 80% of each
 * segment where the two differ, so it holds over copper, zones and silkscreen. `tracks`:
 * `[{ pts: [x0, y0, x1, y1, ...] }]` (nm); both shots from stageShot() with the same camera.
 * @returns {{ sampled: number, drawn: number }}
 */
export function drawnOver(page, under, shot, tracks) {
  return page.evaluate(
    async ({ under, shot, tracks }) => {
      const decode = async (b64) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const cv = new OffscreenCanvas(bmp.width, bmp.height);
        const ctx = cv.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(bmp, 0, 0);
        return ctx.getImageData(0, 0, bmp.width, bmp.height);
      };
      const [u, s] = [await decode(under), await decode(shot)];
      const api = window.sharedcopper.collab;
      const st = document.getElementById("stage").getBoundingClientRect();
      const px = (x, y) => {
        const p = api.toClient(x, y);
        return [Math.round(p.x - Math.round(st.left)), Math.round(p.y - Math.round(st.top))];
      };
      let sampled = 0, drawn = 0;
      for (const t of tracks)
        for (let i = 0; i + 3 < t.pts.length; i += 2) {
          const [x0, y0, x1, y1] = t.pts.slice(i, i + 4);
          const n = Math.max(4, Math.round(Math.hypot(...px(x1, y1).map((v, j) => v - px(x0, y0)[j])) / 2));
          for (let k = 0; k <= n; k++) {
            const f = 0.1 + (0.8 * k) / n;
            const [x, y] = px(x0 + (x1 - x0) * f, y0 + (y1 - y0) * f);
            if (x < 0 || y < 0 || x >= u.width || y >= u.height) continue;
            const o = (y * u.width + x) * 4;
            sampled++;
            if (Math.abs(u.data[o] - s.data[o]) + Math.abs(u.data[o + 1] - s.data[o + 1]) + Math.abs(u.data[o + 2] - s.data[o + 2]) > 60)
              drawn++;
          }
        }
      return { sampled, drawn };
    },
    { under, shot, tracks },
  );
}

/** Show or hide the view layer named @a name ("Tracks", "Zones") on a page's canvas. */
export function setViewLayer(page, name, visible) {
  return page.evaluate(
    async ([name, visible]) => {
      const c = window.sharedcopper.collab.client;
      const { layers } = await c.request("sharedcopper.viewer.v1.Layers", {});
      const l = layers.find((x) => x.name === name);
      if (!l) throw new Error(`no view layer ${name}`);
      await c.request("sharedcopper.viewer.v1.SetLayerVisible", { layer: l.id, visible });
    },
    [name, visible],
  );
}

/** The stage with the view layer named @a name ("Tracks") hidden, then shown again; base64 PNG. */
export async function stageShotWithout(page, name) {
  const set = async (visible) => {
    await setViewLayer(page, name, visible);
    await page.evaluate(() => window.sharedcopper.collab.view.drawn());
  };
  await set(false);
  const shot = await stageShot(page);
  await set(true);
  return shot;
}

/**
 * Enough points sampled, and at least @a fraction of them drawn. Points where a track crosses a pad
 * or other copper of its own colour look undrawn, so a drawn track scores 0.55–1 (a route's drag on
 * Cairo the least); a missing one scored 0.05–0.1.
 */
export const shown = (d, fraction = 0.5) => !!d && d.sampled >= 5 && d.drawn >= fraction * d.sampled;
