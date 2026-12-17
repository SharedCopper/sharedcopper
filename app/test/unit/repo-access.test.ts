// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, test } from "bun:test";
import type { Me, RepoSummary } from "../../src/account-types";
import { canManageRepo } from "../../src/pages/repo-list";

const baseRepo = (overrides: Partial<RepoSummary> = {}): RepoSummary => ({
  id: "r1",
  org: "acme",
  folder: "",
  slug: "controller",
  path: "acme/controller",
  name: "Controller",
  description: null,
  visibility: "private",
  public: false,
  url: "/acme/controller",
  createdAt: 0,
  thumbnail: null,
  ...overrides,
});

const baseMe = (overrides: Partial<Me> = {}): Me => ({
  user: { id: "u1", name: "Alice", handle: "alice", admin: false },
  orgs: [],
  folders: [],
  invitations: [],
  publicRepos: true,
  terms: false,
  termsAccepted: null,
  ...overrides,
});

describe("canManageRepo", () => {
  test("denies signed-out users and null me", () => {
    expect(canManageRepo(null, baseRepo())).toBe(false);
    expect(canManageRepo(baseMe({ user: null }), baseRepo())).toBe(false);
  });

  test("allows server admins on any repo", () => {
    const admin = baseMe({ user: { id: "a1", name: "Admin", handle: "admin", admin: true } });
    expect(canManageRepo(admin, baseRepo())).toBe(true);
    expect(canManageRepo(admin, baseRepo({ org: "other", folder: "deep/nested" }))).toBe(true);
  });

  test("allows org owners but not org editors or viewers", () => {
    const owner = baseMe({
      orgs: [{ id: "o1", slug: "acme", name: "Acme", personal: false, role: "owner", allowPublicRepos: false, defaultVisibility: "private" }],
    });
    const editor = baseMe({
      orgs: [{ id: "o1", slug: "acme", name: "Acme", personal: false, role: "editor", allowPublicRepos: false, defaultVisibility: "private" }],
    });
    const viewer = baseMe({
      orgs: [{ id: "o1", slug: "acme", name: "Acme", personal: false, role: "viewer", allowPublicRepos: false, defaultVisibility: "private" }],
    });
    expect(canManageRepo(owner, baseRepo())).toBe(true);
    expect(canManageRepo(owner, baseRepo({ folder: "sub/dir" }))).toBe(true);
    expect(canManageRepo(editor, baseRepo())).toBe(false);
    expect(canManageRepo(viewer, baseRepo())).toBe(false);
  });

  test("allows folder owners for exact and nested folder paths without prefix leaks", () => {
    const folderOwner = baseMe({
      folders: [{ id: "f1", org: "acme", orgName: "Acme", path: "customer", name: "Customer", role: "owner", url: "/acme/customer" }],
    });
    expect(canManageRepo(folderOwner, baseRepo({ folder: "customer" }))).toBe(true);
    expect(canManageRepo(folderOwner, baseRepo({ folder: "customer/rev-b" }))).toBe(true);
    expect(canManageRepo(folderOwner, baseRepo({ folder: "customer-other" }))).toBe(false);
    expect(canManageRepo(folderOwner, baseRepo({ folder: "" }))).toBe(false);
    expect(canManageRepo(folderOwner, baseRepo({ org: "other", folder: "customer" }))).toBe(false);
  });
});
