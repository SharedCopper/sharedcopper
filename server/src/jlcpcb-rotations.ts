// SPDX-License-Identifier: Apache-2.0
//
// How far JLCPCB's own drawings of parts are turned from KiCad's footprints, by the footprint's name, in degrees: the first
// pattern that matches counts.
//
// From Fabrication Toolkit (https://github.com/bennymeg/Fabrication-Toolkit, plugins/transformations.csv),
// Copyright 2022 Benny Megidish, under the Apache License 2.0 (http://www.apache.org/licenses/LICENSE-2.0). Changed: rows
// that an earlier one covers are left out, and so are the offsets, which are all 0.

export const JLCPCB_ROTATIONS: [RegExp, number][] = [
  [/^Bosch_LGA-/, 90],
  [/^CP_EIA-/, 180],
  [/^CP_Elec_/, 180],
  [/^C_Elec_/, 180],
  [/^DFN-/, 270],
  [/^D_SOT-23/, 180],
  [/^HTSSOP-/, 270],
  [/^JST_GH_SM/, 180],
  [/^JST_PH_S/, 180],
  [/^LQFP-/, 270],
  [/^MSOP-/, 270],
  [/^PowerPAK_SO-8_Single/, 270],
  [/^QFN-/, 90],
  [/^R_Array_Concave_/, 90],
  [/^R_Array_Convex_/, 90],
  [/^SC-74-6/, 180],
  [/^SOIC-/, 270],
  [/^SOIC127P798X216-8N/, -90],
  [/^SOP-(?!18_)/, 270],
  [/^SOT-143/, 180],
  [/^SOT-223/, 180],
  [/^SOT-23/, 180],
  [/^SOT-353/, 180],
  [/^SOT-363/, 180],
  [/^SOT-89/, 180],
  [/^SSOP-/, 270],
  [/^SW_SPST_B3/, 90],
  [/^TDSON-8-1/, 270],
  [/^TO-277/, 90],
  [/^TQFP-/, 270],
  [/^TSOT-23/, 180],
  [/^TSSOP-/, 270],
  [/^UDFN-10/, 270],
  [/^USON-10/, 270],
  [/^VSON-8_/, 270],
  [/^VSSOP-10_-/, 270],
  [/^VSSOP-8_/, 180],
  [/^qfn-/, 90],
];
