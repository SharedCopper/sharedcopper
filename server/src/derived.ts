// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Changes that only follow from others: an edit on a board refills the zones it touches and makes its teardrops again,
// all in one group. The history names an edit by what the person did, and a comparison shows that, so both have to
// tell these apart. Read from the items' states (KiCad's API protobufs, api/proto/board/board_types.proto).

/** Fields of the message Zone: its type, and what a fill sets. */
const TYPE = 2;
const FILLED = 9;
const FILLED_POLYGONS = 10;
const ZT_TEARDROP = 4;

/** The top fields of a protobuf message: number, value (a varint's, else 0), its bytes, and those with its tag. */
function* fields(b: Buffer): Generator<{ no: number; value: number; body: Buffer; whole: Buffer }> {
  let i = 0;
  const varint = () => {
    let v = 0;
    for (let k = 1; ; k *= 128) {
      if (i >= b.length) throw new Error("a protobuf message ends early");
      const byte = b[i++];
      v += (byte & 0x7f) * k;
      if (!(byte & 0x80)) return v;
    }
  };
  while (i < b.length) {
    const start = i;
    const tag = varint();
    const wire = tag % 8;
    let value = 0;
    let from = i;
    if (wire === 0) value = varint();
    else if (wire === 1) i += 8;
    else if (wire === 5) i += 4;
    else if (wire === 2) {
      const n = varint();
      from = i;
      i += n;
    } else throw new Error(`a protobuf message has wire type ${wire}`);
    yield { no: Math.floor(tag / 8), value, body: b.subarray(from, i), whole: b.subarray(start, i) };
  }
}

/** Of a zone's state: is it a teardrop, and all of it but its fill. Null: the state of something else, or none. */
function zoneOf(state: string | undefined): { teardrop: boolean; rest: Buffer } | null {
  const bytes = Buffer.from(state ?? "", "base64");
  if (bytes[0] !== 0x0a) return null;
  let body: Buffer | null = null;
  // (An Any: its type's URL, then the message)
  for (const f of fields(bytes)) {
    if (f.no === 1 && !f.body.toString("latin1").endsWith(".Zone")) return null;
    if (f.no === 2) body = f.body;
  }
  if (!body) return null;
  const all = [...fields(body)];
  return {
    teardrop: all.some((f) => f.no === TYPE && f.value === ZT_TEARDROP),
    rest: Buffer.concat(all.filter((f) => f.no !== FILLED && f.no !== FILLED_POLYGONS).map((f) => f.whole)),
  };
}

/**
 * Does an item's change from @a before to @a after (its states; undefined: it isn't there) only follow from other
 * changes: a zone's new fill, or a teardrop, which KiCad makes again?
 */
export function followsFrom(before: string | undefined, after: string | undefined): "fill" | "teardrop" | undefined {
  const a = zoneOf(before);
  const b = zoneOf(after);
  if (a?.teardrop || b?.teardrop) return "teardrop";
  return a && b && a.rest.equals(b.rest) ? "fill" : undefined;
}
