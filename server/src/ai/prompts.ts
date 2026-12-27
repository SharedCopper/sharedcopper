// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The assistant's instructions: each feature's own (agent.ts), or the operator's in their place. AI_PROMPTS_DIR is a
// directory with one Markdown file per feature, named by its id (design-review.md), whose whole text is the feature's
// system prompt. The server doesn't start with one missing, empty, or for no feature it has: a prompt that silently
// isn't used is worse than no server. What the files say is never logged or sent to a page.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DESIGN_REVIEW, type AiFeature } from "./agent.ts";

export interface AiFeatures {
  designReview: AiFeature;
}

const BUILT_IN: AiFeatures = { designReview: DESIGN_REVIEW };

/** The assistant's features, with the instructions in @a dir (AI_PROMPTS_DIR), or their own for null. */
export function aiFeatures(dir: string | null): AiFeatures {
  if (!dir) return BUILT_IN;
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".md"));
  } catch (e) {
    throw new Error(`AI_PROMPTS_DIR ${dir}: ${(e as Error).message}`);
  }
  const wanted = Object.values(BUILT_IN).map((f: AiFeature) => `${f.id}.md`);
  const extra = files.filter((f) => !wanted.includes(f));
  if (extra.length) throw new Error(`AI_PROMPTS_DIR ${dir}: no feature for ${extra.join(", ")} (it takes ${wanted.join(", ")})`);
  const own = (f: AiFeature): AiFeature => {
    if (!files.includes(`${f.id}.md`)) throw new Error(`AI_PROMPTS_DIR ${dir} has no ${f.id}.md`);
    const system = readFileSync(join(dir, `${f.id}.md`), "utf8").replace(/\r\n/g, "\n").trim();
    if (!system) throw new Error(`AI_PROMPTS_DIR ${dir}: ${f.id}.md is empty`);
    return { ...f, system };
  };
  return { designReview: own(BUILT_IN.designReview) };
}
