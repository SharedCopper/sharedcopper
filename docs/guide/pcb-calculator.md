# PCB Calculator

The PCB Calculator works out the numbers a board needs: how wide a track must be for its current, which width gives 50 Ω, how far apart two nets have to be, or which two resistors divide 12 V down to 3.3 V. It uses KiCad's own formulas.

Open it with **PCB Calculator** in the `⋯` (**More actions**) menu of the board or schematic editor. It opens in a window beside your design. Drag its heading to move it, or its right or bottom edge to resize it. On a phone, it fills the screen.

## Type a number

Everything updates as you type. There's no button to press.

- **Units**: type one with the number, such as `10 mil`, `0.2 in`, or `2.4 GHz`. `4k7` is 4.7 kΩ. Without a unit, the number is in the unit beside the field.
- **Change a field's unit**: click the unit. The number is converted, unless you just typed it: then `3` stays `3`, in the new unit.
- **Usual values**: click the arrow at the end of a field for common ones, such as 1 oz copper or the dielectric constant of FR-4.
- **Work backward**: on many pages you can type into any of the linked fields. On **Track Width**, type the current to get the width, or the width to get the current.
- **Copy a result**: click it.

The calculator remembers your numbers, units, and page in this browser.

## What it calculates

### Current

- **Track Width**: the width a track needs for a current and a temperature rise, on an outer and an inner layer, with its resistance, voltage drop, and power loss. The formulas fit the measurements in IPC-2152.
- **Via Size**: a via's resistance, voltage drop, the current it can carry, and its effect on a fast signal.
- **Cable Size**: a wire's diameter, cross-section, resistance, voltage drop, and power loss. The arrow at the end of **Diameter** has the AWG sizes.
- **Fusing Current**: the current that melts a track in a given time.
- **Regulators**: the two resistors that set an adjustable regulator's output, and how far off the output can be. Save the regulators you use to pick them from the list later.

### Signals

- **Transmission Lines**: the impedance, delay, and losses of a microstrip, stripline, coplanar waveguide, coaxial cable, twisted pair, or rectangular waveguide, and of coupled pairs. Under **Find**, choose **Impedance**, or the size you need: choose **Width** and type `50` to get the width for 50 Ω.
- **RF Attenuators**: the resistors of a Pi, T, bridged T, or resistive splitter.
- **Wavelength**: frequency, period, and wavelength, in a vacuum and in a material.

### Resistors

- **Resistor Calculator**: ways to make a resistance from two, three, or four standard ones.
- **Resistor Divider**: two or three standard resistors that divide a voltage down to the one you want.
- **E-Series**: the standard values from E1 to E192, with the ones just below and above yours.
- **Color Code**: the bands for a value, or the value for the bands.

### Rules

- **Spacing (IPC-2221)**: the minimum distance between conductors for a voltage.
- **Spacing (IEC 60664)**: clearance and creepage for safety from mains voltage.
- **Hole Size for Leads**: the hole and pad for a component's lead.
- **Board Classes**: the smallest track, clearance, and ring around a hole in each of six pattern classes. These aren't the IPC classes 1 to 3.
- **Galvanic Corrosion**: which of two metals wears away where they touch.

These are estimates. Where they protect people, or where a mistake costs a lot, check them against the standard itself. For a controlled impedance, ask your board's manufacturer for the sizes on its own stackup.

## It's a plugin

The calculator is a plugin: a small program that runs in a sealed box in your browser. It can't see your design, your account, or the network. A plugin's window always has the plugin's name in its heading, so you can tell it from SharedCopper itself. If a plugin stops responding, its window says so and has a **Stop** button. Your design isn't affected.
