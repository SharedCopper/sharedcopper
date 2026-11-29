// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What Board Setup's Tuning Profiles, Component Classes and Microvia Stacks pages (board-setup.ts) keep, as the
// project file does (core-harness/src/board_setup.h): KiCad's internal units (nm; delays in attoseconds per mm,
// via delay overrides in attoseconds) and its condition keys.

/** A tuning profile (TUNING_PROFILES), keyed by its name; "order" keeps the list's. */
export interface TuningProfile {
  order: number;
  /** 0 single ended, 1 differential. */
  type: number;
  target_impedance: number;
  frequency: number;
  model_solder_mask: boolean;
  enable_time_domain_tuning: boolean;
  via_prop_delay: number;
  net_chain_bridge_prop_delay: number;
  layer_entries: { signal_layer: string; top_reference_layer: string; bottom_reference_layer: string; width: number; diff_pair_gap: number; delay: number }[];
  via_overrides: { signal_layer_from: string; signal_layer_to: string; via_layer_from: string; via_layer_to: string; delay: number }[];
}

export const newProfile = (order: number): TuningProfile => ({
  order,
  type: 0,
  target_impedance: 50,
  frequency: 1e9,
  model_solder_mask: false,
  enable_time_domain_tuning: false,
  via_prop_delay: 0,
  net_chain_bridge_prop_delay: 0,
  layer_entries: [],
  via_overrides: [],
});

/** A microvia stack preset (VIA_STACK_PRESET), lengths in mm. */
export interface ViaStackPreset {
  name: string;
  start_layer: string;
  end_layer: string;
  staggered: boolean;
  via_size: number;
  via_drill: number;
  use_netclass: boolean;
  filled: boolean;
  capped: boolean;
  pitch: number;
}

/** A component class assignment (COMPONENT_CLASS_SETTINGS): conditions keyed "TYPE", "TYPE-1", ... */
export interface ClassAssignment {
  component_class: string;
  conditions_operator: "ALL" | "ANY";
  conditions: Record<string, { primary?: string; secondary?: string }>;
}

/** PANEL_COMPONENT_CLASS_ASSIGNMENT's conditions, KiCad's menu labels. */
export const CONDITION_TYPES: [string, string, string][] = [
  ["REFERENCE", "Reference", "Add Reference Condition"],
  ["FOOTPRINT", "Footprint", "Add Footprint Condition"],
  ["SIDE", "Side", "Add Side Condition"],
  ["ROTATION", "Rotation", "Add Rotation Condition"],
  ["FOOTPRINT_FIELD", "Footprint field", "Add Footprint Field Value Condition"],
  ["SHEET_NAME", "Sheet name", "Add Sheet Condition"],
  ["CUSTOM", "Custom", "Add Custom Expression Condition"],
];

/** The next free condition key of a type, as saveAssignment() names them. */
export function conditionKey(conditions: Record<string, unknown>, type: string) {
  let key = type;
  for (let n = 1; key in conditions; n++) key = `${type}-${n}`;
  return key;
}
