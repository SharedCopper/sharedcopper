// SPDX-License-Identifier: AGPL-3.0-or-later
// docs/guide/*.md, as guide-plugin.ts renders them.
declare module "*.md" {
  const page: import("./types").GuidePage;
  export default page;
}
