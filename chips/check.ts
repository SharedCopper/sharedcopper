// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A chip module that somebody added to their project: a file in "chips/" of its repository with the module's data as
// JSON. It is somebody else's data wherever it is read, in the app and on the server, so all of it is checked each time:
// only what the format has, of a size the planner can work with, with names that fit where they go (the symbol's field,
// the C header) and patterns that are quick to match whatever they are matched with.

import { plainText } from './field.ts';
import { type Chip, instanceOf, literal, problems } from './format.ts';
import { volts } from './options.ts';

export const MODULES_DIR = 'chips/';
/** (Our largest, the ESP32-P4, is a file of 984 KB) */
export const MODULE_BYTES = 1024 * 1024;
/** A project has at most this many; more are not read. */
export const MODULES_MOST = 50;
const FORMAT = 'sharedcopper-chip';

/** A file in a project's "chips/", as the server gives it. */
export interface ModuleFile {
  path: string;
  /** What is in it; null if that is more than MODULE_BYTES. */
  text: string | null;
  /** Another content has another. */
  version: string;
}

/** A module of a project, or why it can't be used. */
export type OwnModule = { path: string; chip: Chip } | { path: string; problems: string[] };

/** So many problems are enough to go on with. */
const MOST_PROBLEMS = 20;
class Enough extends Error {}

type Check = (v: unknown, at: string, say: (problem: string) => void) => void;
type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
/** What every object has: {}.constructor is there without anyone having said it. */
const INHERITED = new Set(Object.getOwnPropertyNames(Object.prototype));

/** Control characters, and those that turn the text around them. */
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/;
const text =
  (most: number, fits: (s: string) => boolean = () => true, what = ''): Check =>
  (v, at, say) => {
    if (typeof v !== 'string') say(`${at} must be a string`);
    else if (v.length > most) say(`${at} is longer than ${most} characters`);
    else if (HIDDEN.test(v)) say(`${at} has a hidden or control character, such as a tab or a line break`);
    else if (!fits(v)) say(`${at}: "${v}" ${what}`);
  };
/** A word that things are looked up by. @a key: the part of it that is. */
const word =
  (most: number, fits: (s: string) => boolean, rule: string, key = (s: string) => s): Check =>
  (v, at, say) =>
    typeof v === 'string' && INHERITED.has(key(v)) ? say(`${at}: "${v.slice(0, 40)}" is a word that JavaScript keeps for itself`) : text(most, fits, rule)(v, at, say);
const name = (re: RegExp, rule: string, most = 40): Check => word(most, s => re.test(s), rule);
/** A name in the words of people, which the symbol's field has too: nothing that means something there. */
const label = word(40, s => s !== '' && plainText(s) === s, 'can\'t be empty, have spaces around it or two in a row, or use , ; : | ( ) " \\ $ { } ~');
const sentence = text(300);
const either = new Intl.ListFormat('en-US', { type: 'disjunction' });
const oneOf = (...of: string[]): Check => (v, at, say) => of.includes(v as string) || say(`${at} must be ${either.format(of.map(o => `"${o}"`))}`);

const list =
  (check: Check, most: number, least = 0): Check =>
  (v, at, say) => {
    if (!Array.isArray(v)) say(`${at} must be a list`);
    else if (v.length > most) say(`${at} has more than ${most}`);
    else if (v.length < least) say(`${at} is empty`);
    else v.forEach((x, i) => check(x, `${at}[${i}]`, say));
  };
const record =
  (key: Check, value: Check, most: number): Check =>
  (v, at, say) => {
    if (!isObject(v)) return say(`${at} must be an object`);
    const all = Object.entries(v);
    if (all.length > most) return say(`${at} has more than ${most}`);
    for (const [k, x] of all) {
      key(k, `a name in ${at}`, say);
      value(x, `${at}.${k}`, say);
    }
  };
/** Exactly these; a name that ends in "?" may be left out. */
const object = (shape: Record<string, Check>): Check => {
  const known = new Map(Object.entries(shape).map(([k, check]) => [k.replace('?', ''), { check, may: k.endsWith('?') }]));
  return (v, at, say) => {
    if (!isObject(v)) return say(`${at} must be an object`);
    for (const k of Object.keys(v)) if (!known.has(k)) say(`${at} can't have "${k.slice(0, 40)}"`);
    for (const [k, { check, may }] of known) {
      if (Object.hasOwn(v, k)) check(v[k], `${at}.${k}`, say);
      else if (!may) say(`${at} has no "${k}"`);
    }
  };
};

