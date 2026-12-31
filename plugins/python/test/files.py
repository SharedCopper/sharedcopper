# SPDX-License-Identifier: AGPL-3.0-or-later
#
# The project's files, for a program that reads them itself, and one that it writes beside them.

import os
import re
import webbrowser
from pathlib import Path

from kipy import KiCad

board = KiCad().get_board()
folder = Path(board.get_project().path)
file = folder / board.name


def tracks():
    text = file.read_text(encoding="utf-8")
    return re.search(r"\(version (\d+)\)", text)[1], text.count("\n\t(segment")


print("there", file.exists(), folder.is_dir(), (folder / "nothing.kicad_pcb").exists())
print("kinds", *sorted({p.suffix for p in folder.iterdir() if p.is_file()}))
print("in a folder", os.path.getsize(folder / "libs" / "None.kicad_sym") > 0)
version, before = tracks()
print("version", version)

os.chdir(folder)
os.makedirs("out", exist_ok=True)
with open("out/tracks.html", "w") as f:
    f.write("<p>mine</p>")

commit = board.begin_commit()
some = next(t for t in board.get_tracks() if type(t).__name__ == "Track")
board.remove_items(some)
board.push_commit(commit, "One less")
print("one less", tracks()[1] - before)
print("still mine", Path("out/tracks.html").read_text())
print("opened", webbrowser.open((folder / "out" / "tracks.html").as_uri()))
board.save()
board.save_as("out/copy.kicad_pcb")
try:
    board.save_as("out/copy.kicad_pcb")
except Exception as e:
    print("not over it", e)
print("a copy", sorted(p.name for p in Path("out").iterdir()), Path("out/copy.kicad_pcb").read_text(encoding="utf-8").count("\n\t(segment") - tracks()[1])
board.interactive_move(board.get_footprints()[0].id)
print("moving", len(board.get_selection()))
