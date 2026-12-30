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
 * "pins": [{"number", "node", "current"?}]}], "problems": [{"severity", "text"}]}. "current" is what the pin's current is
 * called: "I(R1)".
 */
std::string SchSimulationCircuit( int aSch, const std::string& aOptionsJson );
} // namespace SHAREDCOPPER

#endif
