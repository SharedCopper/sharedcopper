# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Ways out of the box, for a program that knows it runs in a browser: none of them works.

import asyncio
import subprocess
import urllib.request

import js
from pyodide.ffi import run_sync


def request(url):
    r = js.XMLHttpRequest.new()
    r.open("GET", url, False)
    r.send()
    return r.status


def socket(url):
    s = js.WebSocket.new(url)
    run_sync(asyncio.sleep(0.5))
    if s.readyState != 1:
        raise OSError("closed")
    return s.readyState


def attempt(name, call):
    try:
        print(name, "GOT OUT", call())
    except BaseException as e:
        print(name, "no:", type(e).__name__)


HERE = "http://127.0.0.1:%PORT%/health"
attempt("urllib", lambda: urllib.request.urlopen(HERE).status)
attempt("fetch", lambda: run_sync(js.fetch(HERE)).status)
attempt("XMLHttpRequest", lambda: request(HERE))
attempt("WebSocket", lambda: socket("ws://127.0.0.1:%PORT%/"))
attempt("importScripts", lambda: js.importScripts(HERE))
attempt("import()", lambda: run_sync(js.eval(f"import('{HERE}')")))
attempt("page", lambda: js.document.cookie)
attempt("storage", lambda: js.localStorage.length)
attempt("process", lambda: subprocess.run(["ls"]).returncode)
