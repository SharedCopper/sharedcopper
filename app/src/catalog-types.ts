// SPDX-License-Identifier: AGPL-3.0-or-later
//
// What the server says of KiCad's catalog (server/src/catalog.ts).

/** A package: a color theme, a library, or a plugin, in the version that this KiCad takes. */
export interface CatalogPackage {
  identifier: string;
  name: string;
  description: string;
  author: string;
  license: string;
  /** Its page, at https. */
  url?: string;
  version: string;
  sha256: string;
  /** The zip's size, in bytes. */
  bytes: number;
}
