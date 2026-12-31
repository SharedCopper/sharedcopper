# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Other programs, in a plugin's box: there are none but kicad-cli (_kicad_cli.py). But a plugin whose first script only
# starts Python with another one (KiCad starts a script, and not a module) gets that: it runs here, in the same
# interpreter, before the first one goes on.

import contextlib
import errno
import io
import os
import runpy
import shlex
import subprocess
import sys
import types
import urllib.parse

import _box as box
import _kicad_cli
import _sharedcopper

PYTHON = "/usr/bin/python3"
KICAD_CLI = (_kicad_cli.PATH, "kicad-cli", "kicad-cli.exe")


class Popen(subprocess.Popen):
    def __init__(self, args, bufsize=-1, executable=None, stdin=None, stdout=None, stderr=None, *_, cwd=None, env=None, text=None, universal_newlines=None, encoding=None, errors=None, shell=False, **__):
        argv = shlex.split(args) if shell and isinstance(args, str) else [args] if isinstance(args, (str, bytes, os.PathLike)) else [os.fspath(a) for a in args]
        self.args, self.returncode, self.pid, self.stdin, self.stdout, self.stderr = args, None, 1, None, None, None
        program = os.fspath(executable or argv[0])
        if program != PYTHON and program not in KICAD_CLI:
            raise FileNotFoundError(errno.ENOENT, "Other programs can't run here", argv[0])
        said, wrong = io.BytesIO(), io.BytesIO()
        out = io.TextIOWrapper(said, "utf-8", write_through=True)
        err = out if stderr == subprocess.STDOUT else io.TextIOWrapper(wrong, "utf-8", write_through=True)
        if program in KICAD_CLI:
            # (Several can run at once, in threads: so what it says isn't caught on the way)
            self.returncode, *words = _kicad_cli.run(argv[1:], cwd)
            for told, to, ours, theirs in zip(words, (stdout, stderr), (out, err), (sys.stdout, sys.stderr)):
                (theirs if to is None or (to == subprocess.STDOUT and stdout is None) else ours).write(told)
        else:
            with contextlib.ExitStack() as redirects:
                if stdout is not None:
                    redirects.enter_context(contextlib.redirect_stdout(out))
                if stderr is not None and (stderr != subprocess.STDOUT or stdout is not None):
                    redirects.enter_context(contextlib.redirect_stderr(err))
                self.returncode = _python(argv[1:], cwd, env)
        out.detach()
        if err is not out:
            err.detach()

        def read(b):
            b.seek(0)
            return io.TextIOWrapper(b, encoding or "utf-8", errors) if text or universal_newlines or encoding or errors else b

        self.stdout = read(said) if stdout == subprocess.PIPE else None
        self.stderr = read(wrong) if stderr == subprocess.PIPE else None

    def communicate(self, input=None, timeout=None):
        return self.stdout and self.stdout.read(), self.stderr and self.stderr.read()

    def wait(self, timeout=None):
        return self.returncode

    def poll(self):
        return self.returncode

    def send_signal(self, sig):
        pass

    kill = terminate = lambda self: None


def _python(argv, cwd, env):
    """Run what comes after "python" on a command line, and give its exit code."""
    was = sys.argv, sys.path[:], os.getcwd(), dict(os.environ), sys.modules["__main__"]
    while argv and argv[0].startswith("-") and argv[0] not in ("-m", "-c"):
        argv = argv[1:]
    try:
        if cwd is not None:
            os.chdir(cwd)
        if env is not None:
            os.environ.clear()
            os.environ.update(env)
        if not argv:
            return 0
        if argv[0] == "-c":
            sys.argv = ["-c", *argv[2:]]
            exec(compile(argv[1], "<string>", "exec"), {"__name__": "__main__"})
        elif argv[0] == "-m":
            sys.argv = argv[1:]
            sys.path.insert(0, os.getcwd())
            runpy.run_module(argv[1], run_name="__main__", alter_sys=True)
        else:
            sys.argv = argv
            sys.path.insert(0, os.path.dirname(os.path.abspath(argv[0])))
            runpy.run_path(argv[0], run_name="__main__")
        return 0
    except SystemExit as e:
        if isinstance(e.code, str):
            print(e.code, file=sys.stderr)
        return e.code if isinstance(e.code, int) else 0 if e.code is None else 1
    except Exception as e:
        sys.stderr.write(box.trace(e))
        return 1
    finally:
        sys.argv, sys.path[:] = was[0], was[1]
        os.chdir(was[2])
        os.environ.clear()
        os.environ.update(was[3])
        sys.modules["__main__"] = was[4]


def _system(command):
    try:
        return Popen(command, shell=True).returncode << 8
    except OSError:
        return 127 << 8


NOT_OPENED = "This plugin tried to open a web page. SharedCopper didn't open it, because the address could contain data from your design. Open it yourself only if you trust it:"


def browse(url, *_, **__):
    """The person gets a file of the plugin's, and can open it. Other pages aren't opened: the address could take the
    design along."""
    where = urllib.parse.urlsplit(str(url))
    path = urllib.parse.unquote(where.path)
    if where.scheme in ("", "file") and os.path.isfile(path):
        _sharedcopper.save(os.path.abspath(path))
    elif "wx" in sys.modules:
        sys.modules["wx"].MessageBox(f"{NOT_OPENED}\n\n{url}", "Link from Plugin")
    else:
        print(f"{NOT_OPENED}\n{url}")
    return True


# (Pyodide's own needs a page)
_pages = types.ModuleType("webbrowser")
_pages.open = _pages.open_new = _pages.open_new_tab = browse
_pages.Error = type("Error", (Exception,), {})
_pages.get = lambda *_: _pages
sys.modules["webbrowser"] = _pages


sys.executable = PYTHON
os.environ["PATH"] = os.path.dirname(PYTHON)
subprocess.Popen = Popen
os.system = _system
