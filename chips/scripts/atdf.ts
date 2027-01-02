// SPDX-License-Identifier: AGPL-3.0-or-later
//
// Reads Microchip's device packs (Apache-2.0) and writes the tables made from them: for microchip-table.ts (SAM) and
// avr-table.ts. The packs are at https://packs.download.microchip.com/ (a .atpack is a zip), each unpacked in a folder
// named <name>_DFP.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Head, order, type Pads } from './table.ts';

type Attrs = Record<string, string>;
const attrs = (tag: string): Attrs => Object.fromEntries([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, k, v]) => [k, v]));
/** The elements of a name, with their attributes and what is inside. (None of these is inside another of its name.) */
export const elements = (xml: string, name: string): Attrs[] =>
  [...xml.matchAll(new RegExp(`<${name}(\\s[^>]*?)?(?:/>|>(.*?)</${name}>)`, 'gs'))].map(([, tag, body]) => ({
    ...attrs(tag ?? ''),
    body: body ?? '',
  }));

/** A pack's name and version, and its device files. */
export function openPack(packs: string, name: string): { pack: string; files: string[] } {
  const dir = join(packs, name);
  const pdsc = readdirSync(dir).find(f => f.endsWith('.pdsc'));
  const version = pdsc && /<release [^>]*version="([^"]*)"/.exec(readFileSync(join(dir, pdsc), 'utf8'))?.[1];
  if (!version || !existsSync(join(dir, 'LICENSE.txt'))) throw new Error(`${dir}: no version or license`);
  return {
    pack: `${name} ${version}`,
    files: readdirSync(dir).filter(f => f.endsWith('.atdf')).sort(order).map(f => join(dir, f)),
  };
}

/** The pinouts of a device file, added to those of the family: "1:PA00 2:PA01". Returns the pads they have. */
export function readPinouts(file: string, xml: string, pad: RegExp, pinouts: Map<string, string>): Pads {
  const pads: Pads = new Map();
  for (const pinout of elements(xml, 'pinout')) {
    const pins = elements(pinout.body, 'pin').filter(p => pad.test(p.pad));
    for (const { pad } of pins) pads.set(pad, new Map());
    const text = pins.map(p => `${p.position}:${p.pad}`).sort(order).join(' ');
    if (pinouts.has(pinout.name) && pinouts.get(pinout.name) !== text) throw new Error(`${file}: ${pinout.name} differs`);
    pinouts.set(pinout.name, text);
  }
  return pads;
}
/** Several names for the same pins: the first one. */
export const samePinout = (pinouts: Map<string, string>, name: string) =>
  [...pinouts].find(([, pins]) => pins === pinouts.get(name))![0];

/** The script that makes the tables, and where it has the functions from if not from the packs. */
type Script = string | { name: string; functions: string };

/** What their files start with. */
export const microchip = (script: Script): Head => pack => `// Made by chips/scripts/${typeof script === 'string' ? script : script.name} from Microchip's device packs (${pack}):
// https://packs.download.microchip.com/${typeof script === 'string' ? '' : `\n// What each pin does is from ${script.functions}.`}
//
// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Microchip Technology Inc. The license is in chips/licenses/Microchip_packs.txt.
`;
