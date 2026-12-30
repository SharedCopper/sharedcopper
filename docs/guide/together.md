# Working together

Everyone who can open a board, a schematic, a library, or a drawing sheet can be in it at the same time. Edits show up for
everyone as they are made, and there is nothing to save. The circles at the top show who else is here, each in their own
color. Their pointer, their selection, and what they're moving have the same color on the canvas.

## Follow someone

Click someone's circle to follow them. Your view goes where theirs goes: around the board, from sheet to sheet, from the
schematic to the board, or to another symbol in a library. You always see at least as much as they do, even on a smaller
screen. A frame in their color shows that you're following.

To stop, move the view yourself, click on the canvas, press `Esc`, or click the **×** next to their name. Your view stays
where it is.

- When someone follows you, their circle's tooltip says so.
- If you follow someone who is following another person, you see what that person sees.
- If you follow each other, neither view moves until one of you stops.
- In 3D, everyone keeps their own view.
- When more people are here than fit, click the number after the circles to choose from the others.

## Reserve an area

Working on a part of the board, or of a sheet, that nobody else should touch for now? Click your own circle, choose
**Reserve an Area**, and drag across it. Or select what you're working on and choose **Reserve Around Selection**.
Everyone sees the area in your color, with your name on it.

It's a request, not a lock. When someone moves, changes, or deletes something in your area, SharedCopper tells them whose
area it is and leaves everything as it was. They can still click **Edit Anyway**, which lets them into that area until you
release it or reserve another. New items can be added there without asking.

- To end it, click your circle again and choose **Release My Area**. It also ends when you close the tab.
- You can have one area on the board, and one in the schematic.
- While someone is moving something, others can't pick it up either, wherever it is, unless they click **Edit Anyway**.
- Refilling zones and other commands for the whole board or project don't stop at an area.

## Work without a connection

If the connection drops, keep working. Your edits wait in the browser, and are saved as soon as you're back online.
Anything others changed in the meantime stays: if you renamed a part and someone else moved it, it ends up with your name
in their place. If someone deleted what you changed, SharedCopper says which edits couldn't be added.

You can also close the tab, or lose it to a crash. The next time you open the project in the same browser, the edits are
added and saved. Until then, the home page lists what's waiting, where you can open it or discard the edits.

- Opening a project needs a connection. A tab that is open already doesn't.
- Edits wait for the account that made them. Nobody else who signs in on that browser sees or sends them.
- In a private window, waiting edits are gone once you close it.
