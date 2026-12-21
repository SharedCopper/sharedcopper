// SPDX-License-Identifier: AGPL-3.0-or-later

/** A shortcut as this platform shows it: Ctrl is Cmd on a Mac (the page reads either). */
export function shownKey(key: string) {
  return /Mac|iPhone|iPad/.test(navigator.platform) ? key.replace("Ctrl+", "Cmd+") : key;
}
