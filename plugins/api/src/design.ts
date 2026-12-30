// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The open design, for a plugin that may read it ("design:read") or change it ("design:write"). The messages are those of
// KiCad's own API, so what is known about that is true here too; request() sends any of them that plugins may use.
//
//   import { board, Track } from "@sharedcopper/plugin/design";
//
//   const b = await board();
//   const thin = (await b.items(Track)).filter((t) => (t.width?.valueNm ?? 0n) < 200_000n);
//   await b.edit("Widen thin tracks", () => b.update(thin.map((t) => ({ ...t, width: distance(200_000) }))));
//
// Lengths are whole nanometers, as bigints. An item is a plain object: change a copy of it, and send that.
//
// What a plugin changes is an edit by the person who runs it, with the plugin's name beside theirs. Where the project has
// such edits reviewed, the plugin sees its changes, and everyone else sees a proposal.

import { clone, create, createRegistry, fromBinary, toBinary, type DescMessage, type MessageInitShape, type MessageShape } from "@bufbuild/protobuf";
import type { GenMessage } from "@bufbuild/protobuf/codegenv2";
import { anyPack, anyUnpack, EmptySchema, type Any } from "@bufbuild/protobuf/wkt";
import * as boardCommands from "./messages/board/board_commands_pb";
import * as pcb from "./messages/board/board_types_pb";
import * as editor from "./messages/common/commands/editor_commands_pb";
import { ApiRequestSchema, ApiResponseSchema, ApiStatusCode } from "./messages/common/envelope_pb";
import { DocumentSpecifierSchema, DocumentType, SheetPathSchema, type DocumentSpecifier } from "./messages/common/types/base_types_pb";
import { KiCadObjectType as Type } from "./messages/common/types/enums_pb";
import * as schCommands from "./messages/schematic/schematic_commands_pb";
import * as sch from "./messages/schematic/schematic_types_pb";
import type { Circuit, CircuitOptions, ModelEdit, PartModel, PartOf } from "./circuit";
import type { PickOptions, Picked } from "./picks";
import type { At, Document, Finding, LayerContent, LayerShow } from "./layers";
import { ask, on, Refused } from "./port";

export { Refused };
export type * from "./layers";
export type * from "./circuit";
export type * from "./picks";

/** The kinds of items there are, by what KiCad calls them. */
const KINDS = [
  [pcb.FootprintInstanceSchema, Type.KOT_PCB_FOOTPRINT],
  [pcb.PadSchema, Type.KOT_PCB_PAD],
  [pcb.TrackSchema, Type.KOT_PCB_TRACE],
  [pcb.ArcSchema, Type.KOT_PCB_ARC],
  [pcb.ViaSchema, Type.KOT_PCB_VIA],
  [pcb.ZoneSchema, Type.KOT_PCB_ZONE],
  [pcb.BoardGraphicShapeSchema, Type.KOT_PCB_SHAPE],
  [pcb.BoardTextSchema, Type.KOT_PCB_TEXT],
  [pcb.BoardTextBoxSchema, Type.KOT_PCB_TEXTBOX],
  [pcb.TableSchema, Type.KOT_PCB_TABLE],
  [pcb.DimensionSchema, Type.KOT_PCB_DIMENSION],
  [pcb.BarcodeSchema, Type.KOT_PCB_BARCODE],
  [pcb.ReferenceImageSchema, Type.KOT_PCB_REFERENCE_IMAGE],
  [pcb.ReferencePointSchema, Type.KOT_PCB_POINT],
  [pcb.GroupSchema, Type.KOT_PCB_GROUP],
  [sch.SchematicSymbolInstanceSchema, Type.KOT_SCH_SYMBOL],
  [sch.SheetSymbolSchema, Type.KOT_SCH_SHEET],
  [sch.SchematicLineSchema, Type.KOT_SCH_LINE],
  [sch.JunctionSchema, Type.KOT_SCH_JUNCTION],
  [sch.NoConnectMarkerSchema, Type.KOT_SCH_NO_CONNECT],
  [sch.BusEntrySchema, Type.KOT_SCH_BUS_WIRE_ENTRY],
  [sch.LocalLabelSchema, Type.KOT_SCH_LABEL],
  [sch.GlobalLabelSchema, Type.KOT_SCH_GLOBAL_LABEL],
  [sch.HierarchicalLabelSchema, Type.KOT_SCH_HIER_LABEL],
  [sch.DirectiveLabelSchema, Type.KOT_SCH_DIRECTIVE_LABEL],
  [sch.SchematicTextSchema, Type.KOT_SCH_TEXT],
  [sch.SchematicTextBoxSchema, Type.KOT_SCH_TEXTBOX],
  [sch.SchematicTableSchema, Type.KOT_SCH_TABLE],
  [sch.SchematicGraphicShapeSchema, Type.KOT_SCH_SHAPE],
  [sch.SchematicRuleAreaSchema, Type.KOT_SCH_RULE_AREA],
  [sch.SchematicImageSchema, Type.KOT_SCH_BITMAP],
  [sch.GroupSchema, Type.KOT_SCH_GROUP],
] as const satisfies readonly (readonly [DescMessage, Type])[];

