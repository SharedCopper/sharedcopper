# Find any tool or command by name (`Ctrl+K`)

Status (2027-01-02): **done: the commands and the places.**

## Goal

`Ctrl+K` (`Cmd+K` on macOS) opens a box that finds any tool, panel, dialog, or setting by name and opens it. Cameron, 2027-01-02: "absolutely. new thread please", for "some quick way to get there... ideally better than 'menu -> select -> whatever'".

## Decisions

- **Two sources, one interface.** The box lists `Entry` objects (`app/src/command-search/entries.ts`) and doesn't know where they come from. The first source is the command list (`keys/commands.ts`). The second is the list of places (`app/src/places/places.ts`: the document menu's items, with `/go/<place>` links), which another thread built (`app/src/command-search/places.ts` reads it). No second list of menu items is made here, and `openDocMenu()` stays as it is.
- **Choosing a command sends its key** (`keys.send()`), so the editors' key handlers stay the one place that says what a command does.
- **Nothing acts on what can't be seen.** A key acts on the item under the pointer when nothing is selected. From the box the pointer is on the box, so those commands ask for a selection, and a drawing tool starts without placing its first point. What only makes sense at the pointer (set the local origin, highlight the net under it) is listed with its key and says to use it over the canvas.
- **What can't run now is listed, faint, with the reason:** view only, nothing selected, nothing to undo, an earlier version shown.
- **Left out:** keys that can't be changed (held keys, arrows, `Esc`), keys that only count while something is under way (the next arc mode), and the box's own command.
- **Only this page's editors.** A project's page has the board, the schematic, and the 3D view, and choosing one of another's commands switches there first. The library, drawing sheet, and Gerber pages have their own.
- A typo is forgiven only for a word that nothing matches as it's typed, so a right word never brings near misses.
- The recently used commands are kept in this browser.

## Steps

- [x] The matching, the words (KiCad's names and other tools'), and unit tests
- [x] The command source: what each command needs, and why it can't run now
- [x] The box, its button in every editor, and `app.commandSearch` in the command list
- [x] Hooks in the five pages
- [x] Whoever can only view can also use Find, the last highlight, and the next violation by key (the menus had them already)
- [x] The guide: a section, and the row in `shortcuts.md`
- [x] Browser test `command-search`: every command that is listed as ready is taken by a handler, in every editor
- [x] A Gemini 4 Neon review of the texts and the UX (2027-01-02)
- [x] On `master` with a green image build
- [x] The places as the second source, with a Gemini 4 Neon review (2027-01-02)

## Findings

- No command had `Ctrl+K`.
- A sent key that no handler asks for does nothing, without a word. `keys.send()` now returns whether one took it, so the box can say so, and the browser test can check the whole list.
- On a phone, the board page's tools scroll sideways, and a button at their end is out of view (x = 837 of 390 px). On that page the button is beside the presence pill instead, which stays put.
- Some commands want one kind of thing selected (tracks, a zone, an arc). Listed as ready, they answered only after they were chosen. The pages now say what is selected is nothing for them (`unfit`), and the list gives the reason.
- From the review, taken: clearer reasons for the commands that work at the pointer, the key's full name in them, “Go back to live first” (the button's own words), “No command matches”, a command that can't run ranks lower, a larger touch area for the button, and the guide's wording. Not taken: a second button that clears the text (✕ closes here as in every other dialog), and the button beside Help on the board page (it scrolls out of view there on a phone).

## The places

- A place that is a command too is listed once, as the command: by its id, or for the six with another id by `SAME` in `places.ts`. A unit test finds new ones with the same name.
- Choosing one does what its link does (`openPlace()`), except that Split stays when it shows the place's editor. That holds for links too.
- It runs after the press that chose it is over. Otherwise that press counts as one outside the Settings popover, which closes again.
- A place whose button or panel isn't on the page now is left out (the Assistant on a server without one, tool pointers without a mouse).
- Setup pages keep their full names (“Board Setup: Zones”). As “Zones” alone, one came before the zone tools.
- From the review, taken: more synonyms, a few groups, “Simulator (SPICE)”, “Arrange menu” and “View menu”, “Nothing matches”, and most of the guide's wording. Not taken: other CAD products' names for the MCAD link, and words that would bring a place up for something more common.

## Things not to do

- No second list of places or menu items.
