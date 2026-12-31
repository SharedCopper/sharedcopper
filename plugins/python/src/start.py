# SPDX-License-Identifier: AGPL-3.0-or-later
#
# The Python side of a plugin's box (main.ts): what stands in for the two modules of kicad-python that aren't Python,
# and running a plugin's script as a program.

import json
import os
import runpy
import sys
import types

import _box as box
import _kept
import _kicad_cli
import _processes  # noqa: F401
import _project
import _sharedcopper
from _box import HOME
from pyodide.ffi import to_js

# Where a program may leave files for the person
PLACES = (HOME, "/home/python", "/tmp")
WINDOWS = {"PyQt5": "PyQt", "PyQt6": "PyQt", "PySide2": "PySide", "PySide6": "PySide", "tkinter": "Tk"}


# pynng, as kipy/client.py uses it: a request goes out, and its answer comes back. Here it goes to the app.


class NNGException(Exception):
    pass


class Timeout(NNGException):
    pass


class _Message:
    def __init__(self, data):
        self.bytes = data


class Req0:
    def __init__(self, **_):
        self._sent = None

    def send(self, data):
        self._sent = bytes(data)

    def recv_msg(self):
        if self._sent is None:
            raise NNGException("Nothing was sent")
        sent, self._sent = self._sent, None
        if b".SaveCopyOfDocument" in sent and (done := _project.save_copy(sent, _ask)):
            return _Message(done)
        if done := _kicad_cli.answer(sent):
            return _Message(done)
        return _Message(_ask(sent))

    def recv(self):
        return self.recv_msg().bytes

    def close(self):
        pass


def _ask(sent):
    """What KiCad answers to the request @a sent."""
    answer = box.wait(_sharedcopper.request(to_js(sent)))
    _project.changed()
    if getattr(answer, "code", None) is None:
        return answer.data.to_bytes()
    # (What the app itself refuses reads as KiCad's own refusals)
    from kipy.proto.common import ApiResponse, ApiStatusCode

    r = ApiResponse()
    r.status.status = ApiStatusCode.AS_BUSY if answer.code == "busy" else ApiStatusCode.AS_BAD_REQUEST
    r.status.error_message = answer.message
    return r.SerializeToString()


def _module(name, **has):
    m = types.ModuleType(name)
    m.__dict__.update(has)
    sys.modules[name] = m
    return m


_exceptions = _module("pynng.exceptions", NNGException=NNGException, Timeout=Timeout)
_module("pynng", Req0=Req0, NNGException=NNGException, Timeout=Timeout, exceptions=_exceptions)


# zstandard, as kipy/common_types.py uses it: Python has its own


def _compress(data, level=3):
    from compression import zstd

    return zstd.compress(data, level)


def _decompress(data, max_output_size=0):
    from compression import zstd

    return zstd.decompress(data)


_module("zstandard", compress=_compress, decompress=_decompress)


def _files():
    found = {}
    with _project.Still():
        for place in (*PLACES, *_project.roots):
            for folder, folders, names in os.walk(place):
                folders[:] = [f for f in folders if f != "__pycache__" and not f.startswith(".")]
                for name in names:
                    path = os.path.join(folder, name)
                    if _kept.is_setting(path):
                        continue
                    s = os.stat(path)
                    found[path] = (s.st_mtime_ns, s.st_size)
    return found


def _why(e):
    if isinstance(e, ModuleNotFoundError):
        name = (e.name or "").split(".")[0]
        if name in WINDOWS:
            return f"This plugin opens desktop windows with {WINDOWS[name]}, which can't run in a browser."
        if name == "pcbnew":
            return (
                "This plugin uses KiCad's old Python interface (pcbnew), which isn't supported here. "
                "Run it in KiCad on your computer, or look for a version for KiCad's IPC API."
            )
        return f"This plugin needs the Python package {name}, which isn't available here."
    if isinstance(e, KeyboardInterrupt):
        return "The plugin was interrupted."
    said = str(e).strip()
    return f"The plugin stopped with an error: {said or type(e).__name__}"


def _windows():
    return sys.modules.get("wx._windows")


async def run_plugin(path, args):
    # As a new program: with none of the plugin's modules from the last time, and none of its windows
    box.known.clear()
    _project.start_over()
    if w := _windows():
        w.start_over()
    for name, m in list(sys.modules.items()):
        if (getattr(m, "__file__", None) or "").startswith(HOME + "/"):
            del sys.modules[name]
    folder = os.path.dirname(path)
    before = _files()
    was = (sys.argv, sys.path[:], os.getcwd())
    sys.argv = [path, *json.loads(args)]
    sys.path.insert(0, folder)
    os.chdir(folder)
    error = trace = None
    try:
        runpy.run_path(path, run_name="__main__")
        box.finish()
    except SystemExit as e:
        # (As a shell has it: a text is said, and any number but 0 is a failure)
        if isinstance(e.code, str):
            error = e.code
        elif e.code:
            error = f"The plugin ended with error code {e.code}."
    except BaseException as e:
        error, trace = _why(e), box.trace(e)
    finally:
        box.stop()
        if w := _windows():
            sys.modules["wx._dialogs"].written()
            w.start_over()
        sys.stdout.flush()
        sys.stderr.flush()
        sys.argv, sys.path[:] = was[0], was[1]
        os.chdir(was[2])
    after = _files()
    wrote = [{"path": p, "size": s[1]} for p, s in sorted(after.items()) if before.get(p) != s and box.known.get(p) != s[0]]
    return json.dumps({"error": error, "trace": trace, "wrote": wrote})
