# SharedCopper for SOLIDWORKS

A SOLIDWORKS add-in that keeps an assembly in sync with a SharedCopper board: the board outline, component
placements, holes, copper, and keepouts. Either side proposes changes and the other accepts or rejects each one
([plans/mcad-sync.md](../../plans/mcad-sync.md), step 4; the server side is in
[docs/deploy.md](../../docs/deploy.md#mcad-sync-solidworks-and-other-idx-tools)). Messages are ProSTEP IDX 4.5.

Work in progress: the core library is done; the SOLIDWORKS side is being built.

## Layout

| Path | What |
|---|---|
| `src/SharedCopper.Mcad` | netstandard2.0, no CAD in it: IDX in and out (`Idx/`), the design model, the sync (`Sync/`: HTTP client, state, the `ICadBoard` seam, `SyncSession`) |
| `src/SharedCopper.SolidWorks` | net48: the add-in, the `ICadBoard` backend for SOLIDWORKS |
| `tests/SharedCopper.Mcad.Tests` | the core's tests (xUnit v3) |
| `tests/fixtures/server` | the server's messages for its test board (`scripts/mcad/addin-fixtures.sh` writes them) |
| `tests/fixtures/addin` | the add-in's proposal and answer for that board (the core's tests write them; `server/test/mcad-addin-test.ts` reads them with the server's reader) |

## Build and test

Needs the .NET SDK named in `global.json` (Windows: `winget install Microsoft.DotNet.SDK.11`).

```sh
cd mcad/solidworks
dotnet test --project tests/SharedCopper.Mcad.Tests
node ../../server/test/mcad-addin-test.ts        # the server reads what the add-in wrote (after `bun install` in server/)
```

The tests also read the ProSTEP IDX 4.5 release's samples when `scripts/mcad/fetch-idx.sh` has fetched them into
`.cache/` (never committed: the release may only be redistributed unchanged).

After a change to what the server writes, run `scripts/mcad/addin-fixtures.sh` and commit `tests/fixtures/server`.
