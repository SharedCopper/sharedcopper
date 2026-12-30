// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The schematic as a circuit for a simulator (sharedcopper.plugin.v1's "design.circuit"): KiCad's own SPICE netlist, made
// as its simulator window makes it, and what the names in it are on the sheets.
//
// The app reads these types too (core-harness/src/sch_simulation.h makes a Circuit).

export interface CircuitOptions {
  /** The analysis to run, in place of the ones on the sheets: ".tran 1u 1m". */
  command?: string;
  /** What to save of everything in the circuit (default: all of it). */
  voltages?: boolean;
  currents?: boolean;
  power?: boolean;
  /** The events at digital nodes. */
  events?: boolean;
}

export interface Circuit {
  netlist: string;
  /** The project's folder: where the netlist and the models look for a file that is named by a relative path. */
  directory: string;
  /** What is in the files that the netlist includes, by the path that it includes them with. */
  files: Record<string, string>;
  /** The simulation commands that are on the sheets, a line each. */
  command: string;
  /** Whose dialect the models are in, as the project's settings say it. */
  compatibility: "user" | "ngspice" | "pspice" | "ltspice" | "ltpspice" | "hspice";
  /** What is in the project's simulation workbook (KiCad's .wbk, JSON), or "". */
  workbook: string;
  nets: {
    /** KiCad's name for it. */
    name: string;
    /** Its name in the netlist. */
    node: string;
  }[];
  items: {
    reference: string;
    /** The device in the netlist: "R1", or "XU1" for a subcircuit. */
    name: string;
    type: string;
    pins: {
      number: string;
      node: string;
      /** Its place among the model's pins, from 0. */
      position?: number;
      /** What the current into it is called: "I(R1)" (the one into the model's first pin), "I(Q1:c)". */
      current?: string;
    }[];
  }[];
  /** Where to write a value on the sheets: for each net on a sheet, the middle of its longest wire (or one of its pins), and
   *  each pin of a part. */
  places: ({
    /** The sheet's path, as a layer has it. */
    sheet: string;
    /** Nanometers. */
    at: [x: number, y: number];
  } & ({ net: string } | { reference: string; pin: string }))[];
  /** What KiCad says about the models. An "error": the netlist lacks something. */
  problems: { severity: "error" | "warning" | "action" | "info" | "undefined"; text: string }[];
}
