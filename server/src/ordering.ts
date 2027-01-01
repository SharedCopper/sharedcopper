// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Ordering a board (plans/ordering.md): its files are made the way a board house wants them, and sent there when somebody says
// so. The answer is the house's own page, where the person orders in their own account: nothing is ordered or paid here.
//
//   prepare()   has KiCad make the files. Nothing leaves the server. They are kept in memory for a while, for the next step
//   send()      uploads them to the house, which answers with the page to go on with
//   download()  the same files, for a house without an upload, or for whoever prefers to do it by hand
//
// PCBWay and AISLER take uploads the way their own open-source plug-ins for KiCad make them. JLCPCB has no upload without
// its API: its files are downloaded.

import { randomUUID } from "node:crypto";
import { zipSync } from "fflate";
import type { PcbExportOptions, PcbExportResult } from "./jobs.ts";
import { boardFacts, fieldNames, orderParts, PART_COLUMNS } from "./order-board.ts";
import { aislerFiles, jlcpcbFiles, lcscOf, pcbwayFiles, type Exports, type Files } from "./order-files.ts";

export type HouseId = "pcbway" | "aisler" | "jlcpcb";

/** What is asked of a house over the network (fetch(), or a test's). */
type Call = (url: string, init?: RequestInit) => Promise<Response>;

interface BoardHouse {
  name: string;
  /** Where its uploads go; every link it answers with must lead back to it. */
  origin: string;
  /** Its page for an order that starts with a download. */
  page: string;
  odb?: true;
  files(x: Exports): Files;
  /** Sends @a zip; the page to go on with. None: its files are downloaded. */
  upload?(zip: Blob, order: Order, origin: string, call: Call): Promise<unknown>;
}

/** What the page is told about an order's files. */
export interface OrderSummary {
  id: string;
  house: HouseId;
  /** The board's revision that they are of. */
  seq: number;
  /** In mm. */
  width: number;
  height: number;
  copperLayers: number;
  /** Parts that are placed, those of them that have no number that the house knows parts by (if it has such), and
   *  references that several parts share. */
  parts: number;
  unnumbered: string[];
  shared: string[];
  files: { name: string; size: number }[];
}

interface Order extends OrderSummary {
  doc: string;
  title: string;
  data: Files;
  until: number;
}

/** The board that is ordered: a DocSession. */
export interface OrderedBoard {
  id: string;
  name: string;
  /** Its revision. */
  seq: number;
  save(): { data: Uint8Array };
  pcbExports(exports: { command: string; options: PcbExportOptions }[], at?: { seq?: number }): Promise<(PcbExportResult & { seq: number })[]>;
}

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const zipped = (files: Files) => zipSync(files);

async function json(res: Response) {
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

function form(zip: Blob, name: string, fields: Record<string, string>) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  f.set("upload[file]", zip, name);
  return f;
}

/** How long AISLER gets to read the files before its page is opened anyway: it shows how far it is itself. */
const AISLER_MS = 45_000;

const HOUSES: Record<HouseId, BoardHouse> = {
  pcbway: {
    name: "PCBWay",
    origin: "https://www.pcbway.com",
    page: "https://www.pcbway.com/orderonline.aspx",
    files: pcbwayFiles,
    async upload(zip, order, origin, call) {
      const body = form(zip, `${order.title}.zip`, { boardWidth: String(order.width), boardHeight: String(order.height), boardLayer: String(order.copperLayers) });
      return (await json(await call(`${origin}/Common/KiCadUpFile/`, { method: "POST", body }))).redirect;
    },
  },
  aisler: {
    name: "AISLER",
    origin: "https://aisler.net",
    page: "https://aisler.net/p/new",
    odb: true,
    files: aislerFiles,
    async upload(zip, order, origin, call) {
      const project = await json(await call(`${origin}/p/new.json?ref=KiCadPush`));
      const upload = at(project.upload_url, origin, "AISLER");
      const sent = await json(await call(upload, { method: "POST", body: form(zip, `${order.title}.zip`, { "upload[title]": order.title }) }));
      const callback = at(sent.callback, origin, "AISLER");
      for (const end = Date.now() + AISLER_MS; Date.now() < end; await wait(1000)) {
        const { progress, message } = await json(await call(callback));
        if (progress === -1) throw fail(422, typeof message === "string" && message ? `AISLER couldn't read the board: ${message}` : "AISLER couldn't read the board.");
        if (Number(progress) >= 100) break;
      }
      return sent.redirect;
    },
  },
  jlcpcb: {
    name: "JLCPCB",
    origin: "https://jlcpcb.com",
    page: "https://cart.jlcpcb.com/quote",
    files: (x) => jlcpcbFiles(x, zipped),
  },
};

