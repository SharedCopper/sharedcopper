// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a person picks on the sheets for a plugin (sharedcopper.plugin.v1's "pick.start"). The app reads these types too.

/** A place on a sheet that was picked: a net (a wire, a label, or a power symbol), a part, or one of a part's pins. */
export interface Picked {
  /** The sheet's path. */
  sheet: string;
  /** The net, or the one that the pin is on. */
  net?: string;
  reference?: string;
  /** The pin's number. */
  pin?: string;
}

/** What a click there does, in a word or two, for beside the pointer. */
export interface PickName {
  text: string;
  /** It is picked already: a click takes it back. */
  on?: boolean;
}

export interface PickOptions {
  /** What there is to pick, for the bar under the sheet: "Click a wire for its voltage". */
  hint: string;
  /** What a click there would do; null: nothing. */
  name(place: Picked): PickName | null;
  onPick(place: Picked): void;
  /** The person ended it. */
  onEnd?(): void;
}
