# Docs rewrite (Gemini 4 Neon)

## Goal

User (2026-12-10): "have neon rewrite the readme/docs". Gemini 4 Neon rewrites the public-facing docs for
readability; Claude checks every fact, link, and anchor survives, then commits and pushes.

## Decisions already made

- Scope: `README.md`, `docs/deploy.md`, `docs/build/README.md`. The milestone results (`docs/build/*-results.md`),
  research, design notes, and `docs/upstream/` are dated records, not rewritten.
- Neon writes in its own worktree and commits there; Claude reviews the diff and brings it onto `master`.

## Must survive

- Every fact, setting, default, command, and link.
- Anchors linked from elsewhere: `deploy.md#mcad-sync-solidworks-and-other-idx-tools`,
  `#organizations-and-uploads`, `#mirrors-github-or-another-git-host-b3c`,
  `#data-dirs-from-before-the-repo-model`, `#autoroute`. Section names quoted in code: "Mirrors" and
  "Importing ..." (`server/src/git-mirror.ts`, `server/src/main.ts`, `scripts/project/flow-test.ts`).
- The README's licensing and AGPL section 13 text, and the KiCad trademark note.

## Progress

- [x] Neon rewrite (worktree commit `a4cf894`)
- [x] Claude review: scripted diff of links, code spans, code-block lines, env vars, numbers, and URLs, plus
      anchor resolution across every tracked `.md`: nothing lost, no broken anchors; flagged items read by hand
- [x] Commit and push

## Findings

- Neon kept facts well: every flagged "missing" item was reworded or moved, not dropped (e.g. `422`, exit `3`,
  `404s` became "returns `404`").
- `origin/master` changed the same files while Neon worked (`4546410` dropped the old name, `acffd2e` the coarser
  STL); resolved by keeping Neon's text and re-applying those three edits by hand.