/** The address @a url that a house answered, if it leads to @a origin (its own, or a name below it). */
function at(url: unknown, origin: string, name: string) {
  const own = new URL(origin);
  const to = typeof url === "string" ? URL.parse(url, origin) : null;
  const host = own.hostname.replace(/^www\./, "");
  if (!to || to.protocol !== own.protocol || (to.host !== own.host && to.hostname !== host && !to.hostname.endsWith(`.${host}`))) {
    throw fail(502, `${name} sent an unexpected reply. Download the files and upload them on ${name}'s site instead.`);
  }
  return to.href;
}

/** How long prepared files wait for somebody to send or download them, and for how many orders. */
const KEEP_MS = 15 * 60_000;
const KEEP = 20;
const COMMON_MS = 2 * 60_000;
const SEND_MS = 80_000;

export class Ordering {
  private readonly call: Call;
  private readonly origins: Partial<Record<HouseId, string>>;
  private readonly orders = new Map<string, Order>();
  private readonly exports = new Map<string, ReturnType<typeof commonExports>>();

  /** @a origins: a test's stand-ins for the houses. */
  constructor(origins: Partial<Record<HouseId, string>> = {}, call: Call = fetch) {
    this.origins = origins;
    this.call = call;
  }

  /** The houses, in the order the page lists them. */
  houses() {
    return (Object.entries(HOUSES) as [HouseId, BoardHouse][]).map(([id, h]) => ({ id, name: h.name, upload: !!h.upload, page: h.page }));
  }

