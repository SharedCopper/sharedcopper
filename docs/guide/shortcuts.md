# Keyboard shortcuts

This reference lists the keyboard shortcuts supported in SharedCopper. On macOS, `Cmd` works wherever `Ctrl` is listed
(and for click modifiers) and `Option` works in place of `Alt`.

## Everywhere

| Keys | Action |
|---|---|
| `?` | Show keyboard shortcuts |
| `Home` | Zoom to fit |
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
| `E` | Focus Inspector properties, or open the properties dialog of one selected pad, text, text box, table, dimension, barcode, reference image, via stitch area, or zone; with a geometric constraint's badge selected, change its value (if it has one) |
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

### Zones

| Keys | Action |
|---|---|
| `B` | Fill all copper zones |
| `Ctrl+B` | Unfill all copper zones |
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
| `K` | Draw tracks as outlines, or fill them again |
| `` ` `` | Highlight net under pointer |
| `Space` | Set local coordinate origin at pointer |
| `Ctrl+F` | Find footprints, text, and nets |
| `F3` | Find next match |
| `Shift+F3` | Find previous match |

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
| `Home` | Default view, with the whole board |
| `Z` | Look from the top |
| `Shift+Z` | Look from the bottom |
| `Y` | Look from the front |
| `Shift+Y` | Look from the back |
| `X` | Look from the right |
| `Shift+X` | Look from the left |
| `F` | Turn the board over |
| `R` | Rotate the board 10° clockwise |
| `Shift+R` | Rotate the board 10° counterclockwise |
| `←` or `→` or `↑` or `↓` | Pan |
| `+` or `=` | Zoom in |
| `-` | Zoom out |
| `T` | Show or hide through-hole parts |
| `S` | Show or hide surface-mount parts |
| `V` | Show or hide other parts |
| `P` | Show or hide parts that aren't in position files |
| `D` | Show or hide parts marked **Do not populate** |

## Schematic editor

### Navigation

| Keys | Action |
|---|---|
| `Alt+3` | Show the board in 3D, or go back to the previous view |
| `Alt+Backspace` | Leave current hierarchical sheet |
| `PageUp` | Previous sheet in page order |
| `PageDown` | Next sheet in page order |
| `Alt+Left` | Back in sheet history |
| `Alt+Right` | Forward in sheet history |

### Selection and editing

| Keys | Action |
|---|---|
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
| `F8` | Open Update PCB from Schematic |

## Symbol editor

### Selection and editing

| Keys | Action |
|---|---|
| `E` | Pin Properties, or the panel's properties of anything else |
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

## Gerber viewer

| Keys | Action |
|---|---|
| `Ctrl+O` | Open files |
| `Ctrl+Shift+R` | Reload the files after they changed |
| `Home` | Zoom to fit |
| `Shift+Wheel` | Pan horizontally |
| `F` | Look from the back, or from the front again |
| `PageDown` | Make the next layer the active one |
| `PageUp` | Make the previous layer the active one |
| `↑` or `↓` | Go to the layer above or below (with a layer's name focused) |
| `Alt+↑` or `Alt+↓` | Move a layer up or down (with the layer's name focused) |
| `Alt+Click` | On a layer's eye: show only that layer |
| `Ctrl+F` | Find a net |
| `Ctrl+Shift+M` | Measure |
| `Ctrl` | Measure from anywhere, without snapping (hold) |
| `Shift` | Measure at 0°, 45°, or 90° (hold) |
| `Ctrl+C` | Copy the measurement |
| `Esc` | End what you started last: a comparison, a measurement, the selection, the highlight, or the active layer |
