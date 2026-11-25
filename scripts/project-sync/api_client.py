#!/usr/bin/env python3
"""A minimal KiCad IPC API client (stdlib only) for the oracle comparison of Update PCB from Schematic:
NNG's REQ protocol over the API server's IPC socket, messages encoded and decoded by `protoc` from
KiCad's own .proto files (text format, google.protobuf.Any written out by type).

  api_client.py <socket> <proto dir> <request text file>...

Each request file holds the text format of one command message, its first line naming the type
(`# kiapi.board.commands.ImportNetlist`). Prints each response (ApiResponse, text format)."""
import codecs
import os
import re
import socket
import struct
import subprocess
import sys
import time

sock_path, proto_dir = sys.argv[1], sys.argv[2]
requests = sys.argv[3:]
protos = []
for root, _, files in os.walk(proto_dir):
    for f in files:
        if f.endswith(".proto"):
            protos.append(os.path.relpath(os.path.join(root, f), proto_dir))


def protoc(mode, type_name, data):
    r = subprocess.run(["protoc", f"--{mode}={type_name}", "-I", proto_dir, *protos], input=data, capture_output=True)
    if r.returncode != 0:
        raise SystemExit(f"protoc --{mode} {type_name}: {r.stderr.decode()}")
    return r.stdout


def connect():
    for _ in range(600):
        try:
            s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
            s.connect(sock_path)
            break
        except OSError:
            time.sleep(0.2)
    else:
        raise SystemExit(f"no API server at {sock_path}")
    # SP header: REQ (0x30) talking to REP (0x31)
    s.sendall(b"\x00SP\x00" + struct.pack(">H", 0x30) + b"\x00\x00")
    peer = recv_exact(s, 8)
    if peer[:4] != b"\x00SP\x00" or struct.unpack(">H", peer[4:6])[0] != 0x31:
        raise SystemExit(f"not an NNG REP peer: {peer!r}")
    return s


def recv_exact(s, n):
    buf = b""
    while len(buf) < n:
        chunk = s.recv(n - len(buf))
        if not chunk:
            raise SystemExit("API server closed the connection")
        buf += chunk
    return buf


s = connect()
req_id = 0x80000001
for path in requests:
    text = open(path, encoding="utf-8").read()
    type_name = text.splitlines()[0].lstrip("# ").strip()
    body = "\n".join(text.splitlines()[1:])
    envelope = f'header {{ client_name: "sharedcopper-oracle" }}\nmessage {{ [type.googleapis.com/{type_name}] {{ {body} }} }}\n'
    payload = protoc("encode", "kiapi.common.ApiRequest", envelope.encode())
    # The server answers AS_NOT_READY while it loads the document: ask again (as kicad-python does)
    for attempt in range(600):
        msg = struct.pack(">I", req_id) + payload
        s.sendall(b"\x01" + struct.pack(">Q", len(msg)) + msg)
        kind = recv_exact(s, 1)
        (n,) = struct.unpack(">Q", recv_exact(s, 8))
        reply = recv_exact(s, n)
        if kind != b"\x01" or struct.unpack(">I", reply[:4])[0] != req_id:
            raise SystemExit(f"unexpected reply framing: {kind!r} {reply[:4]!r}")
        req_id += 1
        text = protoc("decode", "kiapi.common.ApiResponse", reply[4:]).decode()
        if "AS_NOT_READY" not in text:
            break
        time.sleep(0.5)
    print(f"=== {os.path.basename(path)}")
    print(text)
    # The answer inside the Any, decoded by its type
    m = re.search(r'type_url: "type\.googleapis\.com/([\w.]+)"\s*value: "((?:[^"\\]|\\.)*)"', text)
    if m:
        inner = codecs.escape_decode(m.group(2).encode("latin-1"))[0]
        print(f"--- {m.group(1)}")
        print(protoc("decode", m.group(1), inner).decode())
    sys.stdout.flush()
s.close()