  /** @a house's files for the board @a doc, of its design variant @a variant ("" the default). */
  async prepare(doc: OrderedBoard, house: string, variant: string): Promise<OrderSummary> {
    if (!Object.hasOwn(HOUSES, house)) throw fail(400, `Unknown board house. There are ${Object.keys(HOUSES).join(", ")}.`);
    const { odb, files } = HOUSES[house as HouseId];
    const title = doc.name.replace(/[\\/:*?"<>|]/g, "-");
    const { seq, width, height, facts, parts, plots, netlist } = await this.common(doc, variant);
    // (Of the same revision, whatever was drawn since)
    const [odbpp] = odb ? await made(doc, [["odb", { compression: "zip", units: "mm", ...ofVariant(variant) }]], seq) : [];
    const placed = parts.filter((p) => p.place && !p.dnp);
    const bought = parts.filter((p) => p.inBom && !p.dnp);
    const count = new Map<string, number>();
    for (const p of parts) count.set(p.reference, (count.get(p.reference) ?? 0) + 1);
    const data = files({ name: title, plots, netlist, odb: odbpp && Object.values(filesOf(odbpp))[0], parts });
    const order: Order = {
      id: randomUUID(),
      house: house as HouseId,
      seq,
      width,
      height,
      copperLayers: facts.copper.length,
      parts: placed.length,
      unnumbered: house === "jlcpcb" ? bought.filter((p) => !lcscOf(p)).map((p) => p.reference) : [],
      shared: [...count].flatMap(([ref, n]) => (n > 1 ? [ref] : [])),
      files: Object.entries(data).map(([name, d]) => ({ name, size: d.length })),
      doc: doc.id,
      title,
      data,
      until: Date.now() + KEEP_MS,
    };
    this.orders.set(order.id, order);
    this.forget();
    return summary(order);
  }

  /** What every house gets of the board as it is now: made once, however many houses somebody looks at. */
  private common(doc: OrderedBoard, variant: string) {
    const key = JSON.stringify([doc.id, doc.seq, variant]);
    let making = this.exports.get(key);
    if (!making) {
      making = commonExports(doc, variant);
      this.exports.set(key, making);
      making.catch(() => this.exports.delete(key));
      // (They are a board's Gerbers and a few tables)
      setTimeout(() => this.exports.delete(key), COMMON_MS).unref();
    }
    return making;
  }

  /** The prepared order @a id of the board @a doc. */
  private of(doc: string, id: string) {
    this.forget();
    const order = this.orders.get(id);
    if (!order || order.doc !== doc) throw fail(404, "These files have expired. Close and reopen Order Boards to make them again.");
    return order;
  }

  private forget() {
    for (const [id, o] of this.orders) if (o.until < Date.now() || this.orders.size > KEEP) this.orders.delete(id);
  }

  download(doc: string, id: string) {
    const order = this.of(doc, id);
    return { name: `${order.title}-${order.house}.zip`, zip: zipSync(order.data) };
  }

  /** One of the files of the prepared order @a id. */
  file(doc: string, id: string, name: string) {
    const { data } = this.of(doc, id);
    if (!Object.hasOwn(data, name)) throw fail(404, `File not found: ${name}`);
    return data[name];
  }

  /** Uploads the files to their house: the page where the person goes on. */
  async send(doc: string, id: string): Promise<string> {
    const order = this.of(doc, id);
    const { name, upload, origin: real } = HOUSES[order.house];
    if (!upload) throw fail(400, `SharedCopper can't upload to ${name}. Download the files and upload them on ${name}'s site.`);
    const origin = this.origins[order.house] ?? real;
    const signal = AbortSignal.timeout(SEND_MS);
    const call: Call = (url, init) => this.call(url, { ...init, signal, redirect: "error", headers: { "user-agent": "SharedCopper", accept: "application/json" } });
    try {
      return at(await upload(new Blob([zipSync(order.data) as Uint8Array<ArrayBuffer>], { type: "application/zip" }), order, origin, call), origin, name);
    } catch (e) {
      if ((e as { status?: number }).status) throw e;
      console.error(`order of ${doc} at ${name}: ${(e as Error).message}`);
      throw fail(502, `${signal.aborted ? `The upload to ${name} took too long` : `${name} didn't take the files (${(e as Error).message})`}. Try again, or download the files and upload them on ${name}'s site.`);
    }
  }
}

function summary({ doc: _, title: __, data: ___, until: ____, ...s }: Order): OrderSummary {
  return s;
}

/** KiCad's "1,234.5000 mm" as a number. */
const length = (text: string | null) => Number.parseFloat((text ?? "").replaceAll(",", "")) || 0;

const filesOf = (r: PcbExportResult): Files => Object.fromEntries(r.files.map((f) => [f.name, new Uint8Array(Buffer.from(f.data, "base64"))]));

/** The exports, as an error names them. */
const LABELS: Record<string, string> = { gerbers: "Gerbers", drill: "drill files", pos: "placement file", bom: "BOM", ipcd356: "netlist", stats: "board statistics", odb: "ODB++ file" };

const ofVariant = (variant: string): PcbExportOptions => (variant ? { variant } : {});

/** The exports that each house's files are made from. */
async function commonExports(doc: OrderedBoard, variant: string) {
  const facts = boardFacts(doc.save().data);
  const fields = fieldNames(facts);
  const columns = [...PART_COLUMNS, ...fields].join(",");
  const layers = [...facts.copper, "F.Paste", "B.Paste", "F.SilkS", "B.SilkS", "F.Mask", "B.Mask", "Edge.Cuts"].join(",");
  const of = ofVariant(variant);
  const [gerbers, drill, pos, bom, netlist, stats] = await made(doc, [
    ["gerbers", { layers, "subtract-soldermask": true, "check-zones": true, ...of }],
    ["drill", { format: "excellon", "drill-origin": "absolute", "excellon-units": "mm", "excellon-zeros-format": "decimal" }],
    ["pos", { format: "csv", units: "mm", side: "both", ...of }],
    ["bom", { fields: columns, labels: columns, "group-by": "", "ref-range-delimiter": "", ...of }],
    ["ipcd356", {}],
    ["stats", { format: "json", units: "mm" }],
  ]);
  const text = (r: PcbExportResult) => Buffer.from(r.files[0].data, "base64").toString("utf8");
  const { board } = JSON.parse(text(stats)) as { board: { has_outline: boolean; width: string | null; height: string | null } };
  if (!board.has_outline) throw fail(422, "The board has no closed outline. Draw one on the Edge.Cuts layer so the board house knows its shape.");
  return {
    seq: gerbers.seq,
    width: length(board.width),
    height: length(board.height),
    facts,
    parts: orderParts(facts, fields, text(bom), text(pos)),
    plots: { ...filesOf(gerbers), ...filesOf(drill) },
    netlist: Object.values(filesOf(netlist))[0],
  };
}

/** The exports @a wanted of @a doc; throws what KiCad had to say about the first that failed. */
async function made(doc: OrderedBoard, wanted: [string, PcbExportOptions][], seq?: number) {
  const results = await doc.pcbExports(wanted.map(([command, options]) => ({ command, options })), { seq });
  for (const [i, r] of results.entries()) {
    if (r.ok && r.files.length) continue;
    const said = r.report.filter((l) => l.severity === "error").map((l) => l.text.trim());
    throw fail(422, said.join(" ") || r.error || `SharedCopper couldn't make the ${LABELS[wanted[i][0]]}.`);
  }
  return results;
}