/** A kind of item, as items() takes it. */
export type Kind = (typeof KINDS)[number][0];
/** An item, whatever its kind: `$typeName` tells which it is, and is() asks. */
export type Item = MessageShape<Kind>;

export {
  ArcSchema as Arc,
  BarcodeSchema as Barcode,
  BoardGraphicShapeSchema as Shape,
  BoardTextBoxSchema as TextBox,
  BoardTextSchema as Text,
  DimensionSchema as Dimension,
  FootprintInstanceSchema as Footprint,
  GroupSchema as Group,
  PadSchema as Pad,
  ReferenceImageSchema as ReferenceImage,
  ReferencePointSchema as ReferencePoint,
  TableSchema as Table,
  TrackSchema as Track,
  ViaSchema as Via,
  ZoneSchema as Zone,
  BoardLayer,
} from "./messages/board/board_types_pb";
export type { Net } from "./messages/board/board_types_pb";
export {
  BusEntrySchema as BusEntry,
  DirectiveLabelSchema as DirectiveLabel,
  GlobalLabelSchema as GlobalLabel,
  GroupSchema as SchematicGroup,
  HierarchicalLabelSchema as HierarchicalLabel,
  JunctionSchema as Junction,
  LocalLabelSchema as Label,
  NoConnectMarkerSchema as NoConnect,
  SchematicGraphicShapeSchema as SchematicShape,
  SchematicImageSchema as SchematicImage,
  SchematicLineSchema as Line,
  SchematicRuleAreaSchema as RuleArea,
  SchematicSymbolInstanceSchema as Symbol,
  SchematicTableSchema as SchematicTable,
  SchematicTextBoxSchema as SchematicTextBox,
  SchematicTextSchema as SchematicText,
  SheetSymbolSchema as Sheet,
} from "./messages/schematic/schematic_types_pb";

const registry = createRegistry(...KINDS.map(([schema]) => schema));
const typeOf = new Map<string, Type>(KINDS.map(([schema, type]) => [schema.typeName, type]));
const schemaOf = new Map<string, DescMessage>(KINDS.map(([schema]) => [schema.typeName, schema]));

/** Is @a item one of @a kind? */
export const is = <M extends Item>(item: Item, kind: GenMessage<M>): item is M => item.$typeName === kind.typeName;

/** @a nm nanometers, as a message has a length. */
export const distance = (nm: number | bigint) => ({ valueNm: BigInt(typeof nm === "number" ? Math.round(nm) : nm) });
/** A point, nanometers. */
export const point = (xNm: number | bigint, yNm: number | bigint) => ({ xNm: distance(xNm).valueNm, yNm: distance(yNm).valueNm });
/** A message's point, as a layer or a finding has it. */
export const at = (p: { xNm: bigint; yNm: bigint } | undefined): At => [Number(p?.xNm ?? 0), Number(p?.yNm ?? 0)];

