// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a plugin may use of the browser (plans/m18-plugins.md, "Limits"). The same for every plugin, ours too. Memory
// isn't here: no browser lets a page cap a Worker's.

export const LIMITS = {
  /** From its start until it says it's ready, ms. */
  startMs: 10_000,
  /** Working on a call without an answer while nothing of it is on screen, ms. */
  answerMs: 60_000,
  /** Not a sign of life for this long: the person is told, and can stop it, ms. */
  quietMs: 2_000,
  /** Calls of the app at once; those that wait; more are refused. */
  callsAtOnce: 4,
  callsWaiting: 200,
  /** One message, bytes (a text's characters count as two). */
  messageBytes: 32 * 1024 * 1024,
  /** Messages in a second. A plugin that sends more is stopped: the page reads each of them. */
  messagesPerSecond: 5_000,
  /** One request to a host that it may send to, ms. */
  requestMs: 60_000,
  /** Items that it changes; then the person is asked whether it may go on, and again after as many more. */
  itemsChanged: 5_000,
  /** What all layers have over the design, in points of their shapes; then the oldest go. */
  layerPoints: 100_000,
  /** What it finds wrong with the design, at once. */
  findings: 2_000,
  /** The numbers it has given for charts, at once: bytes, and sets of them. */
  numbersBytes: 512 * 1024 * 1024,
  numbers: 1_000,
  /** One text in a panel, characters: a program's whole output is one. */
  textLength: 200_000,
  /** Its panels at once. */
  panels: 8,
  /** Its package: the zip it comes in, and what is in it, bytes and files. */
  zipBytes: 20 * 1024 * 1024,
  packageBytes: 60 * 1024 * 1024,
  packageFiles: 2_000,
  /** The project's files for a Python program that reads them itself: the zip they come in, bytes. */
  projectBytes: 200 * 1024 * 1024,
  /** What it keeps in the browser for a person, bytes (a text's characters count as two). */
  keptBytes: 1024 * 1024,
};
