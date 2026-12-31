# SPDX-License-Identifier: AGPL-3.0-or-later
#
# kicad-cli, for a plugin that starts it: its exports, renderings, and checks of the open design. This reads the command
# line, the app has the server run the command (app/src/plugins/kicad-cli.ts), and the files that come back are put
# where the command line wants them. KiCad itself reads the options, so what it says about them is its own.

import json
import os

import _box as box
import _project
import _sharedcopper
from pyodide.ffi import to_js

PATH = "/usr/bin/kicad-cli"
SETTINGS = "/home/python/.config/kicad/10.0"
OK, WRONG_ARGUMENTS, FAILED = 0, 1, 2

# The options that have a value after them (kicad/cli/command*.cpp), the others are switches
VALUES = set(
    """background bg-color bom-col-dist bom-col-dist-pn bom-col-int-id bom-col-mfg bom-col-mfg-pn bom-rev cl
    common-layers component-filter compression data-set default-font define-var dpi drawing-sheet drill-shape-opt
    excellon-oval-format excellon-units excellon-zeros-format field-delimiter fields filter filter-scope format
    format-preset gerber-precision group-by height labels layers light-bottom light-camera light-side
    light-side-elevation light-top map-format mesh-angle mesh-deflection min-distance models-dir net-filter net-names
    origin ou output output-units page-size-mode pages pan part-number-field pivot precision preset product-name quality
    ref-delimiter ref-des ref-range-delimiter report-path rotate scale sections side sort-field string-delimiter theme
    track-width-correction units user-origin user-origin-x user-origin-y variant variant-packaging version width
    x-scale-factor y-scale-factor zoom""".split()
)
SHORT = {
    "o": "output",
    "D": "define-var",
    "l": "layers",
    "u": "excellon-units",
    "t": "theme",
    "m": "mirror",
    "n": "negative",
    "C": "track-width-correction",
    "X": "x-scale-factor",
    "Y": "y-scale-factor",
    "A": "force-a4",
    "w": "width",
    "h": "height",
    "p": "pages",
    "b": "black-and-white",
    "e": "exclude-drawing-sheet",
    "f": "force",
}
# (These mean something else for one command)
SHORT_FOR = {("sch", "n"): "no-background-color", ("gencad", "f"): "flip-bottom-pads"}

PLOTS = ("svg", "dxf", "ps", "hpgl", "png")
SCHEMATIC = {**{f: "plot" for f in ("pdf", *PLOTS)}, "netlist": "netlist", "bom": "bom", "python-bom": "bom-xml"}
SEVERITY = {"severity-exclusions": 0x04, "severity-warning": 0x10, "severity-error": 0x20, "severity-all": 0x34}
CHECK = {
    "all-track-errors": "report_all_track_errors",
    "schematic-parity": "parity",
    "refill-zones": "refill_zones",
    "save-board": "save_board",
    "exit-code-violations": "fail_on_error",
}


NOT_HERE = "kicad-cli {} isn't supported in SharedCopper. Only pcb export, pcb render, pcb drc, sch export, and sch erc work here. Use desktop KiCad for other commands."
OTHER_FILE = (
    "In SharedCopper, kicad-cli works only with the open design as it is now. {} doesn't match it: it may be another file, "
    "an older copy, or a copy that was changed. Use the open design's own file or a new copy."
)


class Wrong(Exception):
    def __init__(self, said, code=WRONG_ARGUMENTS):
        super().__init__(said)
        self.code = code


def run(argv, cwd):
    """What `kicad-cli` with @a argv gives: its exit code, and what it prints as output and as errors."""
    try:
        return _run([os.fsdecode(a) for a in argv], os.path.abspath(cwd or "."))
    except Wrong as e:
        return e.code, "", f"{e}\n"
    except OSError as e:
        return FAILED, "", f"{e.strerror or e}: {e.filename}\n" if e.filename else f"{e}\n"


def _run(argv, cwd):
    if argv and argv[0] in ("version", "-v", "--version"):
        return OK, _version() + "\n", ""
    of, *rest = argv or [""]
    if of not in ("pcb", "sch"):
        raise Wrong(NOT_HERE.format(of))
    exports = rest[:1] == ["export"]
    rest = rest[1:] if exports else rest
    command, *rest = rest or [""]
    if not exports and (of, command) not in (("pcb", "drc"), ("pcb", "render"), ("sch", "erc")):
        raise Wrong(NOT_HERE.format(f"{of} {command}".strip()))
    options, files, helps = _options(of, command, rest)
    if helps:
        return OK, f"Usage: kicad-cli {of} {'export ' if exports else ''}{command} [options] INPUT_FILE\n", ""
    if len(files) != 1:
        raise Wrong("Expected one input file." if not files else f"Maximum number of positional arguments exceeded: {' '.join(files)}")
    source = os.path.join(cwd, files[0])
    if not os.path.isfile(source):
        raise Wrong(f"The file doesn't exist or isn't readable: {files[0]}", 3)
    if not _project.is_open(source, ".kicad_pcb" if of == "pcb" else ".kicad_sch"):
        raise Wrong(OTHER_FILE.format(files[0]), 3)

    out = (options.pop("output", None) or [""])[-1]
    ask = {"of": "board" if of == "pcb" else "schematic", "command": command}
    if command in ("drc", "erc"):
        ask["settings"] = _check(options)
    else:
        if of == "sch":
            ask["command"] = SCHEMATIC.get(command)
            if not ask["command"]:
                raise Wrong(f"Unknown command: {command}")
            if ask["command"] == "plot":
                options["format"] = [command]
        if command == "render":
            ask["settings"] = {"format": "jpeg" if out.lower().endswith((".jpg", ".jpeg")) else "png"}
        ask["options"] = options
    got = box.wait(_sharedcopper.kicadCli(to_js(json.dumps(ask))))
    if getattr(got, "code", None):
        raise Wrong(got.message, FAILED)
    answer = json.loads(got.body)
    data, files, at = got.data.to_bytes() if got.data else b"", {}, 0
    for f in answer["files"]:
        files[f["name"]] = data[at : at + f["size"]]
        at += f["size"]
    said = "".join(f"{line}\n" for line in answer["report"])
    if answer.get("error"):
        return answer["exitCode"] or FAILED, said, f"{answer['error']}\n"
    folder = _is_folder(of, command, options)
    said += "".join(f"Created file '{path}'\n" for path in _write(files, os.path.join(cwd, out), folder or not out or out.endswith("/")))
    return answer["exitCode"], said, ""


