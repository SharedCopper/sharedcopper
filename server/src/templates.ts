// SPDX-License-Identifier: AGPL-3.0-or-later
// KiCad's project templates, as scripts/templates/bundle.mjs bundles them: a new project can start from one
// (POST /api/projects with a JSON body's `template`, main.ts; the New repository page). The files are a template's own,
// renamed as KiCad renames them (upstream/kicad/kicad/project_template.cpp, PROJECT_TEMPLATE::CreateProject).

import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export interface Template {
  id: string;
  title: string;
  description: string;
  /** Who made it, a line each. */
  credits: string[];
  /** Its picture's file name, under images/. */
  image: string | null;
}

/** One of KiCad's drawing sheets (Page Settings offers them). */
export interface TemplateSheet {
  /** Its file name, under sheets/. */
  file: string;
  title: string;
  /** What it's listed under, or null. */
  group: string | null;
  /** The paper it's drawn for, when it's for one. */
  paper?: { type: string; portrait: boolean };
}

export interface TemplateIndex {
  version: string;
  source: string;
  license: string;
  templates: Template[];
  sheets: TemplateSheet[];
}

/** A path in a project made from a template, whose project file is <@a from>.kicad_pro, for a project named @a to. */
export function renamed(path: string, from: string, to: string): string {
  const slash = path.lastIndexOf("/") + 1;
  // (KiCad renames folders named after the project, or starting with its name and a hyphen)
  const dir = `/${path.slice(0, slash)}`.replaceAll(`/${from}/`, () => `/${to}/`).replaceAll(`/${from}-`, () => `/${to}-`).slice(1);
  const file = path.slice(slash);
  const dot = file.lastIndexOf(".");
  const stem = dot > 0 ? file.slice(0, dot) : file;
  const ext = dot > 0 ? file.slice(dot + 1) : "";
  // Drawing sheets are often shared, and a library that changed its name would break the tables and links to it
  const keeps = ext === "kicad_wks" || (/^(lib|dcm)$/.test(ext) && !/-(cache|rescue)$/.test(stem)) || path.slice(0, slash).endsWith(".pretty/");
  return dir + (keeps ? stem : stem.replaceAll(from, () => to)) + (dot > 0 ? `.${ext}` : "");
}

export class Templates {
  /** The bundle's version directory (index.json, projects/, images/). */
  readonly dir: string;
  readonly index: TemplateIndex;

  constructor(dir: string) {
    this.dir = dir;
    const file = join(dir, "index.json");
    if (!existsSync(file)) throw new Error(`${dir} has no index.json: it isn't a templates bundle (scripts/templates/fetch.sh)`);
    this.index = JSON.parse(readFileSync(file, "utf8")) as TemplateIndex;
  }

  find(id: unknown): Template | undefined {
    return this.index.templates.find((t) => t.id === id);
  }

  /** The files of a new project named @a name (projectName) from @a template, by path, as an upload gives them. */
  async files(template: Template, name: string): Promise<Map<string, Uint8Array>> {
    const { files } = JSON.parse(await readFile(join(this.dir, "projects", `${template.id}.json`), "utf8")) as { files: Record<string, string> };
    const pro = Object.keys(files).find((f) => /^[^/]+\.kicad_pro$/.test(f));
    if (!pro) throw new Error(`the template ${template.id} has no project file`);
    const from = pro.slice(0, -".kicad_pro".length);
    return new Map(Object.entries(files).map(([path, data]) => [renamed(path, from, name), Buffer.from(data, "base64")]));
  }
}
