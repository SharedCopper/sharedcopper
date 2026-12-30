# SPDX-License-Identifier: AGPL-3.0-or-later
#
# One edit of three: the tracks of a net get wider, a text is added, and a commit that is dropped leaves nothing.

import sys
import time

from helper import WIDTH, say
from kipy import KiCad
from kipy.board_types import BoardText
from kipy.geometry import Vector2
from kipy.proto.board.board_types_pb2 import BoardLayer

board = KiCad().get_board()
net = next(t.net for t in board.get_tracks() if t.net.name)
mine = [t for t in board.get_tracks() if t.net == net]

dropped = board.begin_commit()
board.remove_items(mine)
board.drop_commit(dropped)

commit = board.begin_commit()
for t in mine:
    t.width = WIDTH
board.update_items(mine)
text = BoardText()
text.value = "From Python"
text.position = Vector2.from_xy(100_000_000, 100_000_000)
text.layer = BoardLayer.BL_F_SilkS
made = board.create_items(text)
time.sleep(0.3)
board.push_commit(commit, "Widen a net")
board.add_to_selection(made)
say(f"{len(mine)} tracks of {net.name}, {sys.argv[1:]}")