def _options(of, command, argv):
    options, files, helps = {}, [], False
    left = list(argv)
    while left:
        a = left.pop(0)
        if a == "--":
            files += left
            break
        if not a.startswith("-") or a == "-":
            files.append(a)
            continue
        name, given, value = a.partition("=")
        if name == "--help" or (name == "-h" and command != "render"):
            helps = True
            continue
        if name.startswith("--"):
            name = name[2:]
        else:
            short = name[1:]
            name = SHORT_FOR.get((of, short)) or SHORT_FOR.get((command, short)) or SHORT.get(short)
            if not name:
                raise Wrong(f"Unknown argument: {a}")
        # (A switch for the 3D exports, and a value for drill)
        if name in VALUES or (name == "drill-origin" and command == "drill"):
            if not given:
                if not left:
                    raise Wrong(f"Too few arguments for '{a}'.")
                value = left.pop(0)
        elif given:
            raise Wrong(f"Unknown argument: {a}")
        else:
            value = "true"
        options.setdefault(name, []).append(value)
    return options, files, helps


def _check(options):
    """The options of DRC and ERC as the settings of their jobs."""
    settings = {"units": "mm", "format": "report", **{to: False for to in CHECK.values()}}
    severity = 0
    for name, values in options.items():
        if name in SEVERITY:
            severity |= SEVERITY[name]
        elif name in CHECK:
            settings[CHECK[name]] = True
        elif name in ("units", "format", "variant"):
            settings[name] = values[-1]
        else:
            raise Wrong(f"Unknown argument: --{name}")
    if settings["units"] not in ("mm", "in", "mils"):
        raise Wrong("Invalid units specified")
    if settings["format"] not in ("report", "json"):
        raise Wrong("Invalid report format")
    settings["severity"] = severity or 0x30
    return settings


def _is_folder(of, command, options):
    """Does the command write into a folder? Then its output is one."""
    if of == "sch":
        return command in PLOTS
    return command in ("gerbers", "drill") or "mode-multi" in options or "mode-separate" in options or options.get("compression") == ["none"]


def _write(files, out, folder):
    """Put @a files, by the names that KiCad has for them, into the folder @a out, or the one that there is there itself."""
    if folder or os.path.isdir(out):
        paths = {name: os.path.join(out, name) for name in files}
    else:
        # (Files that come beside it, as a second one of IDF, have its name)
        ending = os.path.splitext(out)[1].lower()
        main = next((n for n in files if os.path.splitext(n)[1].lower() == ending), next(iter(files), ""))
        stem, new = os.path.splitext(main)[0], os.path.splitext(out)[0]
        paths = {n: out if n == main else new + n[len(stem) :] if n.startswith(stem + ".") else os.path.join(os.path.dirname(out), n) for n in files}
    for name, path in paths.items():
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(files[name])
    return paths.values()


def _version():
    from kipy import KiCad

    return KiCad().get_version().full_version


def answer(sent):
    """KiCad's own answer to where kicad-cli is, or where a plugin keeps its settings. None: @a sent asks something else."""
    if b".GetKiCadBinaryPath" not in sent and b".GetPluginSettingsPath" not in sent:
        return None
    from kipy.proto.common import ApiRequest, ApiResponse, ApiStatusCode
    from kipy.proto.common.commands import base_commands_pb2 as commands

    request, done = ApiRequest.FromString(sent), ApiResponse()
    binary, settings = commands.GetKiCadBinaryPath(), commands.GetPluginSettingsPath()
    done.status.status = ApiStatusCode.AS_OK
    if request.message.Unpack(binary):
        name = binary.binary_name.removesuffix(".exe")
        # (KiCad answers with the bare name for one that it doesn't find)
        done.message.Pack(commands.PathResponse(path=PATH if name == "kicad-cli" else name))
    elif request.message.Unpack(settings):
        if not settings.identifier or "/" in settings.identifier:
            done.status.status, done.status.error_message = ApiStatusCode.AS_BAD_REQUEST, "plugin identifier is invalid"
        else:
            done.message.Pack(commands.StringResponse(response=f"{SETTINGS}/plugins/{settings.identifier}"))
    else:
        return None
    return done.SerializeToString()


def install():
    """The files that a plugin looks for: the program, and KiCad's settings."""
    os.makedirs(os.path.dirname(PATH), exist_ok=True)
    with open(PATH, "w") as f:
        f.write("#!/bin/sh\n")
    os.chmod(PATH, 0o755)
    os.makedirs(f"{SETTINGS}/plugins", exist_ok=True)
    with open(f"{SETTINGS}/kicad_common.json", "w") as f:
        json.dump({"system": {"language": "Default"}}, f)


install()
