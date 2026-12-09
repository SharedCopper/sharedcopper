# Hosting phase 1: results

Seams (BlobStore, Db, DocHost) and idle unload, 2026-11-27, on sentinel (Linux, Node 26.13 in the test image) and
noook (Windows 11, Node 26.13); design: [seams.md](../design/seams.md), plan:
[hosting-phase1.md](../../plans/hosting-phase1.md).

## Migration of a data dir (server/test/migrate-test.ts)

The server code before phase 1 (`d5c196f`) wrote a data dir using every feature: a copy of the live ESP-XB2 head
(its files downloaded read-only from the live server), edited live by two people up to the live project's seqs
(board 416 with the import, schematic 73), a board alone, named versions (named, renamed, unnamed, seq 0), an import
(a library replaced, one removed, the `.kicad_pro`), the git remote (clone, a push), a project and a board deleted,
a restart, and a `push-pending.json` as a crash leaves it. Then this server on a copy:

- took in 4 boards (2 deleted), 2 projects (1 deleted; 33 files into blobs), 2 imports, 5 names, 6 git commits and
  2 trash folders, in 28 ms (sentinel), at its first start;
- everything the API says was the same as through the old server: lists, metadata, histories and names, the
  import log and every file version it names, every file, the board at 5 seqs and the schematic at 4, the project
  download, the BOM, the git tip and log, the deleted documents' 404s and `deleted` notices;
- the old files all stayed; the pending push settled at the first fetch; an edit, a name, an import and a git push
  worked after it; a restart took nothing in again; a deleted board moved back by hand was listed again with its
  history and names;
- a `meta.json` with a field the database has no column for stopped the server at start-up, naming the board and
  the field, with nothing taken in.

11 of 11 checks pass (sentinel and Windows).

## Idle unload (server/test/unload-test.ts)

Store level: a document with a lease, a client or a running job (DRC on the board, ERC on the schematic, each
started by a client that then left) stays open; once idle it closes, its snapshot first, and reopens at the same
seq with the same save, history and old versions; a job on the reopened document works. Server
(`DOC_IDLE_S=1`): a page reconnecting after its document closed resumes (no whole document; the group it sent
just before it went was sequenced once; the changed item sent); the history, a name and old versions (the same
bytes as before the close); git clone and push; an import, the project download and the BOM, each right after a
close. 16 of 16 checks pass (sentinel and Windows).

### Memory and reopen time

Each in a fresh process (RSS; the core's wasm memory never shrinks, so what a close gives back shows as what the
next document does not add). Copies of one document opened one after another, each closed before the next, then
all kept open:

| | Opened and closed in turn | All kept open | Reopen from its snapshot |
|---|---|---|---|
| ESP-XB2 head (schematic + board, live history: seqs 73 and 416) | +1.3 MB per document after the second | +11.8 MB per document | 43–112 ms (two runs) |
| vme-wren (70 MB board) | +2.4 MB per document after the second | +445 MB per document | 1.4–1.5 s (3.1 s once, the machine busy) |

Six copies of the ESP-XB2 project and five of vme-wren. Opening and closing the same document six times leaves
nothing behind (RSS within 1–2 MB per cycle, the JS heap and external memory flat). Measured on sentinel; noook
(Windows) gives the same picture for the ESP-XB2 head (13 MB per open copy, 0.5 MB per opened-and-closed one,
reopen 140 ms).

**Found and fixed on the way** (`core-harness/src/embind.cpp`): `freeBoard()` and `schFree()` left the document's
files in Emscripten's in-memory filesystem (JS memory), so every board ever loaded stayed: about 0.4 MB per load
of the ESP-XB2 board, 70 MB per load of vme-wren, for every open, old-version rebuild and import check, in the
server and in the browsers. Before the fix, each open-and-close of vme-wren left ~70 MB.

What an open document still holds outside the core: a copy of its uploaded board file in the in-memory filesystem
(67 MB for vme-wren, from `loadBoardNamed`) while it is open.
