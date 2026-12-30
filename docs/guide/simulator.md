# Simulator

The simulator runs your schematic as a circuit and plots its voltages, currents, and power. It uses ngspice, the same engine as KiCad's simulator, and reads and saves the same models and workbooks. Everything runs in your browser.

Open the schematic, then choose **Simulator** in the `⋯` (**More actions**) menu. It opens under the schematic, because you use the two together. **Float over the design**, at the right of its heading, makes it a window. On a phone, it fills the screen.

## Run a circuit

1. Choose an analysis:
   - **Transient**: how the circuit behaves over time.
   - **AC sweep**: gain and phase over a range of frequencies.
   - **DC sweep**: what changes as a source, a resistor, or the temperature goes from one value to another.
   - **Operating point**: every voltage and current at rest. It has no fields to fill in.
   - **Noise**: the noise at a net, over a range of frequencies.
   - **Custom command**: any other analysis that ngspice knows, such as `.tf V(out) V1`.
2. Fill in its fields. Type a unit with a number if you like: `10 ms`, `2.2 MHz`. **More** has the fields that you rarely need.
3. Click **Run**.

Long runs plot as they go, and **Stop** keeps the results so far. A project that was already simulated in KiCad opens with its analyses and signals.

When the schematic changes, a run that took less than two seconds runs again by itself. After a longer one, the simulator tells you that the schematic has changed.

A circuit needs:

- **A ground**: a `GND` or `0` symbol.
- **A source**: power symbols such as `+5V` only name a net, so connect a voltage source to it. An AC sweep needs a source with an AC magnitude.
- **A model for each part**: see [Give a part a model](#give-a-part-a-model). For a part that has nothing to simulate, such as a connector, turn on **Exclude from Simulation** in its properties.

If something is missing, the simulator says what and where. **Log** shows everything that ngspice said about the run.

## Pick signals

- **In the list**: click a signal to show it, and click it again to hide it. Voltages are named after their nets, such as `V(out)`. Currents are named after the part, or the pin they go into, such as `I(R1)` and `I(Q1:c)`. Power is named after the part, such as `P(R1)`.
- **On the sheets**: click **Probe**, then click a wire for its voltage, a pin for its current, or a part for its power. Click **Done** or press `Esc` when you're done.
- **Your own**: click **New signal…** and type an expression, such as `V(out)-V(in)`, `V(out)*I(R1)`, or `db(V(out)/V(in))`. ngspice's functions work, too: `abs`, `sqrt`, `deriv`, `integ`, and others.

After an operating point run, the voltages and currents are also written on the sheets, beside the wires and pins. **Show on sheets** hides and shows them.

## Read the charts

| To | Mouse | Keyboard |
| --- | --- | --- |
| Read values | Point at the chart | `←` `→` |
| Zoom | Drag across a range, or use the wheel | `+` `-` |
| Move | Drag with the middle button, or `Shift` + wheel | |
| Show all | Double-click | `0` |
| Measure between two places | **Cursors**, then drag them | `A` and `B` put them where you are reading |

On a touchscreen, one finger moves the chart and two fingers zoom.

## Measure

Click **Measure** to get numbers out of a run: its maximum, minimum, average, RMS, and more. Choose what to measure, choose the signal, and click **Add**. The numbers are updated with every run. Point at one and click its `×` to remove it.

Choose **SPICE expression…** for anything else that ngspice's `meas` command can do. Leave out `meas`, the analysis, and the name:

| Measurement | What it gives |
| --- | --- |
| `WHEN V(out)=2.5 RISE=1` | When the output first rises through 2.5 V |
| `FIND V(out) AT=1m` | The output at 1 ms |
| `AVG P(R1) from=1m to=2m` | The average power in R1 from 1 ms to 2 ms |
| `TRIG V(in) VAL=1 RISE=1 TARG V(out) VAL=1 RISE=1` | The delay from when the input first rises through 1 V to when the output does |

In SPICE, `m` and `M` both mean milli. Write `Meg` for mega.

## Tune values

Click **Tune**, then click a resistor, a capacitor, an inductor, or a source on the sheets. Each one gets a slider, and the curves follow while you drag it. The faint curves show the schematic's own values.

- The sliders of resistors, capacitors, and inductors stop at the standard values of **E24**. Choose **E12** or **E96** for another series, or **Any** for every value.
- **Keep** writes the value to the schematic.
- Click **Tune** again to go back to the schematic's values. What you kept stays.

## Give a part a model

Resistors, capacitors, and inductors are simulated by their values. Other parts need a model. Select the part and click **Simulation Model…** in its properties, or click **Model** in the simulator and then the part.

- **Value**: the part's **Value** field is all it needs, such as `4.7k`.
- **Built-in**: one of ngspice's own models, such as a diode, a transistor, or a sine wave source, with its parameters.
- **File**: a SPICE or IBIS model, usually from the part's manufacturer. Choose **Add a file…** to upload one to the project, then pick the model you need. If the files are written for PSpice, LTspice, or HSPICE, say so under **SPICE dialect**. It's one setting for all model files of the project.

Then check **Pin mapping**. Models often number their pins differently from the symbol, and a part with swapped pins gives wrong results without an error.

**Save** writes the model to the schematic, for everyone.

## Several analyses

Click **+** (**New analysis**) to add another analysis. Each has its own settings, signals, and measurements, and keeps its results while you look at another.

**Save to project** saves the analyses, signals, and measurements in the project's KiCad workbook (`.wbk`) for everyone. Until then, they stay in this browser. **Revert** loads what the project has.

If the project [requires review](agents.md#require-review) for plugin edits, the simulator can't save workbooks, models, model files, or tuned values: plugins' changes to schematics and files can't be reviewed yet.

## Limits

- Currents can't be recorded in a circuit that has digital models. Voltages can.
- KiCad's S-parameter, pole-zero, and Fourier windows aren't here yet. Workbooks that have them keep them.
- A simulation can use up to 4 GB of memory. For a long transient, use a larger step or a shorter time.
