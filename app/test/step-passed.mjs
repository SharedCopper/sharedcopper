// SPDX-License-Identifier: AGPL-3.0-or-later

/**
 * Did a browser test's step @a s pass? What it checks is in `ok`, and `converged` (are the copies the same?) where it has
 * one. A check that came out undefined or null (`a && a.x === 1` with nothing found) failed; a step without one only tells.
 */
export const passed = (s) => (!("ok" in s) || !!s.ok) && s.converged !== false;
