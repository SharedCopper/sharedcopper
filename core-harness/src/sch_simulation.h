/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * SharedCopper: the open schematic's circuit for a simulator (plans/m15-simulator.md): KiCad's own SPICE netlist, as its
 * simulator window makes it (SPICE_CIRCUIT_MODEL), with the model files that it includes and what its nodes and currents
 * are on the sheets. The simulator itself isn't in the core.
 */

#ifndef SHAREDCOPPER_SCH_SIMULATION_H
#define SHAREDCOPPER_SCH_SIMULATION_H

#include <string>

class SCHEMATIC;

namespace SHAREDCOPPER
{
/**
 * @a aOptionsJson: {"command"?: the analysis (default: the sheets' own), "voltages"?, "currents"?, "power"?, "events"?:
 * what to save of everything (default true), "absent"?: [paths] that the caller doesn't have}.
 *
 * {"ok": true, "wants": [{"path", "name"}]}: these files are named, and aren't in the virtual filesystem. The caller puts
 * them at "path" and asks again, or names them "absent". "name": their path in the project, or the name of a file beside
 * KiCad's symbol libraries ("library": true).
 *
 * {"ok": true, "netlist", "directory" (the project's, which a relative path in a model is from), "files": {path: text},
 * "command" (the sheets' own simulation commands, a line each), "compatibility" (KiCad's setting: "user", "ngspice",
 * "pspice", "ltspice", "ltpspice", or "hspice"), "workbook" (its file in the project, or ""),
 * "nets": [{"name" (KiCad's), "node"}], "items": [{"reference", "name" (the device in the netlist), "type",
 * "pins": [{"number", "node", "position"?, "current"?}], "tuner"?: {"param", "label", "unit", "value", "command", "range"?}}],
 * "places": [{"sheet", "at", "net" | "reference" and "pin"}], "problems": [{"severity", "text"}]}. "current" is what the
 * pin's current is called: "I(R1)". "tuner": the value that KiCad's tuner changes, and the simulator's command to change
 * it, which wants the new value after it ("alter @r1="); "range": where it can only be between two numbers.
 */
std::string SchSimulationCircuit( int aSch, const std::string& aOptionsJson );

/**
 * A part's simulation model, as KiCad's Simulation Model Editor has it, with what a person has chosen there: nothing is
 * changed, and the reply says what the symbol's fields would be. (sch_simulation_model.cpp; circuit.ts has the types.)
 *
 * @a aRequestJson: {"reference" | "symbol", "sheet"?, "absent"?: as above, "edit"?: {"source"?: "value" (what its value
 * says, with no model of its own), "builtin", or "library", "type"?, "library"?, "name"?, "params"?: {name: text},
 * "pins"?: {number: the model pin's place or null}, "inValue"?, "code"?: of a raw SPICE element, "ibis"?: {"pin"?,
 * "model"?, "differential"?}}}.
 *
 * {"ok": true, "wants"} as above, or the model: what is chosen now and what else there is ("devices", "types", "names",
 * "params", "pins", "modelPins"), its SPICE code, "compatibility", and "fields": {name: text, or null for one that goes}.
 */
std::string SchSimulationModel( int aSch, const std::string& aRequestJson );

/// The dialect that the project's models are written in, as "compatibility" above has it.
const char* SchSimulationCompatibility( const SCHEMATIC& aSch );

/// What the simulator takes @a aText for, a number as KiCad reads it ("4.7k") or as SPICE does ("1UF"); NaN: it isn't one.
double SimulatedNumber( const std::string& aText );
} // namespace SHAREDCOPPER

#endif
