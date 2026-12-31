# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Waiting, in a plugin's box: there is one interpreter on one thread, and the browser holds a program that waits
# (WebAssembly's JSPI) while others go on. So a plugin's threads run here as programs that take turns: one goes on until
# it waits, for KiCad, for a lock, or for time to pass. What Python has for threads (threading, queue,
# concurrent.futures) works on that.

import _thread
import _threading_local
import asyncio
import itertools
import os
import queue
import sys
import threading
import time
import traceback

import _sharedcopper
from pyodide.ffi import create_proxy, run_sync

# Where the plugin's files are
HOME = "/plugin"
MAIN = threading.get_ident()
_idents = itertools.count(MAIN + 1)
_now = MAIN
# Threads of a program that is over
_over = set()


# Files that a plugin has from the person, or gave them already: path -> when it was written
known = {}


def brought(path):
    known[path] = os.stat(path).st_mtime_ns


def trace(e):
    """Where in the plugin it went wrong, without what is ours above it."""
    tb = e.__traceback__
    while tb and not tb.tb_frame.f_code.co_filename.startswith(HOME):
        tb = tb.tb_next
    return "".join(traceback.format_exception(type(e), e, tb or e.__traceback__))


def ident():
    return _now


def wait(what):
    """Wait for @a what, and let the others go on."""
    global _now
    me = _now
    _leave(me)
    try:
        return run_sync(what)
    finally:
        _now = me
        _leave(me)


def _leave(me):
    if me in _over:
        raise SystemExit


def sleep(seconds):
    if seconds < 0:
        raise ValueError("sleep length must be non-negative")
    wait(asyncio.sleep(seconds))


class Lock:
    def __init__(self):
        self._held = False
        self._waiting = []

    def acquire(self, blocking=True, timeout=-1):
        end = None if timeout is None or timeout < 0 else time.monotonic() + timeout
        while self._held:
            left = None if end is None else end - time.monotonic()
            if not blocking or (left is not None and left <= 0):
                return False
            loop = asyncio.get_event_loop()
            turn = loop.create_future()
            self._waiting.append(turn)
            timer = None if left is None else loop.call_later(left, lambda: turn.done() or turn.set_result(None))
            try:
                wait(turn)
            finally:
                if turn in self._waiting:
                    self._waiting.remove(turn)
                if timer:
                    timer.cancel()
        self._held = True
        return True

    def release(self):
        if not self._held:
            raise RuntimeError("release unlocked lock")
        self._held = False
        while self._waiting:
            turn = self._waiting.pop(0)
            if not turn.done():
                turn.set_result(None)
                break

    def locked(self):
        return self._held

    def __enter__(self):
        return self.acquire()

    def __exit__(self, *_):
        self.release()

    def _at_fork_reinit(self):
        self.__init__()


def _start(self):
    if not self._initialized:
        raise RuntimeError("thread.__init__() not called")
    if self._started.is_set():
        raise RuntimeError("threads can only be started once")
    me = self._ident = next(_idents)
    self._done = Lock()
    self._done.acquire()
    threading._active[me] = self
    self._started.set()

    def program():
        global _now
        _now = me
        try:
            _leave(me)
            self.run()
        except SystemExit:
            pass
        except BaseException:
            threading.excepthook(threading.ExceptHookArgs([*sys.exc_info(), self]))
        finally:
            threading._active.pop(me, None)
            _over.discard(me)
            self._done.release()
            _now = MAIN
            proxy.destroy()

    proxy = create_proxy(program)
    _sharedcopper.thread(proxy)


def _wrong(args):
    if args.exc_type is not SystemExit:
        _sharedcopper.problem(f"Error in {f'thread {args.thread.name}' if args.thread else 'a thread'}:\n{trace(args.exc_value)}".rstrip())


def _join(self, timeout=None):
    if not self._started.is_set():
        raise RuntimeError("cannot join thread before it is started")
    if self._ident == _now:
        raise RuntimeError("cannot join current thread")
    if self._ident != MAIN and self._done.acquire(timeout=-1 if timeout is None else max(0, timeout)):
        self._done.release()


def _is_alive(self):
    return self._started.is_set() and (self._ident == MAIN or self._done.locked())


def finish():
    """The program is at its end: as Python does, wait for its threads, but not for those that are its daemons."""
    for t in list(threading._active.values()):
        if t._ident != MAIN and not t.daemon:
            t.join()
    stop()


def stop():
    """End what is left of the program's threads: each ends where it waits."""
    _over.update(i for i in threading._active if i != MAIN)


time.sleep = sleep
_thread.allocate_lock = threading._allocate_lock = threading.Lock = Lock
threading._CRLock = None
_thread.get_ident = threading.get_ident = ident
threading.excepthook = _wrong
threading.Thread.start = _start
threading.Thread.join = _join
threading.Thread.is_alive = _is_alive
threading.local = _threading_local.local
threading._active_limbo_lock = threading.RLock()
threading._shutdown_locks_lock = Lock()
queue.SimpleQueue = queue._PySimpleQueue
