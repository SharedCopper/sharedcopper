// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, test } from "bun:test";
import { gitAddress } from "../../src/git-address";

test("a repository's address, from what people have at hand", () => {
  for (const [text, url, branch] of [
    ["https://github.com/owner/name", "https://github.com/owner/name"],
    ["  https://github.com/owner/name/ ", "https://github.com/owner/name"],
    ["https://github.com/owner/name.git", "https://github.com/owner/name.git"],
    ["github.com/owner/name", "https://github.com/owner/name"],
    ["git@github.com:owner/name.git", "https://github.com/owner/name.git"],
    ["ssh://git@codeberg.org/owner/name.git", "https://codeberg.org/owner/name.git"],
    ["ssh://git@example.com:2222/owner/name.git", "https://example.com/owner/name.git"],
    ["https://github.com/owner/name/tree/next/hardware?x=1#readme", "https://github.com/owner/name", "next"],
    ["https://github.com/owner/name/blob/main/lamp.kicad_pcb", "https://github.com/owner/name", "main"],
    ["https://gitlab.com/group/sub/name/-/tree/dev?ref_type=heads", "https://gitlab.com/group/sub/name", "dev"],
    ["https://codeberg.org/owner/name/src/branch/next/pcb", "https://codeberg.org/owner/name", "next"],
    ["https://example.com:8443/git/name", "https://example.com:8443/git/name"],
    ["http://example.com/a/b", "http://example.com/a/b"],
    ["my lamp", "my lamp"],
    ["", ""],
  ] as const)
    expect(gitAddress(text), text).toEqual(branch ? { url, branch } : { url });
});

test("a name and password in the address stay, for the server to refuse", () => {
  expect(gitAddress("https://me:secret@example.com/a/b").url).toBe("https://me:secret@example.com/a/b");
});
