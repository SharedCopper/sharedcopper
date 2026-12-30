# Keys for the side bars' controls

Status (2026-12-30): **in progress**, steps a and b are done. On the list in [roadmap-push.md](roadmap-push.md), whose thread builds it. It replaces "customizable shortcuts" in item 9d4 there.

## Goal

Every switch, toggle, and choice in the side bars can be changed with one key press, the key is shown right on the control, the change is easy to see, and people can change the keys.

Cameron, 2026-12-30: "In altium basically all the switches and toggles in the side bars have single key quick toggle/cycle. we need something like that in the plan."

## Decisions (Cameron, 2026-12-30; don't re-ask)

- **A key toggles or cycles.** A switch or chip flips. A choice of a few goes to its next option and wraps around.
- **The key is on the control, always, and faint:** "show the key(combo) in a faint grey or something so that it disappears visually if you don't care, but you can still see it and find it and it's a distinct visual pattern that can be scanned for by eye".
- **A key press shows what it changed:** "there should be some animation or quick highlight of the changed thing so it's visually obvious what you're doing, especially as you're learning".
- **Keys can be changed:** "of course should be configurable/changeable".

## What is there now

Read on the roadmap branch, 2026-12-30.

- **Few side bar controls have a key.** On the board: `K` (tracks as outlines), `W` / `Shift+W` (track width), `+` / `-` (layer), `X` and `6` (track or differential pair), `Shift+V` (layer pair). The 3D view's part switches have `T`, `S`, `V`, `P`, `D`. Nothing for inactive layers, ratsnest, net colors, zones, opacity, the selection filter, left drag, snapping, rotation angle, routing mode, auto width, or refilling zones after edits.
- **Keys are shown in several ways, each written by hand:** `.hint-key` (Inspector's boxed `E`), `.key-note` ("(X)"), "Custom… (Q)" in the button's text, `data-key` tooltips, native `title=` texts, and `<kbd>` in menus.
- **Keys are read in long `if` chains**, one per editor (`app/src/collab/ui.ts`, the schematic's, `library/editor.ts`, `sheet/main.ts`, `gerber/main.ts`, `main.ts`) and in each tool's `key()`. There is nothing to rebind.
- **The `?` overlay and the guide** both come from `docs/guide/shortcuts.md` ([app-docs.md](app-docs.md)).
- **A highlight exists:** `.chip.flash` (`chip-flash` in `style.css`), used when the selection filter turned a click down.
- Settings that follow the account, such as Tool pointers, are saved with the canvas themes (`app/src/theme.ts`).

## Design (recommended)

### One list of commands

Each command has an id, a name, the editor and the state it works in (Select tool, while routing, …), its default keys, and what it runs. The key handlers, tooltips, menus, `aria-keyshortcuts`, the keys on the controls, and the `?` overlay all read it, so they can't disagree, and a changed key shows everywhere at once.

- The same key may mean different things in different states, as now (`F` flips, or finishes a route). Two commands clash only if they can be active together.
- The guide's page stays, with the default keys. A unit test compares it with the list. The overlay shows the person's own keys, so it reads the list instead of the page.
- Keys that a tool reads while it is at work (`/`, `Backspace`, `End`, held `Shift`) move into the list too, a tool at a time.

### The key on the control

- One look for all: small, monospace, muted grey, no box, no parentheses, always at the right end of the control's label or heading. The fixed place and typeface make it something the eye can scan for.
- A choice shows its key once, by its heading, not on each option. A chip shows its own.
- It gets stronger when the pointer is over the control or the control has the focus. It still has to pass the contrast check at rest: faint, not unreadable.
- It replaces `.hint-key`, `.key-note`, and keys written into button texts.
- Screen readers get it from `aria-keyshortcuts` only. It is hidden on touch, as `.hint-key` is now.
- A control without a key shows nothing.

### The highlight

- The control that changed lights up in the accent color and fades, about 0.6 s, as `chip-flash` does. In a choice it is the new option. Pressing again restarts it.
- If the control can't be seen (panel closed or collapsed, scrolled away, or the phone layout), a small label over the canvas says what changed, for example "Inactive layers: Dim". The panel doesn't open or scroll by itself.
- With reduced motion, the highlight holds and then goes, without a fade.
- Only for changes made with a key. After a click, the pointer is already there.

### Default keys

- KiCad's own default wherever it has one, since people know them. In the pinned source: `H` inactive layers (3 states), `K` sketch tracks, `N` / `Shift+N` grid, `Ctrl+U` units, `Shift+S` snapping to all layers, `{` / `}` layer opacity.
- For the rest, a free single key, then `Shift` with a letter. Free with the board's Select tool now: `C`, `G`, `H`, `I`, `J`, `N`, `Q`, `S`, `V`, `Y`, and `0` to `5`. KiCad has plans for some of them: `G` is Drag Free Angle, `V` is Toggle Layer, and `Q` is already Custom track size while routing.
- The most used get the single keys: ratsnest, net colors, zones filled or outlined, routing mode, left drag, and rotation angle.
- The same control has the same key in every editor that has it.
- Every control is in the list, also those without a default (each selection filter chip, for example), so anyone can give it a key.
- Nothing that browsers keep for themselves (`Ctrl+T`, `Ctrl+N`, `Ctrl+W`, `Ctrl+Shift+T`). Letters go by what is typed, and `Alt` combinations by the key's place, as now (macOS's Option changes the letter).

### Changing keys

- In the `?` overlay, which already lists every key: click a key, press the new one. So no new page. The overlay gets a search field, since the list is long.
- A clash is named right there, with the choice to move the key over. Keys that the browser keeps are refused, with the reason.
- Reset one, or all. A command can have no key.
- Saved with the account, and in the browser when signed out. Only changes from the defaults are saved, so new defaults still arrive.

## How it is built

- `app/src/keys/commands.ts` is the list: `id: [keys, what it does, when it applies]`, by editor and heading, the same rows as the guide's page. `keys.ts` has the keys as this person has them, and `chord.ts` turns a key press into text ("Ctrl+Shift+L").
- The key handlers stay where they are and ask `keys.is(event, "board.route")` instead of looking at the event. So the order of the checks, which decides what a key means in a state, is unchanged, and the list only says which commands could meet (`when`), for the clash check.
- A tool's command has the tool's name (`board.via`, `fp.via`), so tool tables, menus, and tooltips find their keys without a table of their own.
- A control says which command it does (`data-cmd`); its tooltip and `aria-keyshortcuts` follow when the key changes (`controls.ts`).

## Steps

- [x] a. The command list, and the board editor's keys read from it, with no change in what any key does (the existing browser tests are the proof)
- [x] b. The same for the schematic, symbol, footprint, and drawing sheet editors, the Gerber viewer, and the 3D view
- [ ] c. The key on the control, in every side bar; the old ways of showing keys go
- [ ] d. The highlight, and the label when the control can't be seen
- [ ] e. Commands and default keys for every side bar control
- [ ] f. Changing keys in the `?` overlay, saved with the account
- [ ] The guide and `shortcuts.md`; a Gemini 4 Neon review, with screenshots of the side bars in light and dark
- [ ] Tests: a unit test for clashes among the defaults and for the guide's page; a browser test that presses each side bar key and checks the control, the highlight, and a changed key after a reload
- [ ] The gate, merge

c and d can land before e: the keys that exist already get the new look.

## Things not to do

- No second list of keys written by hand.
- No keys while a text field has the focus or a dialog is open, as now.
- No key sequences (one key, then another) for now.
