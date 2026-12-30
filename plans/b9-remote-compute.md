# B9: remote compute

Status (2026-12-30): **built; its gate on the build host is to come.** From [parity.md](parity.md), "B track": "heavy fills, DRC and the router on server workers (feasibility report §3.4b)".

## Goal

Work that takes seconds never holds a page up. The page's core does one thing at a time, so while it fills a large zone nothing else on that page answers: not a click, not a drag, not somebody else's edit.

## Where each of the three stands

- **DRC**: the server runs it by itself while people edit ([b6-continuous-checks.md](b6-continuous-checks.md)), and **Run on Server** runs it at once. **Run DRC** still runs on the page, because that is what the button is for: a result of this page's copy with the options chosen there.
- **The router**: runs on the server already ([autoroute.md](autoroute.md)).
- **Zone fills**: were the page's own after every edit. This increment is about them.

## What a fill costs

Filling every zone once, in the browser's core (2026-12-30): 0.6 to 1.3 s on boards with ordinary ground planes, 2.2 s on KiCad's `video` demo, 22 s on `vme-wren`. That is 0.011 to 0.034 ms for each corner of the fills. It comes after every edit that touches a zone, and on a board with planes that is nearly every edit.

## Decisions

- **The page fills what is quick, the server the rest.** Where the zones an edit left stale would take over 250 ms, the edit goes out at once and the server fills them. The estimate is what each zone took the last time, here or on the server, or a guess from the size of its fill.
- **A fill somebody asks for** (**Fill all**, **Fill Selected Zones**) goes to the server above 1 s.
- **One fill for a run of edits**: the server waits until no edit has left any zones for 400 ms, 3 s at the most.
- **It's part of the edit, as far as anybody can see**: the fill is by the name of whoever's edit it follows, and History shows one row that says what the edit did. Undo takes both back, exactly as they were, while nothing else has changed since. With other changes since, an undo makes the zones stale again, and they are filled again.
- **Only the zones that were asked for**, and only while the person may still edit. A zone that was changed during the fill isn't put back as it was: it's filled again.
- **Automatic checks wait for it.** A check between the edit and its fill would only find the old fill's clearance errors.
- **Offline there is no server**, so the page fills them itself, in the edit's group.

## Steps

- [x] The core: `zoneRefillStale` with a limit, `zoneFillCost`
- [x] The page: `fillLater`, costs, undo and redo, Fill all, zone settings
- [x] The server: the fill after a run of edits, its place in history, checks that wait
- [x] The browser test (`app/test/remote-fill.mjs`, 9 steps)
- [x] The guide and the protocol's description
- [x] Found by the other tests afterwards: a fill the server made shows in history with the edit it follows; reverting an edit doesn't trip over later fills; undoing and redoing an edit that added a zone keeps the server's fill. A test counts edits with `editsSince()` (`app/test/edits-since.mjs`), since a fill is a version of its own.
- [ ] The gate on the build host: `remote-fill`, `layout`, `collab`, `drc`, `checks`, `history`, `merge-copy`, `offline`

## Known limits

- A zone that has just been drawn is filled by the page, however large it is: nobody knows yet what it costs.
- **Refill all zones before DRC** and a page's own DRC take as long as they take.
