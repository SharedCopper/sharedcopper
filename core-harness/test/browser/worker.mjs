// SPDX-License-Identifier: AGPL-3.0-or-later
// Web Worker side of the browser test: loads the KiCad web core (Embind module) and runs
// load -> save, DRC with zone refill, and stats on each board, timing every step. Everything is
// synchronous inside the worker (the module blocks on its thread pool, which is legal here and
// never on a page's main thread). Posts one result object back.
import createKiCadCore from "/core/kicad-web-core.mjs";

const fetchBytes = async (url) => new Uint8Array(await (await fetch(url)).arrayBuffer());
const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

self.onmessage = async (event) => {
  const { boards, threads } = event.data;
  const result = { crossOriginIsolated: self.crossOriginIsolated,
                   hardwareConcurrency: navigator.hardwareConcurrency, boards: [] };
  try {
    let t = performance.now();
    const core = await createKiCadCore();
    result.moduleMs = performance.now() - t;

    const cfg = "/home/web_user/.config/kicad";
    for (const dir of [cfg, `${cfg}/10.99`]) {
      core.FS.mkdirTree(dir);
      core.FS.writeFile(`${dir}/kicad_advanced`, `MaximumThreads=${threads}\n`);
      core.FS.writeFile(`${dir}/fp-lib-table`, "(fp_lib_table\n  (version 7)\n)\n");
      core.FS.writeFile(`${dir}/sym-lib-table`, "(sym_lib_table\n  (version 7)\n)\n");
    }

    t = performance.now();
    core.init("{}");
    result.initMs = performance.now() - t;
    result.selfCheck = JSON.parse(core.selfCheck());

    for (const name of boards) {
      const r = { board: name };
      const pcb = await fetchBytes(`/boards/${name}/${name}.kicad_pcb`);
      const proResp = await fetch(`/boards/${name}/${name}.kicad_pro`);
      const pro = proResp.ok ? new Uint8Array(await proResp.arrayBuffer()) : null;
      const expected = await fetchBytes(`/expected/${name}/${name}.kicad_pcb`);

      t = performance.now();
      const h = core.loadBoard(pcb, pro);
      r.loadMs = performance.now() - t;

      t = performance.now();
      const saved = core.saveBoard(h);
      r.saveMs = performance.now() - t;
      r.saveMatchesKicadCli = same(saved, expected);

      t = performance.now();
      const drc = JSON.parse(core.runDrc(h, JSON.stringify({ refillZones: true })));
      r.drcWithFillMs = performance.now() - t;
      r.summary = drc.summary;
      r.stats = JSON.parse(core.stats(h));
      core.freeBoard(h);
      result.boards.push(r);
    }
  } catch (e) {
    result.error = String(e && e.stack || e);
  }
  self.postMessage(result);
};
