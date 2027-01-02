// SPDX-License-Identifier: AGPL-3.0-or-later
// The places a link can open (src/places/): the list, the guide's table of them, and which project a link opens.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { RepoList, RepoSummary } from "../../src/account-types";
import type { RepoInfo } from "../../src/repo-urls";
import { choosePage, pageFor, type Lookup } from "../../src/places/choose";
import { PAGES, PLACES, placeOf } from "../../src/places/places";

test("each place has an id of its own that an address can have, and a name", () => {
  const ids = [...PLACES, ...PAGES].map((p) => p.id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const p of [...PLACES, ...PAGES]) {
    expect(p.id).toMatch(/^[A-Za-z0-9]+([./-][A-Za-z0-9]+)*$/);
    expect(p.label).toBeTruthy();
  }
});

test("the guide's places are there", () => {
  const guide = readFileSync(new URL("../../../docs/guide/links.md", import.meta.url), "utf8");
  const named = [...guide.matchAll(/`\/go\/([^`<]+)`/g)].map((m) => m[1]);
  expect(named.length).toBeGreaterThan(20);
  expect(named.filter((id) => !placeOf(id))).toEqual([]);
});

const repo = (path: string, projects: { url: string; board: string | null }[], boards: string[] = []) =>
  ({ path, projects, boards: boards.map((url) => ({ url })) }) as unknown as RepoInfo;
const sch = { view: "sch", edit: true } as const;
const board = { view: "board", edit: true } as const;
const looking = { view: "board", edit: false } as const;

test("the page in a repository where a place can open", () => {
  const two = repo("a/two", [{ url: "/a/two/x", board: null }, { url: "/a/two/y", board: "b" }]);
  expect(pageFor(two, sch)).toBe("/a/two/x");
  expect(pageFor(two, sch, "/a/two/y")).toBe("/a/two/y");
  expect(pageFor(two, board, "/a/two/x")).toBe("/a/two/y");
  const alone = repo("a/alone", [], ["/a/alone"]);
  expect(pageFor(alone, board)).toBe("/a/alone");
  expect(pageFor(alone, sch)).toBeNull();
});

test("the project used last, then the newest of theirs, then the sample", async () => {
  const all = [
    repo("me/old", [{ url: "/me/old", board: "b" }]),
    repo("me/new", [{ url: "/me/new", board: null }]),
    repo("them/seen", [{ url: "/them/seen", board: "b" }]),
    repo("examples/sample", [{ url: "/examples/sample", board: "b" }]),
  ];
  const lookup = (o: Partial<Lookup> = {}): Lookup => ({
    last: null,
    me: { user: { id: "u", name: "U", handle: "me", admin: true }, orgs: [{ slug: "me", role: "owner" }], folders: [], sample: "examples/sample" } as unknown as Lookup["me"],
    repos: async () => ({ scope: "all", repos: all.map((r, i) => ({ path: r.path, createdAt: i }) as RepoSummary) }) as RepoList,
    repo: async (path) => all.find((r) => r.path === path) ?? null,
    ...o,
  });
  expect(await choosePage(sch, lookup({ last: { path: "me/old", url: "/me/old" } }))).toBe("/me/old");
  expect(await choosePage(sch, lookup())).toBe("/me/new");
  expect(await choosePage(board, lookup())).toBe("/me/old");
  // (One that is gone)
  expect(await choosePage(board, lookup({ last: { path: "me/gone", url: "/me/gone" } }))).toBe("/me/old");
  // (One that they can only see is for looking, not for editing, unless it's all they have)
  const seen = { path: "them/seen", url: "/them/seen" };
  expect(await choosePage(looking, lookup({ last: seen }))).toBe("/them/seen");
  expect(await choosePage(board, lookup({ last: seen }))).toBe("/me/old");
  const nobody = { ...lookup().me, user: null, orgs: [] };
  expect(await choosePage(board, lookup({ last: seen, me: nobody }))).toBe("/them/seen");
  expect(await choosePage(board, lookup({ me: nobody }))).toBe("/examples/sample");
  expect(await choosePage(board, lookup({ me: { ...nobody, sample: null } }))).toBeNull();
});
