// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * How many edits the board of page @a p has had since version @a seq (up to @a upto). Zones that the server filled are
 * a version of their own, which belongs to the edit before it: they don't count.
 */
export async function editsSince(p, seq, upto) {
  return (p.page ?? p).evaluate(async ([since, upto]) => {
    const s = window.sharedcopper.collab.session;
    const at = upto ?? s.serverSeq;
    if (at === since) return 0;
    const res = await fetch(`/api/boards/${encodeURIComponent(s.doc)}/history?before=${at + 1}&limit=200`);
    if (!res.ok) throw new Error(`the board's history: ${res.status}`);
    return (await res.json()).versions.filter((v) => v.seq > since && !v.follows).length;
  }, [seq, upto]);
}
