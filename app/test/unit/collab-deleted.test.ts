// SPDX-License-Identifier: AGPL-3.0-or-later
//
// A deleted document ends the collaboration session (app/src/collab/session.ts): the server's
// `deleted` message, or a close with code 4410, stops it for good. No reconnect loop, whether the
// notice comes while connected, in answer to a reconnect's hello, or to the first hello. The
// WebSocket is a fake that records every socket the session opens. Run: `bun test` in app/.

import { afterAll, beforeAll, expect, test } from "bun:test";
import type { CoreClient } from "../../src/client";
import type { ServerMessage } from "../../src/collab/protocol";
import { CLOSE_DELETED, CollabSession } from "../../src/collab/session";

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = FakeSocket.CONNECTING;
  sent: { t: string }[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
    queueMicrotask(() => {
      this.readyState = FakeSocket.OPEN;
      this.onopen?.();
    });
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = FakeSocket.CLOSED;
  }
  /** The server says something. */
  receive(msg: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  /** The server closes the socket. */
  drop(code: number, reason = "") {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

const realWebSocket = globalThis.WebSocket;
beforeAll(() => {
  (globalThis as { WebSocket: unknown }).WebSocket = FakeSocket;
});
afterAll(() => {
  globalThis.WebSocket = realWebSocket;
});

const core = {} as CoreClient;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const welcome = (doc: string): ServerMessage => ({
  t: "welcome",
  doc,
  seq: 3,
  gid: "g3",
  revision: "rev",
  board: "",
  name: "board",
  you: { clientId: "me", name: "Me", color: "#123456" },
  peers: [],
  presence: {},
});
const what = { kind: "board" as const, id: "abc123", name: "board", title: null };

/** A session past its first welcome, and its socket. */
async function connected(doc = "abc123", kind: "board" | "schematic" = "board") {
  FakeSocket.all = [];
  const s = new CollabSession(core, { doc, name: "Me", color: "#123456", kind });
  const p = s.connect("ws://test/collab");
  await sleep(0);
  const ws = FakeSocket.all[0];
  expect(ws.sent[0]?.t).toBe("hello");
  ws.receive(welcome(doc));
  await p;
  expect(s.connected).toBe(true);
  return { s, ws };
}

// The first retry comes after 0.5 s (±25 %): waiting 1.5 s would see two or three
const RETRY_WINDOW_MS = 1500;

test("a deleted message while connected ends the session, without reconnecting", async () => {
  const { s, ws } = await connected();
  let statusText = "";
  s.reloadWhenNeeded((t) => (statusText = t));
  ws.receive({ t: "deleted", doc: "abc123", what });
  ws.drop(CLOSE_DELETED, "document deleted");
  await sleep(RETRY_WINDOW_MS);
  expect(FakeSocket.all.length).toBe(1);
  expect(s.connected).toBe(false);
  expect(s.deleted?.what).toEqual(what);
  expect(statusText).toBe("This board was deleted. An admin can restore it.");
});

test("the close code alone ends the session", async () => {
  const { s, ws } = await connected();
  ws.drop(CLOSE_DELETED, "document deleted");
  await sleep(RETRY_WINDOW_MS);
  expect(FakeSocket.all.length).toBe(1);
  expect(s.deleted).toEqual({ what: null });
  expect(s.deletedText()).toBe("This board was deleted. An admin can restore it.");
});

test("a reconnect answered with deleted stops there", async () => {
  const { s, ws } = await connected();
  ws.drop(1006);
  await sleep(RETRY_WINDOW_MS);
  expect(FakeSocket.all.length).toBe(2);
  const again = FakeSocket.all[1];
  expect(again.sent[0]).toMatchObject({ t: "hello", resume: { seq: 3, gid: "g3" } });
  again.receive({ t: "deleted", doc: "abc123", what });
  again.drop(CLOSE_DELETED, "document deleted");
  await sleep(RETRY_WINDOW_MS);
  expect(FakeSocket.all.length).toBe(2);
  expect(s.deleted?.what).toEqual(what);
});

test("a first hello answered with deleted fails the connect", async () => {
  FakeSocket.all = [];
  const s = new CollabSession(core, { doc: "abc123", name: "Me", color: "#123456" });
  const p = s.connect("ws://test/collab");
  await sleep(0);
  FakeSocket.all[0].receive({ t: "deleted", doc: "abc123", what });
  await expect(p).rejects.toThrow("This board was deleted. An admin can restore it.");
  await sleep(RETRY_WINDOW_MS);
  expect(FakeSocket.all.length).toBe(1);
});

test("a project's documents say the project was deleted", async () => {
  const { s, ws } = await connected("sch:abc123", "schematic");
  ws.receive({ t: "deleted", doc: "sch:abc123", what: { kind: "project", id: "abc123", name: "demo", title: "Demo" } });
  expect(s.deletedText()).toBe("This project was deleted. An admin can restore it.");
  const closeOnly = await connected("sch:def456", "schematic");
  closeOnly.ws.drop(CLOSE_DELETED);
  expect(closeOnly.s.deletedText()).toBe("This project was deleted. An admin can restore it.");
});
