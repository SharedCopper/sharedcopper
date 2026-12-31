# SPDX-License-Identifier: AGPL-3.0-or-later
#
# A plugin's settings. The box's disk goes with the box, so what a program keeps on it for its next start is given to
# main.ts, which keeps it in the person's browser and puts it back before a program starts.

import json
import os
import re

from _box import HOME

PERSON = "/home/python"
# In the person's folder, those that begin with a dot are for settings. These two are for what can be made again.
AGAIN = (".cache", ".matplotlib")
NAMED = re.compile(r"(settings|config|cfg|preferences|prefs)[^/]*\.(json|ini|cfg|conf|toml|ya?ml|txt|xml)$", re.I)
# Characters: of one file, and of all
MOST, ALL = 100_000, 400_000

# The plugin's own files as they came
_came = {}


def _look(place):
    for folder, folders, names in os.walk(place):
        folders[:] = [f for f in folders if f != "__pycache__" and f not in AGAIN]
        for name in names:
            yield os.path.join(folder, name)


def came():
    """The plugin's files are there, and none of its programs ran."""
    _came.update({p: os.stat(p).st_mtime_ns for p in _look(HOME)})


def is_setting(path):
    if NAMED.search(os.path.basename(path)):
        return path.startswith((PERSON + "/", HOME + "/"))
    return path.startswith(PERSON + "/.")


def settings():
    """What is to be kept, as JSON: texts by path. The small files first, should it be too much."""
    kept, left = {}, ALL
    found = [p for place in (PERSON, HOME) for p in _look(place) if is_setting(p) and _came.get(p) != os.stat(p).st_mtime_ns]
    for path in sorted(found, key=lambda p: (os.path.getsize(p), p)):
        if os.path.getsize(path) > min(MOST, left):
            break
        try:
            with open(path, encoding="utf-8", newline="") as f:
                kept[path] = f.read()
        except UnicodeDecodeError:
            continue
        left -= len(kept[path]) + len(path)
    return json.dumps(kept, sort_keys=True)


def put_back(text):
    for path, was in json.loads(text).items():
        if is_setting(os.path.normpath(path)):
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "w", encoding="utf-8", newline="") as f:
                f.write(was)
