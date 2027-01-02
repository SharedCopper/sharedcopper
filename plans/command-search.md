# Find any tool or command by name (`Ctrl+K`)

Status (2027-01-02): **in progress.**

## Goal

`Ctrl+K` (`Cmd+K` on macOS) opens a box that finds any tool, panel, dialog, or setting by name and opens it. Cameron, 2027-01-02: "absolutely. new thread please", for "some quick way to get there... ideally better than 'menu -> select -> whatever'".

## Decisions

- **Two sources, one interface.** The box lists `Entry` objects (`app/src/command-search/entries.ts`) and doesn't know where they come from. The first source is the command list (`keys/commands.ts`). The second is the list of places (the document menu's items, with `/go/<place>` links), which another thread builds. It is added here when it's on `master`. No second list of menu items is made here, and `openDocMenu()` stays as it is.
- **Choosing a command sends its key** (`keys.send()`), so the editors' key handlers stay the one place that says what a command does.
- **Nothing acts on what can't be seen.** A key acts on the item under the pointer when nothing is selected. From the box the pointer is on the box, so those commands ask for a selection, and a drawing tool starts without placing its first point. What only makes sense at the pointer (set the local origin, highlight the net under it) is listed with its key and says to use it over the canvas.
- **What can't run now is listed, faint, with the reason:** view only, nothing selected, nothing to undo, an earlier version shown.
- **Left out:** keys that can't be changed (held keys, arrows, `Esc`), keys that only count while something is under way (the next arc mode), and the box's own command.
- **Only this page's editors.** A project's page has the board, the schematic, and the 3D view, and choosing one of another's commands switches there first. The library, drawing sheet, and Gerber pages have their own.
- A typo is forgiven only for a word that nothing matches as it's typed, so a right word never brings near misses.
- The recently used commands are kept in this browser.

## Steps

- [ ] The matching, the words (KiCad's names and other tools'), and unit tests
- [ ] The command source: what each command needs, and why it can't run now
- [ ] The box, its button in every editor, and `app.commandSearch` in the command list
- [ ] Hooks in the five pages
- [ ] Whoever can only view can also use Find, the last highlight, and the next violation by key (the menus had them already)
- [ ] The guide: a section, and the row in `shortcuts.md`
- [ ] Browser test `command-search`: every command that is listed as ready is taken by a handler, in every editor
- [ ] A Gemini 4 Neon review of the texts and the UX
- [ ] On `master` with a green image build
- [ ] The places as the second source

## Findings

- No command had `Ctrl+K`.
- A sent key that no handler asks for does nothing, without a word. `keys.send()` now returns whether one took it, so the box can say so, and the browser test can check the whole list.

## Things not to do

- No second list of places or menu items.
