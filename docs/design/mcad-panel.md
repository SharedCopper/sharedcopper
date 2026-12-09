# MCAD panel (board editor)

The board editor's panel for ECAD-MCAD sync ([plans/mcad-sync.md](../../plans/mcad-sync.md)): which MCAD tools
are linked to the board, what each one proposes, and accepting or rejecting it. The server side is
`server/src/mcad/` (API: [deploy.md](../deploy.md#mcad-sync-solidworks-and-other-idx-tools)).

Status: design reviewed by Gemini 4 Neon (2026-12-08; every suggestion taken); built 2026-12-08
(`app/src/collab/mcad-panel.ts`; test `scripts/mcad/panel-test.sh`, 24 steps pass on sentinel); Neon reviewed
the build, fixes applied.
Where it differs: an IDX 3.0 file tool has no link code (the page carries its files); a superseded change takes the
rest of its transaction with it; the DRC card after Apply shows in this section (History's card).

## Who and when

- **Who:** an electrical engineer with the board open, often with others editing live. The mechanical engineer
  works in SolidWorks with our add-in; the add-in pulls the board's changes and sends its own.
- **When:** mostly when something arrives. Sometimes to link a new MCAD tool or to see whether the MCAD side is
  up to date.
- **Goal:** decide per change, with confidence, without leaving the board or stopping work. Accepting is one
  undoable change for everyone.

## Where

- A dock section in the right dock, under History (`.dock-section`, collapsible, part of the view state). Shown
  when the board has a linked MCAD tool; otherwise reached from the board menu ("Link MCAD tool…").
- **Waiting proposals come first** in the section, above the peer list; idle peers collapse to two lines.
- **A toolbar badge** like `#drc-badge` appears while a proposal waits (the dock is narrow and History sits above
  it, so a collapsed MCAD section alone would be missed). The section heading carries the same count:
  `MCAD` · `1` (`aria-label="MCAD, 1 proposal waiting"`).

## Layout

```text
┌ MCAD ─────────────────────── ● 1 ┐
│ Proposal · 2:44 PM PST          │   waiting proposals first (merged per peer)
│ SolidWorks — Sam                │
│ "Shifted U3 to clear boss"      │   the ME's comment, when the message has one
│ [✓] ■ Move & rotate U3          │   checkbox | swatch | label (a button: zooms)
│       +2.40, −1.10 mm · +90°    │   mono delta line
│ [✓] ■ Transaction · 2 changes   │   one checkbox for changes sent together
│     │ + Copper area · F.Cu · GND│   (.history-sublist style, 2px left border)
│     │ ~ Board outline           │
│ [ ] ■ Update keepout "Mount"    │   disabled: doesn't apply now
│       Skipped: board changed    │
│ ▸ 1 refused automatically       │   collapsed
│                                 │
│ [Preview]                       │
│ [Apply 3]        [Reject all]   │   "Apply 2 · reject 1" when an applicable row is unchecked
├─────────────────────────────────┤
│ SolidWorks — Sam            […] │   peer rows
│ 5 board changes pending ▸       │
│ 2:41 PM PST                     │   tap: 2:41 PM PST (22:41Z)
├─────────────────────────────────┤
│ [+ Link MCAD tool…]             │
└─────────────────────────────────┘
```

### Change rows

- Checkbox (Space toggles) is its own control; the label and delta are a button: hover or focus rings the item on
  the live canvas, Enter or click zooms there (no preview needed).
- Swatches use the diff colours (`.diff-added`, `.diff-changed`, `.diff-removed`); the second line is the numeric
  change in `.mono`: `+2.40, −1.10 mm · +90°`, `Flipped to bottom`, `Outline: 3 edges changed`, `Net: GND`.
- Checked by default when the change applies. A change that doesn't apply now is unchecked, disabled, and says
  why ("Skipped: changed on the board since"); skipped is not rejected in the copy.
- Changes the peer sent as one transaction sit under one checkbox (they are accepted or rejected together).
- Refused changes (what MCAD can't change: holes, pads, tracks, the stackup, new or deleted components) are
  collapsed under "N refused automatically", each with its reason; they are answered "no".

### Proposals per peer

- Waiting proposals from one peer are **merged** into one card ("Merged 2 proposals · 2:41–2:44 PM PST"); for an
  object in more than one, the newest wins and the older change is answered "superseded". The raw messages stay
  in the peer's "Sync log and IDX files…".

### Preview

- Behind the **Preview** button, never automatic (History's preview makes the board read-only and would interrupt
  routing). It shows the board with the checked changes applied, drawn with History's diff colours, with
  History's bar: `Previewing MCAD proposal (SolidWorks — Sam) · Only you see this.` `[Zoom to changes]`
  `[Apply 3 for everyone]` `[Back to live]`.

### Accept and reject

- **Apply** puts the checked changes in as one change by you (History: "MCAD changes (SolidWorks — Sam)"); the
  rest are answered rejected, which the button says (`Apply 2 · reject 1`).
- After it lands, the page runs DRC and shows History's "what the operation left" card (moving parts can break
  tracks).
- **Reject all** confirms inline: `Reject all 4 changes from SolidWorks — Sam?` `[Reject all]` `[Keep]`.
- If a teammate answers first, the card becomes a dismissible notice instead of vanishing mid-click.

### Peers

- Row: name, status, last seen (History's `history-time-btn`: local, tap for UTC), and a `…` menu: `Rename…`,
  `Sync log and IDX files…`, `Unlink…` (inline confirm: `Unlink SolidWorks — Sam? Existing board items stay.`
  `[Unlink]` `[Cancel]`).
- Status: `In sync · 2:41 PM PST`, `5 board changes pending · 2:41 PM PST` (expands to `Not in SolidWorks yet:
  U3 moved, board outline updated, and 3 more. SolidWorks pulls on its next sync.`), or `Waiting for baseline
  download` (a new IDX peer).
- IDX file peers show their file actions on the card: `[Download baseline (.idx)]` `[Download changes (.idx)]`
  `[Upload proposal or answer (.idx)]`.

### Linking a tool

- `[+ Link MCAD tool…]` expands an inline form: `Name`, `Format` as a segmented control (`SolidWorks add-in` |
  `IDX 3.0 file`), then for the add-in: `Paste this link and code into the SolidWorks add-in.` `[Copy link]`
  `[Copy code]` `[Done]`.
- Empty state: `No MCAD tools linked yet. Link SolidWorks or an IDX 3.0 tool to sync outlines, footprints, and
  keepouts.` `[Link MCAD tool…]`.

## Copy

- Toasts: `Applied 3 MCAD changes for everyone. Press Ctrl+Z to undo.` (`⌘Z` on Mac, History's `UNDO_KEY`);
  `Rejected 4 MCAD changes from SolidWorks — Sam.`; `Alice accepted 3 MCAD changes from SolidWorks — Sam.`;
  `Nothing was applied — the live board changed. Review the updated proposal.`

## Versus Altium 365 MCAD CoDesigner

- Same: cross-probing (hover rings, click zooms), numeric deltas per item, per-item accept/reject, the ME's
  comment on the card.
- Different, said in the copy: no Push button (the board side is pulled: "SolidWorks pulls on its next sync");
  no silent "defer" (the button says what gets rejected); live multiplayer with one undo ("for everyone",
  "Ctrl+Z").

## Rules

- No native `<select>`, no `title=` tooltips, no `alert`/`confirm`. Times local 12-hour with zone, UTC one tap
  away. Works at phone width (16px gutter in the sheet). Keyboard: the change list is a list; Space toggles a
  checkbox, Enter zooms.

## Server work this needs

- The proposal's summary per change gains the delta (`dx`, `dy`, `drot`, `flipped`, outline edge counts, net) and
  the items' KIIDs and bounding box (rings, zoom).
- A preview plan for a proposal (the checked changes): ops, diff, counts, and the result board, as History's
  plans (`HistoryPlan`), so the preview reuses History's drawing.
- Merging per peer and "superseded" answers; the ME's comment (IDX header/proposal description).
- Live updates: a proposal arriving or answered is broadcast to the board's pages (the session's existing
  notices), so every page's panel and badge update.
- Link codes for the add-in (a per-peer token; accounts are not in yet: plans/accounts-hosting-parts.md).
