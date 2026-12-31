# SPDX-License-Identifier: AGPL-3.0-or-later
#
# The project's files, for a program that reads them itself. KiCad's API says where a design is on disk, and here that
# is a folder of the engine's, which isn't this interpreter's. So the first time a program looks into that folder, the
# app is asked for the project's files as they are now, in KiCad 10's format, and they are put there. After the program
# has asked KiCad for something, or the person has used its windows, it is asked again whether they are still the same.

import io
import os
import re
import shutil
import sys
import zipfile
import zlib

import _box as box
import _sharedcopper

# (core-harness: loadBoardNamed() and schLoad() make these)
_ROOT = re.compile(r"/work/(?:sch)?\d+(?=/|$)")
_OPENS = {"open", "os.listdir", "os.scandir", "os.chdir", "os.mkdir", "os.rename", "os.remove", "os.rmdir"}

# The folders that have the project's files
roots = {}
_lock = box.Lock()
_inside = set()
_version = ""
_asked = False
# What the project has: path in it -> (check sum, what reads it)
_files = {}


class Still:
    """What this interpreter does itself in those folders asks for nothing."""

    def __enter__(self):
        self._me = None if box.ident() in _inside else box.ident()
        _inside.add(box.ident())

    def __exit__(self, *_):
        _inside.discard(self._me)


def changed():
    """The design may be another by now."""
    global _asked
    _asked = False


def start_over():
    """For a new program, the project's files are the project's again, also those that the last one wrote over."""
    changed()
    with Still():
        for ours in roots.values():
            for path in ours:
                if os.path.exists(path):
                    ours[path] = (os.stat(path).st_mtime_ns, None)


def _touch(path):
    if isinstance(path, int) or box.ident() in _inside:
        return
    try:
        path = os.fsdecode(path if path is not None else ".")
    except TypeError:
        return
    if path.startswith("/") and not path.startswith("/work/") and ".." not in path:
        return
    if m := _ROOT.match(os.path.abspath(path)):
        with _lock:
            _bring(m[0])


def _bring(root):
    if _asked and root in roots:
        return
    _look()
    with Still():
        _put(root)


def _look():
    global _version, _asked
    if not _asked:
        got = box.wait(_sharedcopper.project(_version))
        if getattr(got, "code", None):
            raise OSError(f"Can't read the project's files: {got.message}")
        if got.version != _version:
            _read(got.parts.to_py(), got.data.to_bytes())
            _version = got.version
        _asked = True


def _read(parts, data):
    _files.clear()
    at = 0
    for part in parts:
        mine = data[at : at + part["size"]]
        at += part["size"]
        if not part["zip"]:
            _add(part["name"], zlib.crc32(mine), lambda mine=mine: mine)
            continue
        packed = zipfile.ZipFile(io.BytesIO(mine))
        for f in packed.infolist():
            if not f.is_dir():
                _add(f.filename.removeprefix(part["name"]), f.CRC, lambda packed=packed, f=f: packed.read(f))


def _add(name, crc, read):
    if name.startswith("/") or ".." in name.split("/"):
        return
    _files[name] = (crc, read)
    # (The engine has the board under a name of plain characters, core.worker.ts)
    stem, end = os.path.splitext(name)
    if "/" not in name and end in (".kicad_pcb", ".kicad_pro", ".kicad_dru"):
        _files.setdefault(re.sub(r"[^A-Za-z0-9._ -]", "_", stem) + end, (crc, read))


def _put(root):
    ours = roots.setdefault(root, {})
    os.makedirs(root, exist_ok=True)
    for name, (crc, read) in _files.items():
        path = f"{root}/{name}"
        was = ours.get(path)
        # (What the program wrote there itself stays)
        if os.path.exists(path) and (was is None or os.stat(path).st_mtime_ns != was[0]):
            continue
        if was and was[1] == crc and os.path.exists(path):
            continue
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(read())
        box.brought(path)
        ours[path] = (box.known[path], crc)
    for path in [p for p in ours if p[len(root) + 1 :] not in _files]:
        mtime, _ = ours.pop(path)
        if os.path.exists(path) and os.stat(path).st_mtime_ns == mtime:
            os.remove(path)


def save_copy(sent, ask):
    """KiCad's SaveCopyOfDocument, whose file is on this disk and not on the engine's. @a ask: what KiCad answers to a
    request. None: it isn't one."""
    from google.protobuf.empty_pb2 import Empty
    from kipy.proto.common import ApiRequest, ApiResponse, ApiStatusCode
    from kipy.proto.common.commands import editor_commands_pb2 as commands

    request, copy = ApiRequest.FromString(sent), commands.SaveCopyOfDocument()
    if not request.message.Unpack(copy):
        return None
    request.message.Pack(commands.SaveDocumentToString(document=copy.document))
    answer, text, done = ApiResponse.FromString(ask(request.SerializeToString())), commands.SavedDocumentResponse(), ApiResponse()
    if not answer.message.Unpack(text):
        return answer.SerializeToString()
    try:
        with open(copy.path, "w" if copy.options.overwrite else "x", encoding="utf-8", newline="") as f:
            f.write(text.contents)
        project = copy.document.project
        settings = os.path.join(project.path, f"{project.name}.kicad_pro")
        if copy.options.include_project and os.path.isfile(settings):
            shutil.copyfile(settings, os.path.splitext(copy.path)[0] + ".kicad_pro")
    except OSError as e:
        done.status.status, done.status.error_message = ApiStatusCode.AS_BAD_REQUEST, f"could not save the copy: {e.strerror or e}"
        return done.SerializeToString()
    done.status.status = ApiStatusCode.AS_OK
    done.message.Pack(Empty())
    return done.SerializeToString()


def is_open(path, ending):
    """Is the file @a path the open board (@a ending .kicad_pcb) or schematic (.kicad_sch), as it is now? The project's
    own file is, and what KiCad saved as a copy. Its settings and rules beside it count too."""
    ours, theirs = {}, {}
    with _lock:
        _look()
        for name, (crc, _) in _files.items():
            if "/" not in name:
                ours.setdefault(os.path.splitext(name)[1], {})[os.path.splitext(name)[0]] = crc
    stem, _ = os.path.splitext(path)
    for e in (ending, ".kicad_pro", ".kicad_dru"):
        if os.path.isfile(stem + e):
            with open(stem + e, "rb") as f:
                theirs[e] = f.read()
    for e in (".kicad_pro", ".kicad_dru"):
        if e in theirs and zlib.crc32(theirs[e]) not in ours.get(e, {}).values():
            return False
    designs = ours.get(ending, {})
    # (Of a project's schematics, the one with its name is the whole)
    named = [designs[s] for s in ours.get(".kicad_pro", {}) if s in designs] or designs.values()
    mine = theirs.get(ending, b"")
    return zlib.crc32(mine) in named or (ending == ".kicad_pcb" and _items(mine) == _items(_saved()))


def _saved():
    """The open board as KiCad saves it."""
    from kipy import KiCad

    return KiCad().get_board().get_as_string().encode()


def _items(board):
    """What is in a board's file. (KiCad can write the same board's zones in another order the next time)"""
    return sorted(board.split(b"\n\t("))


def _looking(look):
    def looks(path, *args, **kwargs):
        _touch(path)
        return look(path, *args, **kwargs)

    return looks


def _hear(event, args):
    if event in _OPENS:
        _touch(args[0])


os.stat = _looking(os.stat)
os.lstat = _looking(os.lstat)
os.access = _looking(os.access)
sys.addaudithook(_hear)