/**
 * Send any of KiCad's messages that plugins may use, and get its answer. Throws Refused: "busy" while the person moves
 * something (try again), "bad-request" for what KiCad doesn't take or isn't for plugins, and "failed".
 */
export async function request<A extends DescMessage, R extends DescMessage>(message: A, value: MessageInitShape<A>, answer: R): Promise<MessageShape<R>> {
  const bytes = toBinary(ApiRequestSchema, create(ApiRequestSchema, { message: anyPack(message, create(message, value)) }));
  const { data } = await ask("design.request", undefined, bytes);
  const { status, message: got } = fromBinary(ApiResponseSchema, data!);
  if (status?.status !== ApiStatusCode.AS_OK) {
    const code = status?.status === ApiStatusCode.AS_BUSY ? "busy" : status?.status === ApiStatusCode.AS_BAD_REQUEST || status?.status === ApiStatusCode.AS_UNHANDLED ? "bad-request" : "failed";
    throw new Refused(code, status?.errorMessage || `${message.name} failed`);
  }
  const read = got && anyUnpack(got, answer);
  if (!read) throw new Refused("failed", `${message.name} has no ${answer.name}`);
  return read;
}

/** A new item of @a kind, for create(). */
export const make = <K extends Kind>(kind: K, fields: Omit<MessageInitShape<K>, "$typeName" | "$unknown">): MessageShape<K> => create(kind, fields as MessageInitShape<K>);

function pack(item: { $typeName: string }): Any {
  const schema = schemaOf.get(item.$typeName);
  if (!schema) throw new TypeError(`${item.$typeName} isn't an item`);
  return anyPack(schema, create(schema, fields(item) as Record<string, unknown>));
}

/** @a value without the names of its messages: create() takes what has one as it is, also when something in it was changed. */
function fields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(fields);
  if (typeof value !== "object" || value === null || value instanceof Uint8Array) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, v]) => (key === "$typeName" ? [] : [[key, fields(v)]])));
}

/** (What a plugin doesn't know yet is left out) */
const unpackAll = (items: Any[]) => items.flatMap((any) => (anyUnpack(any, registry) as Item | undefined) ?? []);
const ids = (items: Iterable<string | { id?: { value: string } }>) => [...items].map((i) => ({ value: typeof i === "string" ? i : (i.id?.value ?? "") }));

/** What some of the items of a request were refused for; the others were done. */
export class Partly extends Refused {
  /** By the item's place in the request. */
  readonly errors: Map<number, string>;
  constructor(what: string, errors: Map<number, string>) {
    const [first] = errors.values();
    super("bad-request", `${errors.size} ${errors.size === 1 ? "item" : "items"} couldn't be ${what}: ${first}`);
    this.errors = errors;
  }
}

function done(what: string, results: { status?: { code: editor.ItemStatusCode; errorMessage: string }; item?: Any }[]) {
  const errors = new Map(results.flatMap(({ status }, i) => (status?.code === editor.ItemStatusCode.ISC_OK ? [] : [[i, status?.errorMessage || editor.ItemStatusCode[status?.code ?? 0]] as const])));
  if (errors.size) throw new Partly(what, errors);
  return unpackAll(results.flatMap(({ item }) => item ?? []));
}

/** A message with something of it replaced: what is new in it can be a plain object. */
type Loose<T> = T extends object
  ? T extends Uint8Array
    ? T
    : T extends (infer E)[]
      ? Loose<E>[]
      : { [P in keyof T as P extends "$unknown" ? never : P]?: Loose<T[P]> }
  : T;
type Named<Name extends Item["$typeName"]> = { [N in Name]: Extract<Item, { $typeName: N }> }[Name];
/** An item as update() takes it. */
export type Changed<Name extends Item["$typeName"]> = Loose<Named<Name>> & { $typeName: Name };

/** Something drawn over the design. */
export interface Layer {
  /** Draw this instead. */
  update(content: LayerContent): Promise<void>;
  close(): Promise<void>;
}

