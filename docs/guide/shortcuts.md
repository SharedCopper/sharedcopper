# Keyboard shortcuts

This reference lists the keyboard shortcuts supported in SharedCopper. On macOS, `Cmd` works wherever `Ctrl` is listed
(and for click modifiers) and `Option` works in place of `Alt`.

The controls in the side bars show their keys in gray. The key turns a switch on or off, or moves a choice to its next
option, and what it changed lights up for a moment. If that's out of view, or its panel is closed, the change is named
over the canvas instead.

**To change the keys,** press `?` in an editor, or click the **?** button in its toolbar. This page lists the defaults;
the list there has your own keys.

- **Change a key:** click it, and press the new one: a single key, or a combination with `Ctrl`, `Alt`, or `Shift`. `Esc`
  cancels.
- **Add or remove one:** **Set key** gives a key to a command that has none. To take a key away, click it, then
  **Remove Key**.
- **A key that's in use:** choose **Move It Here** to take it from the other command, which may then have none. The same
  key can do different things in different editors.
- **Go back to the defaults:** the arrow beside a changed key resets that key. **Reset All…** resets the keys of all
  editors.

Keys shown flat, such as the arrow keys and the ones you hold while you drag, can't be changed. `Esc`, `Enter`, `Tab`,
and the keys that the browser keeps for itself, such as `Ctrl+T` and `Ctrl+W`, can't be given to a command.

