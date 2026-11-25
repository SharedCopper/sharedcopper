# Collab: reconnect without a manual refresh

## Goal

User, 2026-11-24: a board window left open for a while stopped receiving the other browser's edits
until it was refreshed by hand. Make a refresh never necessary.

## Findings

- `CollabSession.connect()` opened one WebSocket and never reopened it: on `close` it only set
  `connected = false` (the status read "Reconnecting" forever). `sendNow` dropped messages on a
  closed socket, so edits made after the drop stayed local and the board diverged silently.
- Nothing kept the socket busy: proxies drop idle WebSockets (Cloudflare: 100 s), a deploy
  restarts the server (`1001 server restarting`), a laptop sleep kills the TCP connection.

## Design (decided)

- Server: protocol-level `ping` to every socket every 30 s; a socket that missed the last pong is
  terminated. Keeps proxies from timing out idle sockets (browsers answer pings themselves, even in
  throttled background tabs) and drops half-open ones.
- Client heartbeat: an app `ping` every 15 s; if nothing came back since the previous one (after
  ≥ 10 s), the socket is dead: close it and reconnect. Robust to background-tab timer throttling.
- Reconnect: backoff 0.5 s doubling to 10 s, with jitter; immediately on `online` and when the tab
  becomes visible.
- Resume: `hello.resume = { seq, gid, pending }` (last applied seq, that entry's gid, gids of our
  unacknowledged groups). If the server's entry at `seq` has that gid, `welcome` carries
  `resume: { accepted, items }` instead of the board: which pending gids it already sequenced, and
  the current state of every item changed after `seq`. The client drops the accepted groups, sets
  the items (rebasing its still-pending edits), then resends the rest in order with their original
  `baseSeq` (so concurrent edits merge per property as usual). Ops are only sent once the welcome is
  processed, so order is kept. The server ignores a gid it already sequenced.
- Same clientId reconnecting while its old socket still looks open: the old one is closed.
- No resumable history (server data reset): reload the page. Server revision differs from the one
  the page started with (a deploy): resume first, wait until nothing is pending, then reload (the
  view state is restored from this browser's store).

## Progress

- [x] server: ping/terminate, resume in join, gid dedupe, replace same clientId, revision in welcome
- [x] client: reconnect loop, heartbeat, resume handling, send gating, reload on reset/update
- [x] test (`app/test/collab.mjs`, steps R1–R4): offline edits on both sides; a silently dead
      socket (Carol, proxied through Playwright, blackholed); server restart (--resume); revision
      change → pages reload by themselves. All 17 steps + 6 conflicts pass on sentinel,
      2026-11-24 4:49 PM PST (00:49Z); kicad-cli re-save identical. Timings: resume after
      offline 103 ms; silent drop found in 28.7 s, healed 29.5 s; restart back in 3.5 s;
      deploy reload 5.3 s.
- [x] docs: collab-protocol.md "Connection loss and resume"
- [ ] deploy, check `/healthz` revision