/** By their ids: what to do when the person removes one. */
const layers = new Map<string, (() => void) | undefined>();
on.set("layer.closed", (body) => {
  const { layer } = body as { layer: string };
  const closed = layers.get(layer);
  layers.delete(layer);
  closed?.();
});
const watching = new Set<{ kind: Document; heard: () => void }>();
on.set("design.changed", (body) => {
  for (const w of [...watching]) if (w.kind === (body as { document: Document }).document) w.heard();
});

/** What the person picks places for now. */
let picking: PickOptions | null = null;
on.set("pick.over", (body) => {
  const { n, place } = body as { n: number; place: Picked };
  ask("pick.name", { n, name: picking?.name(place) ?? null }).catch((e) => console.error(e));
});
on.set("pick.picked", (body) => picking?.onPick(body as Picked));
on.set("pick.ended", () => {
  const was = picking;
  picking = null;
  was?.onEnd?.();
});

/** @a symbol with other texts in its fields (null: without that one); a field that it doesn't have is a hidden one. With
 *  @a variant they are that design variant's own. */
function withFields(symbol: sch.SchematicSymbolInstance, fields: Record<string, string | null>, variant: string): sch.SchematicSymbolInstance {
  const other = clone(sch.SchematicSymbolInstanceSchema, symbol);
  for (const [name, text] of Object.entries(fields)) {
    const field = name === "Value" ? other.valueField : other.userFields.find((f) => f.name === name);
    if (field && variant) {
      other.variants ??= create(sch.SchematicSymbolVariantsSchema);
      let own = other.variants.variants.find((v) => v.name === variant);
      if (!own) other.variants.variants.push((own = create(sch.SchematicSymbolVariantSchema, { name: variant, attributes: other.attributes })));
      own.fields[name] = text ?? "";
    } else if (text === null) other.userFields = other.userFields.filter((f) => f !== field);
    else if (field) field.text!.text = text;
    else other.userFields.push(create(sch.SchematicFieldSchema, { name, text: { ...other.valueField!.text!, text }, visible: false, allowAutoPlace: true }));
  }
  return other;
}

/** An open board or schematic. */
export class Design {
  /** What KiCad's messages call it. */
  readonly document: DocumentSpecifier;
  protected readonly header: { document: DocumentSpecifier };
  private readonly kind: Document;

  constructor(document: DocumentSpecifier) {
    this.document = document;
    this.header = { document };
    this.kind = document.type === DocumentType.DOCTYPE_PCB ? "board" : "schematic";
  }

  /**
   * Draw a layer over the design (in place of this plugin's one with the same @a id), on the canvas and, for a board, in
   * the 3D view. It stays until it's closed, or the person removes it (@a onClose). The plugin runs as long as it has one.
   */
  async layer(id: string, name: string, content: LayerContent, onClose?: () => void): Promise<Layer> {
    const show = async (c: LayerContent) => {
      await ask("layer.show", { ...c, layer: id, name, document: this.kind } satisfies LayerShow);
    };
    layers.set(id, onClose);
    await show(content);
    return {
      // (One that the person removed doesn't come back by itself)
      update: async (c) => (layers.has(id) ? show(c) : undefined),
      close: async () => {
        if (layers.delete(id)) await ask("layer.close", { layer: id });
      },
    };
  }

  /**
   * What is wrong with the design now, in place of what this plugin reported before. It's in the rules checker's list with
   * KiCad's own violations, where the person can go to it or exclude it.
   */
  async report(findings: Finding[]) {
    await ask("findings.show", { document: this.kind, findings });
  }

  /** @a heard: the person, or somebody else, has changed the design. What it returns ends that. */
  onChange(heard: () => void) {
    const w = { kind: this.kind, heard };
    watching.add(w);
    ask("design.watch").catch((e) => console.error(e));
    return () => void watching.delete(w);
  }

  /** Its items of the kinds given. */
  async items<K extends [Kind, ...Kind[]]>(...kinds: K): Promise<MessageShape<K[number]>[]> {
    const types = kinds.map((k) => typeOf.get(k.typeName)!);
    return unpackAll((await request(editor.GetItemsSchema, { header: this.header, types }, editor.GetItemsResponseSchema)).items) as MessageShape<K[number]>[];
  }

