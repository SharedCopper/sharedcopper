# Working together

Everyone who can open a board, a schematic, a library, or a drawing sheet can be in it at the same time. Edits show up for
everyone as they are made, and there is nothing to save. The circles at the top show everyone who is here, you first, each
in their own color. Other people's pointers, their selections, and what they're moving have the same colors on the canvas.

## Follow someone

Click someone's circle to follow them. Your view goes where theirs goes: around the board, from sheet to sheet, from the
schematic to the board, or to another symbol or footprint in a library. You always see at least as much as they do, even on a smaller
screen. A frame in their color shows that you're following.

To stop, move the view yourself, click on the canvas, press `Esc`, click their circle again, or click the **×** next to
their name. Your view stays where it is.

- When someone starts to follow you, the status bar says so. Their circle's tooltip says it for as long as they do.
- If you follow someone who is following another person, you see what that person sees.
- If you follow each other, neither view moves until one of you stops.
- The 3D view isn't followed. While they're in 3D, your view stays on the board or the schematic, and moves on with them
  once they're back.
- When more people are here than fit, click the number after the circles to choose from the others.

## Reserve an area

Working on a part of the board, or of a schematic sheet, that nobody else should touch for now? Click your own circle (or
open the **⋯** menu), choose **Reserve an Area**, and drag across it. Or select what you're working on and choose
**Reserve Around Selection**. Everyone sees the area in your color, with your name on it.

It's a request, not a lock. When someone moves, changes, or deletes something in your area, SharedCopper tells them whose
area it is and leaves everything as it was. They can still click **Edit Anyway**, which lets them into that area until you
release it or reserve another. New items can be added there without asking.

- To end it, click your circle again and choose **Release My Area**. It also ends when you close the tab.
- You can have one area on the board, and one in the schematic. Libraries and drawing sheets don't have areas.
- While someone is moving something, others can't pick it up either, wherever it is, unless they click **Edit Anyway**.
- Refilling zones and other commands for the whole board or project don't stop at an area.

## Work without a connection

If the connection drops, keep working. Your edits wait in the browser, and are saved as soon as you're back online.
Anything others changed in the meantime stays: if you renamed a part and someone else moved it, it keeps your new name at
its new position. If someone deleted what you changed, SharedCopper tells you how many of your edits couldn't be saved.

You can also close the tab, or lose it to a crash. The next time you open the project in the same browser, the edits are
saved. Until then, the home page lists what's waiting, where you can open it or discard the edits.

- Opening a project needs a connection. A tab that is open already doesn't.
- DRC and ERC run in your browser, so they keep working. Autorouting, the history, and anything that runs on the server
  need a connection.
- Edits wait for the account that made them. Nobody else who signs in on that browser sees or sends them.
- In a private window, waiting edits are gone once you close it.
