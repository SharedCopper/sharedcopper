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
    /** The value that a tuner turns: a resistance, a supply's voltage, a potentiometer's position. */
    tuner?: {
      /** The model's parameter: "r". */
      param: string;
      label: string;
      unit: string;
      value: number;
      /** The simulator's command that changes it, which wants the new value after it: "alter @r1=". */
      command: string;
      /** It can only be between these. */
      range?: [least: number, most: number];
    };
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

/** A part: by its reference, or (where that isn't unique) by its id and its sheet's path. */
export type PartOf = { reference: string } | { symbol: string; sheet?: string };

/** What a person has chosen of a part's simulation model; what isn't here stays as it is. */
export interface ModelEdit {
  /** `value`: what the part's value says ("10k"), and no model of its own. */
  source?: "value" | "builtin" | "library";
  /** The model, of those in `devices` and `types`. Another one begins with its own parameters. */
  type?: string;
  /** The file, as the project has it, and the model in it. */
  library?: string;
  name?: string;
  /** Parameters, by name, as they are typed ("4.7k", "2*50"); "": the default. */
  params?: Record<string, string>;
  /** Which of the model's pins (its place, from 0) each of the part's is; null: none. */
  pins?: Record<string, number | null>;
  /** The first parameter is the part's value. */
  inValue?: boolean;
  /** Of a raw SPICE element. */
  code?: string;
  ibis?: { pin?: string; model?: string; differential?: boolean };
}

export interface ModelParam {
  name: string;
  label: string;
  /** "": the main ones. */
  group: string;
  kind: "number" | "integer" | "switch" | "text";
  unit: string;
  value: string;
  default: string;
  options?: string[];
  /** The library's model has this, and the part another. */
  library?: string;
  problem?: string;
}

/** A part's simulation model, as KiCad's Simulation Model Editor has it. */
export interface PartModel {
  reference: string;
  value: string;
  source: "value" | "builtin" | "library" | "none";
  /** false: the part is left out of simulations. */
  simulated: boolean;
  /** What kinds of parts there are, and the models of the kind that is chosen: each by a type to choose it with. */
  devices?: { type: string; label: string }[];
  types?: { type: string; label: string }[];
  type?: string;
  device?: string;
  library?: string;
  name?: string;
  /** The models in the library. */
  names?: string[];
  params?: ModelParam[];
  /** The parameter that can be the part's value, and whether it is. */
  primary?: string;
  inValue?: boolean;
  pins: { number: string; name: string; to?: number }[];
  modelPins?: string[];
  /** Each unit of the part has the model for itself, so several of its pins are the same one of the model's. They can't be
   *  chosen here. */
  perUnit?: boolean;
  ibis?: { pins: { number: string; name: string }[]; pin: string; models: string[]; model: string; canDifferential: boolean; differential: boolean };
  /** Its lines in the netlist. */
  code?: string;
  /** The library's own text, where KiCad can't read the model and gives it to the simulator as it is. */
  raw?: string;
  /** The part's fields that are others with this model; null: one that goes. Not there: it can't be saved like this. */
  fields?: Record<string, string | null>;
  /** The symbols that have it: all units of the part. */
  symbols: { symbol: string; sheet: string }[];
  /** The design variant on screen, whose fields those are; "": the design itself. */
  variant: string;
  /** The dialect that the project's model files are written in. */
  compatibility: Circuit["compatibility"];
  problems: Circuit["problems"];
}