  /** Those of @a items (ids, or items that were read before) that are there, as they are now. */
  async find(items: Iterable<string | Item>): Promise<Item[]> {
    const wanted = ids(items);
    if (!wanted.length) return [];
    const { items: there } = await request(editor.GetItemsByIdSchema, { header: this.header, items: wanted }, editor.GetItemsResponseSchema).catch((e: Refused) => {
      // (KiCad's answer when it's none of them)
      if (e.message.startsWith("none of the requested IDs")) return { items: [] };
      throw e;
    });
    return unpackAll(there);
  }

  /** What the person has selected. */
  async selection(): Promise<Item[]> {
    return unpackAll((await request(editor.GetSelectionSchema, { header: this.header }, editor.SelectionResponseSchema)).items);
  }

  /** Select these, and nothing else. */
  async select(items: Iterable<string | Item>) {
    await request(editor.ClearSelectionSchema, { header: this.header }, EmptySchema);
    const wanted = ids(items);
    if (wanted.length) await request(editor.AddToSelectionSchema, { header: this.header, items: wanted }, editor.SelectionResponseSchema);
  }

  /** Add items; they come back as they are in the design. */
  async create<T extends Item>(items: T[]): Promise<T[]> {
    if (!items.length) return [];
    return done("added", (await request(editor.CreateItemsSchema, { header: this.header, items: items.map(pack) }, editor.CreateItemsResponseSchema)).createdItems) as T[];
  }

  /** Change items: each is sent whole, as it is to be. */
  async update<Name extends Item["$typeName"]>(items: Changed<Name>[]): Promise<Named<Name>[]> {
    if (!items.length) return [];
    return done("changed", (await request(editor.UpdateItemsSchema, { header: this.header, items: items.map(pack) }, editor.UpdateItemsResponseSchema)).updatedItems) as Named<Name>[];
  }

  /** Delete items. One that isn't there any more is no error. */
  async remove(items: Iterable<string | Item>) {
    const itemIds = ids(items);
    if (!itemIds.length) return;
    const { deletedItems } = await request(editor.DeleteItemsSchema, { header: this.header, itemIds }, editor.DeleteItemsResponseSchema);
    const errors = new Map(deletedItems.flatMap(({ status }, i) => (status === editor.ItemDeletionStatus.IDS_IMMUTABLE ? [[i, "it can't be deleted"] as const] : [])));
    if (errors.size) throw new Partly("deleted", errors);
  }

  /**
   * What @a change does is one edit, which one undo takes back. Nobody sees any of it until it's done, and nothing is left
   * of it when it throws. @a message says what it is for.
   */
  async edit<T>(message: string, change: () => Promise<T>): Promise<T> {
    const { id } = await request(editor.BeginCommitSchema, { header: this.header }, editor.BeginCommitResponseSchema);
    const end = (action: editor.CommitAction) => request(editor.EndCommitSchema, { header: this.header, id, action, message }, editor.EndCommitResponseSchema);
    let result: T;
    try {
      result = await change();
      await end(editor.CommitAction.CMA_COMMIT);
    } catch (e) {
      await end(editor.CommitAction.CMA_DROP).catch(() => undefined);
      throw e;
    }
    return result;
  }
}

export class Board extends Design {
  async nets(): Promise<pcb.Net[]> {
    return (await request(boardCommands.GetNetsSchema, { board: this.document }, boardCommands.NetsResponseSchema)).nets;
  }

  /** The copper of a net: pads, tracks, vias, and zones. */
  async netItems(...nets: string[]): Promise<Item[]> {
    if (!nets.length) return [];
    return unpackAll((await request(boardCommands.GetItemsByNetSchema, { header: this.header, nets: nets.map((name) => ({ name })) }, editor.GetItemsResponseSchema)).items);
  }

  /** Fill all zones, or those given. */
  async fillZones(zones: Iterable<string | Item> = []) {
    await request(boardCommands.RefillZonesSchema, { board: this.document, zones: ids(zones) }, EmptySchema);
  }
}