**To find a command by its name** instead, press `Ctrl+K`. It shows each command's key too. See
[Find any command](index.md#find-any-command).

Your keys are saved with your account, or in this browser when you're signed out.

## Everywhere

| Keys | Action |
|---|---|
| `?` | Show keyboard shortcuts |
| `Ctrl+K` | Find any tool or command by name |
| `Home` | Zoom to fit |
| `Alt+Z` | Go back to the previous zoom and position |
| `Alt+Shift+Z` | Go forward to the next zoom and position |
| `Shift+Wheel` | Pan horizontally |
| `Ctrl+Z` | Undo your last edit |
| `Ctrl+Shift+Z` or `Ctrl+Y` | Redo |
| `Esc` | Cancel active tool or move, clear selection, clear net highlight, or exit history preview |

## Board editor

### Tools

| Keys | Action |
|---|---|
| `Esc` | Return to Select tool |
| `X` | Route tracks |
| `6` | Route differential pairs |
| `Z` | Draw a filled zone |
| `A` | Open Add Footprint chooser |
| `Ctrl+Shift+L` | Draw lines starting at pointer |
| `Ctrl+Shift+A` | Draw arcs starting at pointer |
| `Ctrl+Shift+C` | Draw circles starting at pointer |
| `Ctrl+Shift+P` | Draw polygons starting at pointer |
| `Ctrl+Shift+B` | Draw Bézier curves starting at pointer |
| `Ctrl+Shift+T` or `Alt+Shift+T` | Draw text at pointer |
| `Ctrl+Shift+H` or `Alt+Shift+H` | Draw orthogonal dimensions starting at pointer |
| `Ctrl+Shift+X` | Place vias |
| `Ctrl+Shift+F` | Import Graphics |
| `Ctrl+Shift+M` or `Alt+Shift+M` | Measure Tool |
| `7` | Tune the length of a single track |
| `8` | Tune the length of a differential pair |
| `9` | Tune the skew of a differential pair |

### Selection and editing

| Keys | Action |
|---|---|
| `E` | Focus Inspector properties, or open the properties dialog of one selected pad, text, text box, table, dimension, barcode, reference image, via stitching area, microvia stack, or zone; with a geometric constraint's badge selected, change its value (if it has one) |
| `←` or `→` or `↑` or `↓` | Move the selection one grid step (hold Shift for 10). While routing, drawing, placing, or moving, move the pointer; with nothing selected, pan |
| `Enter` | Click where the arrow keys moved the pointer |
| `M` | Move selection or item under pointer: it follows the pointer until you click (`Esc` puts it back) |
| `Shift` | Hold while moving to snap only to the grid |
| `Ctrl` | Hold while moving to move off the grid |
| `T` | Get and Move Footprint: choose one by its reference |
| `P` | Pack and Move Footprints: put the selected footprints close together and move them |
| `Shift+O` | Grab Nearest Unconnected Footprints: move the nearest footprints with unrouted connections to the selected ones, one after another |
| `D` | Drag with the router: tracks and vias drag 45°, a footprint's tracks follow it; anything else moves as with `M` |
| `R` | Rotate counterclockwise by the rotation angle, 90° unless changed (in place, while dragging, or while placing a footprint) |
| `Shift+R` | Rotate clockwise by the rotation angle (in place, while dragging, or while placing a footprint) |
| `F` | Flip to opposite side (in place, while dragging, or while placing a footprint) |
| `L` | Lock or unlock the selection or the item under the pointer (if anything selected is locked, unlock all of it) |
| `Tab` | Add connected tracks on the same copper layer; press again to include vias and other layers. While moving items one after another, skip the item |
| `U` | Select the connection of the selected items or the item under the pointer; press again to go further |
| `O` | Select the footprints with unrouted connections to the selected ones; press again to go further |
| `Alt+S` | Swap the positions of the selected items |
| `Delete` or `Backspace` | Delete hovered zone corner, selected items, or item under pointer (with a track selected, `Backspace` is Unroute Segment) |
| `Shift+Delete` | Delete Full Track: the whole connection |
| `Ctrl+C` | Copy selection or item under pointer |
| `Ctrl+V` | Paste at pointer: the copy follows the pointer until you click (`Esc` takes it away) |
| `Ctrl+D` | Duplicate selection at pointer: the copy follows the pointer until you click |
| `Ctrl+G` | Group the selected items |
| `Ctrl+Shift+G` | Ungroup the selected groups |
| `Shift+M` or `Ctrl+M` | Open Move Exactly dialog |
| `Shift+P` | Open Position Relative To dialog |
| `Ctrl+T` or `Alt+T` | Open Create Array dialog |
| `Ctrl+Shift+E` | Open the selected footprint in the footprint editor, in a new tab |

### Routing

| Keys | Action |
|---|---|
| `V` | Place through via while routing; with the Route tool idle, switch to the other layer of the active pair |
| `Ctrl+V` | Place microvia while routing; with the Route tool idle, switch the layer pair instead of pasting |
| `Alt+Shift+V` | Place blind or buried via while routing; with the Route tool idle, switch the layer pair |
| `Ctrl+Shift+V` | Place microvia stack at the end of the track while routing |
| `Shift+V` | Cycle Layer Pair Presets: switch your layer pair to the next enabled preset (any tool) |
| `/` | Flip track posture while routing |
| `W` | Next track width: of the selected tracks, or the router's |
| `Shift+W` | Previous track width: of the selected tracks, or the router's |
| `'` | Next via size: of the selected vias, or the router's |
| `\` | Previous via size: of the selected vias, or the router's |
| `Q` | Custom Track and Via Size (Route tool) |
| `+` or `=` | Switch to next copper layer |
| `-` | Switch to previous copper layer |
| `PageUp` | Switch active copper layer to F.Cu |
| `PageDown` | Switch active copper layer to B.Cu |
| `Backspace` | Undo last routed segment while routing |
| `End` | Finish current route |
| `F` | Attempt Finish: route on to the net's nearest unrouted end and finish there |
| `Ctrl+E` | Route From Other End: keep what is placed, route on from the net's nearest unrouted end |
| `Backspace` | Unroute Segment: delete the selected track and select the next one (Select tool) |
| `Shift+X` | Route Selected: route the selection's unrouted connections one after another (Select tool) |
| `Shift+E` | Route Selected From Other End (Select tool) |
| `Shift+F` | Attempt Finish Selected: the router finishes the selection's unrouted connections (Select tool) |
| `]` | Widen the gap while spreading tracks |
| `[` | Narrow the gap while spreading tracks |
| `Ctrl+<` | Open Router Settings |
| `S` | Go to the next routing mode: walk around, shove, or highlight collisions |
| `Shift+A` | Turn Auto width on or off: a route takes the width of the track it starts on |

### Zones

| Keys | Action |
|---|---|
| `B` | Fill all copper zones |
| `Ctrl+B` | Unfill all copper zones |
| `Shift+B` | Turn Refill zones after edits on or off |
| `/` or `Shift+Space` | Go to the next line angle while drawing a zone: 45°, 90°, or any |
| `Backspace` | Delete the last point while drawing a zone |
| `End` | Close the outline while drawing (fills copper zones) |
| `Ctrl+Shift+K` | Draw a rule area (keepout) |
| `Shift+C` | Add a cutout to the selected zone |
| `Insert` or `F1` | Create Corner on the edge of the selected zone, polygon, or line at the pointer (`F1` on macOS only) |
| `Delete` or `Backspace` | Remove Corner: the selected zone's corner at the pointer |

### Length tuning

| Keys | Action |
|---|---|
| `1` | Increase the meanders' spacing while placing a pattern |
| `2` | Decrease the meanders' spacing while placing a pattern |
| `3` | Increase the meanders' amplitude while placing a pattern |
| `4` | Decrease the meanders' amplitude while placing a pattern |
| `Ctrl+L` | Length Tuning Settings (the target length or skew) |
| `Esc` | Cancel the pattern, then the tool |

### Drawing shapes

| Keys | Action |
|---|---|
| `/` or `Shift+Space` | Go to the next line angle while drawing lines or polygons: 45°, 90°, or any |
| `/` | Switch arc direction while drawing an arc |
| `Alt+/` | Cycle arc drawing mode while drawing an arc |
| `Ctrl++` or `Ctrl+=` | Increase line width while drawing |
| `Ctrl+-` | Decrease line width while drawing |
| `Backspace` or `Delete` | Delete last point while drawing |
| `End` | Finish arc, elliptical arc, or Bézier curve |

### Measure Tool

| Keys | Action |
|---|---|
| `Shift` | Hold for 45° steps without snapping to items |
| `Ctrl` | Hold to measure off the grid |
| `Ctrl+C` | Copy the figures while measuring |
| `Esc` | Clear the ruler while measuring, or return to the Select tool |

### View and coordinates

| Keys | Action |
|---|---|
| `Alt+3` | Show the board in 3D, or go back to the previous view |
| `` ` `` | Highlight net under pointer; again, its net chain |
| `~` | Highlight the last net again, or the one before it |
| `Space` | Set local coordinate origin at pointer |
| `N` | Switch to the next grid |
| `Shift+N` | Switch to the previous grid |
| `Alt+4` | Switch between the last two grids you used |
| `Alt+N` | Turn Item grids on or off: snap each kind of item to its own grid |
| `Ctrl+F` | Find footprints, text, and nets |
| `F3` | Find next match |
| `Shift+F3` | Find previous match |
| `F4` | Go to the next DRC violation |
| `Shift+F4` | Go to the previous DRC violation |

### Layers and display

| Keys | Action |
|---|---|
| `H` | Show, dim, or hide inactive layers |
| `Shift+Z` | Flip the board view between front and back |
| `Y` | Show the ratsnest on all layers, only between visible ones, or only of what's selected |
| `C` | Show net colors on everything, on the ratsnest, or not at all |
| `I` | Show zones filled, or only their outlines |
| `K` | Draw tracks as outlines, or fill them again |
| `Shift+T` | Switch the opacity between opaque and translucent |
| `{` | Decrease the opacity by 10% |
| `}` | Increase the opacity by 10% |

### Dragging, snapping, and the selection filter

| Keys | Action |
|---|---|
| `J` | Change what left-drag does: select, drag selected, or drag any |
| `0` | Go to the next rotation angle: 90°, 45°, 15°, 5°, or 1° |
| `1` | Turn snapping to pads on or off |
| `2` | Turn snapping to tracks on or off |
| `3` | Turn snapping to graphics on or off |
| `Shift+S` | Snap to all layers, or only the active one |
| `4` | Turn alignment guides on or off |

### Menus and selection

| Keys | Action |
|---|---|
| `1–9` | Pick a candidate in the clarification menu |
| `A` | Select All in the clarification menu |
| `M` | Show More Choices in the clarification menu |
| `↑` or `↓` | Move through an open menu |
| `Enter` | Run the highlighted menu item (an item's one-letter key also runs it) |
| `Esc` | Close an open menu |

## 3D view

| Keys | Action |
|---|---|
| `Alt+3` | Go back to the previous view |
| `Home` | Go back to the default view, with the whole board |
| `Z` | Look from the top |
| `Shift+Z` | Look from the bottom |
| `Y` | Look from the front |
| `Shift+Y` | Look from the back |
| `X` | Look from the right |
| `Shift+X` | Look from the left |
| `F` | Flip the board over |
| `R` | Rotate the board 10° clockwise |
| `Shift+R` | Rotate the board 10° counterclockwise |
| `←` or `→` or `↑` or `↓` | Pan |
| `+` or `=` | Zoom in |
| `-` | Zoom out |
| `T` | Show or hide through-hole parts (THT) |
| `S` | Show or hide surface-mount parts (SMD) |
| `V` | Show or hide other parts |
| `P` | Show or hide parts that aren't in position files |
| `D` | Show or hide parts marked Do not populate (DNP) |
| `Shift+M` | Show or hide blocks for missing models |
| `Shift+B` | Show or hide model bounding boxes |
| `B` | Show or hide the board body |
| `M` | Show or hide the solder mask |
| `Shift+S` | Show or hide the silkscreen |
| `Shift+P` | Show or hide the solder paste |
| `Shift+C` | Clip the silkscreen at solder mask openings, or show all of it |
| `O` | Switch between perspective and orthographic projection |
| `N` | Switch to the next grid (off, 1, 2.5, 5, or 10 mm) |
| `Shift+N` | Switch to the previous grid |

## Schematic editor

### Navigation

| Keys | Action |
|---|---|
| `Alt+3` | Show the board in 3D, or go back to the previous view |
| `Alt+Backspace` | Leave current hierarchical sheet |
| `PageUp` | Previous sheet in page order |
| `PageDown` | Next sheet in page order |
| `N` | Switch to the next graphics grid: shapes, text boxes, tables, and images (100, 50, 25, or 10 mil) |
| `Shift+N` | Switch to the previous grid |
| `Alt+4` | Switch between the last two grids you used |
| `Alt+Left` | Back in sheet history |
| `Alt+Right` | Forward in sheet history |
| `Tab` | Go to the next item on the highlighted net, on any sheet |
| `Shift+Tab` | Go to the previous item on the highlighted net |

### Selection and editing

| Keys | Action |
|---|---|
| `←` or `→` or `↑` or `↓` | Move the selection one grid step with its wires attached (hold Shift for 10). While drawing, placing, or moving, move the pointer; with nothing selected, pan |
| `Enter` | Click where the arrow keys moved the pointer |
| `M` | Move selection or item under pointer without dragging wires |
| `G` | Drag selection or item under pointer with connected wires |
| `R` | Rotate 90° counterclockwise (in place, while moving, or while placing) |
| `Shift+R` | Rotate 90° clockwise (in place, while moving, or while placing) |
| `X` | Mirror horizontally (in place, while moving, or while placing) |
| `Y` | Mirror vertically (in place, while moving, or while placing) |
| `Alt+S` | Swap selected items' positions (in place or while moving) |
| `E` | Open **Table Properties** for the selected table |
| `Ctrl+Space` | Change what stays the same while you drag a point of the selected arc: its center, its endpoints, or its radius |
| `Ctrl+G` | Group the selected items |
| `Ctrl+Shift+G` | Ungroup the selected groups |
| `Delete` | Delete the corner under the pointer, the selection, or the item under the pointer |
| `Ctrl+C` | Copy selection or item under pointer |
| `Ctrl+X` | Cut selection or item under pointer |
| `Ctrl+V` | Paste items or an image at pointer |
| `Ctrl+Shift+V` | Paste Special: new, kept, or cleared designator numbers |
| `Ctrl+Shift+C` | Copy the selection's text |
| `Ctrl+D` | Duplicate selection or item under pointer |
| `Insert` or `F1` | Repeat the last item (`F1` on macOS only) |
| `O` | Autoplace fields |
| `U` | Edit the reference of the selected symbol or the one under the pointer |
| `V` | Edit the value of the selected symbol or the one under the pointer |
| `F` | Edit the footprint of the selected symbol or the one under the pointer |
| `D` | Open the datasheet of the selected symbol or the one under the pointer |
| `Ctrl+A` | Select everything on the sheet |
| `Ctrl+Shift+A` | Clear the selection |
| `Ctrl+4` | Select the connected wires; again to go further |
| `Ctrl+Shift+E` | Open the selected symbol in the symbol editor, in a new tab |

### Drawing and placement

Pressing the active tool's key again while drawing or placing clicks at the pointer (adds a corner or places the item).

| Keys | Action |
|---|---|
| `W` | Draw wire |
| `B` | Draw bus |
| `I` | Draw graphic line |
| `Z` | Place wire-to-bus entry |
| `Q` | Place or remove no-connect flag |
| `J` | Place junction |
| `L` | Place net label |
| `Ctrl+L` | Place global label |
| `H` | Place hierarchical label |
| `T` | Place text |
| `A` | Open Add Symbol chooser |
| `P` | Open Add Power Symbol chooser |
| `S` | Draw hierarchical sheet |
| `Ctrl+Shift+F` | Import Graphics |
| `Shift+Space` | Cycle line drawing mode (Free, 90°, 45°) |
| `Shift` | Hold to turn off grid snapping while drawing or moving |
| `/` | Flip corner posture while drawing a wire, bus, or line, or draw the arc the other way around |
| `Alt+/` | Switch to the next arc mode |
| `Backspace` or `Delete` | Undo last segment while drawing a wire, bus, line, or rule area, or take back the last point of an arc or curve |
| `End` | Finish wire, bus, line, polygon, or rule area |

### Menus and selection

| Keys | Action |
|---|---|
| `1–9` | Pick a candidate in the clarification menu |
| `A` | Select All in the clarification menu |
| `M` | Show More Choices in the clarification menu |
| `↑` or `↓` | Move through an open menu |
| `Enter` | Run the highlighted menu item (an item's one-letter key also runs it) |
| `Esc` | Close an open menu |

### Panels

| Keys | Action |
|---|---|
| `↑` or `↓` | Sheets panel: move between sheets |
| `Home` or `End` | Sheets panel: jump to first or last sheet |
| `Enter` or `Space` | Sheets panel: open the focused sheet |
| `←` | Sheets panel: go to the parent sheet |
| `↑` or `↓` | Add Symbol list: move one row |
| `PageUp` or `PageDown` | Add Symbol list: move 10 rows |
| `Home` or `End` | Add Symbol list: jump to first or last row |
| `↑` or `↓` or `←` or `→` | Symbol Fields Table: move between cells |
| `Enter` or `F2` or `Space` | Symbol Fields Table: edit or toggle the focused cell |

### Search and sync

| Keys | Action |
|---|---|
| `Ctrl+F` | Open Find and Replace |
| `F3` | Find next match |
| `F4` | Go to the next ERC violation |
| `Shift+F4` | Go to the previous ERC violation |
| `~` | Highlight the last net again, or the one before it |
| `F8` | Open Update PCB from Schematic |

## Symbol editor

### Selection and editing

| Keys | Action |
|---|---|
| `E` | Pin Properties, or the panel's properties of anything else |
| `←` or `→` or `↑` or `↓` | Move the selection one grid step (hold Shift for 10). While drawing, placing, or moving, move the pointer; with nothing selected, pan |
| `Enter` | Click where the arrow keys moved the pointer |
| `M` | Move selection or item under pointer (hold `Shift` to ignore the grid) |
| `R` | Rotate 90° counterclockwise (in place, while moving, or while placing) |
| `Shift+R` | Rotate 90° clockwise (in place, while moving, or while placing) |
| `X` | Mirror horizontally (in place, while moving, or while placing) |
| `Y` | Mirror vertically (in place, while moving, or while placing) |
| `Alt+S` | Swap the positions of the selected pins |
| `Delete` | Delete the corner under the pointer, the selection, or the item under the pointer |
| `Ctrl+C` | Copy selection or item under pointer; in the list, copy the symbol |
| `Ctrl+X` | Cut selection or item under pointer |
| `Ctrl+V` | Paste at pointer; in the list, paste a symbol |
| `Ctrl+D` | Duplicate selection or item under pointer |
| `Ctrl+Space` | Change what stays the same while you drag a point of the selected arc: its center, its endpoints, or its radius |

### Drawing and placement

| Keys | Action |
|---|---|
| `P` | Draw pins |
| `Insert` | Add another pin next to the last one, with the next number |
| `End` | Finish the lines or polygon |
| `Backspace` | Take back the last point |
| `/` | Draw the arc the other way around |
| `Alt+/` | Switch to the next arc mode |
| `Ctrl+Shift+F` | Import Graphics |
| `N` | Switch to the next grid (100, 50, 25, or 10 mil) |
| `Shift+N` | Switch to the previous grid |
| `Alt+4` | Switch between the last two grids you used |

### Symbol list

| Keys | Action |
|---|---|
| `↑` or `↓` | Show the previous or next symbol |
| `PageUp` or `PageDown` | Move 10 symbols |
| `Home` or `End` | Show the first or last symbol |

## Footprint editor

### Selection and editing

| Keys | Action |
|---|---|
| `E` | Properties of the pad, text, table, dimension, barcode, image, or rule area, or the panel's of anything else |
| `Ctrl+E` | Edit Pad as Graphic Shapes, or Finish Pad Edit |
| `←` or `→` or `↑` or `↓` | Move the selection one grid step (hold Shift for 10). While drawing, placing, or moving, move the pointer; with nothing selected, pan |
| `Enter` | Click where the arrow keys moved the pointer |
| `M` | Move selection or item under pointer |
| `Shift` | Hold while moving to snap only to the grid |
| `Ctrl` | Hold while moving to move off the grid |
| `Tab` | While moving items one after another, skip the item |
| `R` | Rotate 90° counterclockwise (in place, while moving, or while placing a pad) |
| `Shift+R` | Rotate 90° clockwise (in place, while moving, or while placing a pad) |
| `F` | Change Side / Flip (in place, while moving, or while placing a pad) |
| `Alt+S` | Swap the positions of the selected items |
| `Delete` or `Backspace` | Delete selection or item under pointer |
| `Ctrl+C` | Copy selection or item under pointer; in the list, copy the footprint |
| `Ctrl+X` | Cut selection or item under pointer |
| `Ctrl+V` | Paste copied items at pointer, or a copied footprint into the library |
| `Ctrl+D` | Duplicate selection or item under pointer (pads keep their numbers) |
| `Ctrl+Shift+D` | Duplicate and Increment: pads get the next free numbers |
| `Ctrl+G` | Group the selected items |
| `Ctrl+Shift+G` | Ungroup the selected groups |
| `Enter` | Finish Renumber Pads |
| `Ctrl+Shift+M` | Measure Tool |
| `Ctrl+C` | Copy the figures while measuring |
| `N` | Switch to the next grid |
| `Shift+N` | Switch to the previous grid |
| `Alt+4` | Switch between the last two grids you used |

### Drawing and placement

| Keys | Action |
|---|---|
| `Ctrl+Shift+L` | Draw lines |
| `Ctrl+Shift+A` | Draw arcs |
| `Ctrl+Shift+C` | Draw circles |
| `Ctrl+Shift+P` | Draw polygons |
| `Ctrl+Shift+B` | Draw Bézier curves |
| `Ctrl+Shift+T` or `Alt+Shift+T` | Draw text (`Alt+Shift+T` where the browser keeps the other) |
| `Ctrl+Shift+H` or `Alt+Shift+H` | Draw orthogonal dimensions |
| `Ctrl+Shift+K` | Draw rule areas |
| `Ctrl+Shift+F` | Import Graphics |
| `Ctrl+Shift+N` or `Alt+Shift+N` | Place the Footprint Anchor (`Alt+Shift+N` where the browser keeps the other) |
| `/` or `Shift+Space` | Go to the next line angle for lines, polygons, and rule areas: 45°, 90°, or any |
| `/` | Switch arc direction |
| `Alt+/` | Cycle arc drawing mode |
| `Ctrl++` or `Ctrl+=` | Increase line width |
| `Ctrl+-` | Decrease line width |
| `Backspace` or `Delete` | Take back the last point |
| `End` | Finish the arc, the Bézier curve, or the rule area |

### Layers

| Keys | Action |
|---|---|
| `Shift+Z` | See the footprint from the back, or from the front again |

### Footprint list

| Keys | Action |
|---|---|
| `↑` or `↓` | Show the previous or next footprint |
| `PageUp` or `PageDown` | Move 10 footprints |
| `Home` or `End` | Show the first or last footprint |
| `Ctrl+V` | Paste a footprint into the library |

## Drawing sheet editor

| Keys | Action |
|---|---|
| `E` | Go to the properties of the selection |
| `M` | Move selection or item under pointer |
| `←` or `→` or `↑` or `↓` | Move the selection one grid step (hold `Shift` for 10) |
| `Shift` | Ignore the grid while moving or drawing (hold) |
| `R` | Rotate texts and imported shapes 90° counterclockwise |
| `Shift+R` | Rotate them 90° clockwise |
| `Alt+Click` | Select the next item below |
| `Delete` or `Backspace` | Delete selection |
| `Ctrl+A` | Select everything |
| `Ctrl+C` | Copy selection |
| `Ctrl+X` | Cut selection |
| `Ctrl+V` | Paste items or an image |
| `Ctrl+D` | Duplicate selection |
| `Ctrl+Shift+F` | Import Graphics |
| `N` | Switch to the next grid (5, 2, 1, 0.5, 0.25, or 0.1 mm) |
| `Shift+N` | Switch to the previous grid |
| `P` | Show the sheet as on the first page, or on the others |
| `V` | Show texts' values, or their variables |

## Gerber viewer

| Keys | Action |
|---|---|
| `Ctrl+O` | Open files |
| `Ctrl+Shift+R` | Reload the open files |
| `Home` | Zoom to fit |
| `Alt+Z` | Go back to the previous zoom and position |
| `Alt+Shift+Z` | Go forward to the next zoom and position |
| `Shift+Wheel` | Pan horizontally |
| `Shift+Z` | Flip the view between front and back |
| `PageDown` | Switch to the next layer |
| `PageUp` | Switch to the previous layer |
| `↑` or `↓` | Go to the layer above or below (with a layer's name focused) |
| `Alt+↑` or `Alt+↓` | Move a layer up or down (with the layer's name focused) |
| `Alt+Click` | Show only that layer (on its eye icon) |
| `H` | Show, dim, or hide inactive layers |
| `{` | Decrease the layers' opacity by 10% |
| `}` | Increase the layers' opacity by 10% |
| `F` | Fill pads, or draw their outlines |
| `L` | Fill lines, or draw their outlines |
| `P` | Fill areas, or draw their outlines |
| `C` | Show or hide cleared areas |
| `D` | Show or hide D-codes |
| `X` | Turn Cancel out overlaps (XOR) on or off |
| `Ctrl+U` | Switch the units: mm, in, or mil |
| `Ctrl+F` | Find a net |
| `Ctrl+Shift+M` | Measure |
| `Ctrl` | Measure from anywhere, without snapping (hold) |
| `Shift` | Measure at 0°, 45°, or 90° (hold) |
| `Ctrl+C` | Copy the measurement |
| `Esc` | Cancel or clear, the latest first: a comparison, a measurement, the selection, the highlight, or the active layer |
