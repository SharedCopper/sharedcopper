// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What a project's thumbnail shows in the lists (server/src/thumbnails.ts, plans/project-thumbnails.md): the
// project's choice (its repo's settings) and each viewer's own for every list (/settings).

export const THUMBNAIL_KINDS = ["auto", "iso-front", "iso-back", "pcb-top", "pcb-bottom", "schematic-part", "schematic-sheet", "image"] as const;
export type ThumbnailKind = (typeof THUMBNAIL_KINDS)[number];

/** The kinds a viewer may pick for every list (an uploaded image is a project's own). */
export const PERSONAL_KINDS = ["iso-front", "iso-back", "pcb-top", "pcb-bottom", "schematic-part", "schematic-sheet"] as const satisfies readonly ThumbnailKind[];
export type PersonalKind = (typeof PERSONAL_KINDS)[number];
export const isPersonalKind = (k: unknown): k is PersonalKind => typeof k === "string" && (PERSONAL_KINDS as readonly string[]).includes(k);

export const isThumbnailKind = (k: unknown): k is ThumbnailKind => typeof k === "string" && (THUMBNAIL_KINDS as readonly string[]).includes(k);

export const THUMBNAIL_LABELS: Record<ThumbnailKind, string> = {
  auto: "Automatic",
  "iso-front": "3D front",
  "iso-back": "3D back",
  "pcb-top": "PCB top",
  "pcb-bottom": "PCB bottom",
  "schematic-part": "Main part",
  "schematic-sheet": "Root sheet",
  image: "Uploaded image",
};

export const THUMBNAIL_HINTS: Record<ThumbnailKind, string> = {
  auto: "The 3D front view when there's a PCB; otherwise the root sheet around its part with the most pins.",
  "iso-front": "The PCB in 3D from above the front, with its parts.",
  "iso-back": "The PCB in 3D from below the back, with its parts.",
  "pcb-top": "The PCB's front copper, solder mask, and silkscreen, flat.",
  "pcb-bottom": "The PCB's back, flat, seen from behind.",
  "schematic-part": "The root sheet, around its part with the most pins.",
  "schematic-sheet": "The whole root sheet.",
  image: "An image you upload (PNG, JPEG, or WebP).",
};

/** Thumbnails' pixel size (4:3). */
export const THUMBNAIL_WIDTH = 480;
export const THUMBNAIL_HEIGHT = 360;

/** The image types an uploaded thumbnail may have. */
export const THUMBNAIL_IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
/** The largest uploaded thumbnail. */
export const THUMBNAIL_IMAGE_MAX_BYTES = 2_000_000;

/** GET /api/projects/<id>/thumbnail/settings */
export interface ThumbnailSettings {
  kind: ThumbnailKind;
  /** An uploaded image is there (shown when kind is "image"). */
  image: boolean;
  /** The project has a PCB (the PCB kinds fall back to "auto" without one). */
  board: boolean;
}