export class Schematic extends Design {
  /** The sheets at the top, with those in them. */
  async sheets(): Promise<sch.SheetInstance[]> {
    return (await request(schCommands.GetSchematicHierarchySchema, { document: this.document }, schCommands.SchematicHierarchyResponseSchema)).topLevelSheets;
  }

  async nets(): Promise<sch.SchematicNet[]> {
    return (await request(schCommands.GetSchematicNetlistSchema, { document: this.document }, schCommands.SchematicNetlistResponseSchema)).nets;
  }

  /** It as a circuit for a simulator: KiCad's SPICE netlist, and the model files that it includes. */
  async circuit(options: CircuitOptions = {}): Promise<Circuit> {
    return JSON.parse((await ask("design.circuit", options)).body!) as Circuit;
  }

  /** The simulation model of a part, as it would be with @a edit: nothing is changed. */
  async model(part: PartOf, edit: ModelEdit = {}): Promise<PartModel> {
    return JSON.parse((await ask("design.model", { part, edit })).body!) as PartModel;
  }

  /** The project's files that have simulation models, as a part names them. */
  async modelFiles(): Promise<string[]> {
    return JSON.parse((await ask("design.modelFiles")).body!) as string[];
  }

  /** Add a model file to the project. It takes the place of no other one. */
  async addModelFile(name: string, data: Uint8Array) {
    await ask("design.addModelFile", { name }, data);
  }

  /** Change what the project has for its simulations. `workbook`: KiCad's workbook (JSON), which has to be @a was still;
   *  `compatibility`: the dialect that its models are written in. */
  async setSimulation(change: { workbook?: string; was?: string; compatibility?: Circuit["compatibility"] }) {
    await ask("design.setSimulation", change);
  }

  /** Give the part @a model (from model()), as one edit. */
  async setModel(model: PartModel) {
    const { fields, reference, symbols, variant } = model;
    if (!fields) throw new Refused("failed", `${reference} can't have this model yet`);
    if (!Object.keys(fields).length) return;
    await this.edit(`Change the simulation model of ${reference}`, async () => {
      for (const { symbol, sheet } of symbols) {
        // (Each sheet has its own place in the header)
        const on = this.onSheet(sheet);
        const [item] = await on.find([symbol]);
        if (!item || !is(item, sch.SchematicSymbolInstanceSchema)) throw new Refused("failed", `${reference} isn't on the sheets any more`);
        await on.update([withFields(item, fields, variant)]);
      }
    });
  }

  /** The schematic, with what is found or changed on the sheet with that path. */
  private onSheet(path: string): Schematic {
    const sheetPath = create(SheetPathSchema, { path: path.split("/").filter(Boolean).map((value) => ({ value })) });
    return new Schematic(create(DocumentSpecifierSchema, { ...this.document, identifier: { case: "sheetPath", value: sheetPath } }));
  }

  /** Let the person pick places on the sheets, as many as they want, until they end it, or what this returns does. */
  async pick(options: PickOptions): Promise<() => void> {
    picking = options;
    await ask("pick.start", { hint: options.hint });
    return () => {
      if (picking !== options) return;
      picking = null;
      ask("pick.end").catch((e) => console.error(e));
    };
  }
}

async function opened(type: DocumentType) {
  const { documents } = await request(editor.GetOpenDocumentsSchema, { type }, editor.GetOpenDocumentsResponseSchema).catch((e: Refused) => {
    // (No document of that kind is open here)
    if (e.code === "bad-request") return { documents: [] };
    throw e;
  });
  return documents[0];
}

/** The project's board, or null when the page has none. */
export async function board(): Promise<Board | null> {
  const document = await opened(DocumentType.DOCTYPE_PCB);
  return document ? new Board(document) : null;
}

/** The project's schematic, or null when the page has none. Edits go to the sheet on screen. */
export async function schematic(): Promise<Schematic | null> {
  const document = await opened(DocumentType.DOCTYPE_SCHEMATIC);
  return document ? new Schematic(document) : null;
}