const pad = name(/^[A-Za-z0-9][A-Za-z0-9_.+-]*$/, 'must be a pad name (a letter or digit, then letters, digits, and _ . + -)');
const pads = text(400, s => s !== '' && s.split(' ').every(p => /^[A-Za-z0-9][A-Za-z0-9_.+-]*$/.test(p) && !INHERITED.has(p)), 'must be one pad name, or several with one space between them');
/** (Its instance is a name as well) */
const fn = word(40, s => s !== '', 'is empty', instanceOf);
/** A `#` beside a digit or another could be read in many ways, and a long name would take for ever. */
const pattern = text(300, s => s.split(' ').every(p => /^(?:[A-Za-z0-9_+-]|#(?![\d#]))+$/.test(p)), 'is not a pattern (letters, digits, _ + -, and # for a number, which no digit or other # may follow, with one space for "or")');
const part = text(40, s => /^[A-Za-z0-9_*?.+/-]+$/.test(s) && s.split('*').length <= 4 && s.replace(/[*?]/g, '').length >= 3, 'must be a part number: letters, digits, and _ . + / -, at least 3 of them, with ? for any one character and at most 3 * for any text');
const takes = record(word(60, s => s !== '', 'is empty'), text(60), 20);
const instance = name(/^[A-Za-z0-9_]+$/, 'must be a peripheral (letters, digits, and _)');
const voltage = text(10, s => /^\d+(\.\d+)? V$/.test(s) && volts(s) === s, 'must be a voltage such as "3.3 V"');
const level = oneOf('low', 'high');

const CHIP = object({
  name: text(40, s => /^[A-Za-z0-9][A-Za-z0-9 ._/+-]*$/.test(s), 'must start with a letter or digit, and have only letters, digits, spaces, and . _ / + -'),
  maker: text(60, s => s !== '', 'is empty'),
  sources: list(
    object({ title: sentence, revision: sentence, url: text(500, s => /^https:\/\/[^\s"<>]+$/.test(s), 'must be an https:// address') }),
    20,
  ),
  packages: list(
    object({
      name: text(60, s => s !== '', 'is empty'),
      parts: list(part, 100, 1),
      pins: record(name(/^[A-Za-z0-9_-]+$/, 'must be a pin number (letters, digits, and _ -)', 10), pads, 2500),
      'taken?': record(pad, sentence, 200),
      'avoid?': record(pad, sentence, 1000),
      'config?': list(label, 20),
      'banks?': record(label, label, 50),
    }),
    100,
    1,
  ),
  pads: record(
    pad,
    object({
      functions: list(
        object({
          name: fn,
          'set?': text(100),
          'takes?': takes,
          'avoid?': sentence,
          'ways?': list(object({ set: text(100), takes, 'with?': text(60) }), 20, 1),
          'with?': text(60),
          'voltage?': voltage,
        }),
        250,
      ),
      'avoid?': sentence,
      'startup?': object({
        'idle?': oneOf('pulled up', 'pulled down', 'driven'),
        'low?': sentence,
        'high?': sentence,
        'needs?': level,
        'unless?': label,
        'glitch?': oneOf('low', 'high', 'both'),
      }),
      'bank?': label,
      'config?': label,
    }),
    2500,
  ),
  kinds: record(label, record(name(/^[A-Za-z0-9_+-]+$/, 'must be a signal name (letters, digits, and _ + -)', 20), pattern, 100), 100),
  'shared?': record(pattern, oneOf('', 'frequency', 'voltage'), 50),
  'same?': record(instance, instance, 100),
  'rows?': record(pattern, list(pad, 1000), 50),
  'features?': record(label, takes, 50),
  'config?': record(label, (v, at, say) => object({ how: sentence, 'permanent?': (x, p, s) => x === true || s(`${p} must be true or left out`) })(v, at, say), 50),
});
/** All functions of a chip together: the planner looks at each of them. */
const MOST_FUNCTIONS = 12_000;

/** What is wrong with a module's data (what it exported, or `chip` in a file), for its author; [] if it can be used. */
export function wrongWith(value: unknown): string[] {
  const out: string[] = [];
  const say = (problem: string) => {
    out.push(problem);
    if (out.length >= MOST_PROBLEMS) throw new Enough();
  };
  try {
    CHIP(value, 'chip', say);
    if (out.length) return out;
    const chip = value as Chip;
    const all = Object.values(chip.pads).reduce((n, p) => n + p.functions.length, 0);
    if (all > MOST_FUNCTIONS) say(`chip has ${all} functions, more than ${MOST_FUNCTIONS}`);
    for (const pkg of chip.packages) {
      const on = Object.values(pkg.pins).flatMap(p => p.split(' '));
      const twice = on.find((p, i) => on.indexOf(p) !== i);
      if (twice) say(`${pkg.name}: pad "${twice}" is on two pins`);
    }
    problems(chip).forEach(say);
  } catch (e) {
    if (!(e instanceof Enough)) throw e;
  }
  return out;
}

/** The module in a file of "chips/". Null: it is some other file. */
export function readModule({ path, text: content }: Pick<ModuleFile, 'path' | 'text'>): OwnModule | null {
  if (content === null) return { path, problems: [`It is larger than ${MODULE_BYTES / 1024 / 1024} MB.`] };
  let file: unknown;
  try {
    file = JSON.parse(content);
  } catch {
    // (What was meant to be one, perhaps with a merge's marks in it)
    return content.includes(`"${FORMAT}"`) ? { path, problems: ['It is not valid JSON.'] } : null;
  }
  if (!isObject(file) || file.format !== FORMAT) return null;
  if (file.version !== 1) return { path, problems: [Number(file.version) > 1 ? 'It is for a newer version of SharedCopper.' : 'Its "version" must be 1.'] };
  const wrong = wrongWith(file.chip);
  return wrong.length ? { path, problems: wrong } : { path, chip: file.chip as Chip };
}

/** The file that a chip's module is kept in, and its text. */
export function writeModule(chip: Chip): { path: string; text: string } {
  const file = chip.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '');
  return { path: `${MODULES_DIR}${file}.json`, text: `${JSON.stringify({ format: FORMAT, version: 1, chip }, null, 1)}\n` };
}

/** The parts of a design, by value and KiCad symbol, that a module is for. */
export const isFor = (chip: Chip, part: { value: string; symbol: string }): boolean =>
  chip.packages.some(pkg => pkg.parts.some(p => literal(p, part.value) >= 0 || literal(p, part.symbol) >= 0));
