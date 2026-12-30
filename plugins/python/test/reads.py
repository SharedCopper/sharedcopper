# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Reads of a board with kicad-python, each with what came back or why it didn't.

from kipy import KiCad
from kipy.proto.board.board_types_pb2 import BoardLayer

kicad = KiCad()
board = kicad.get_board()
project = board.get_project()
some = board.get_tracks()[0]


def one(name, call, show=lambda v: len(v)):
    try:
        print(name, show(call()))
    except Exception as e:
        print(name, "FAILED", type(e).__name__, e)


one("version", kicad.get_version, lambda v: v.major)
one("ping", kicad.ping, str)
one("project", lambda: project.name, str)
for what in "tracks vias pads footprints shapes dimensions text zones groups nets selection stackup".split():
    call = getattr(board, f"get_{what}")
    one(what, call, (lambda v: len(v.layers)) if what == "stackup" else len)
one("by net", lambda: board.get_items_by_net(some.net))
one("connected", lambda: board.get_connected_items(some))
one("by id", lambda: board.get_items_by_id(some.id))
one("copper layers", board.get_copper_layer_count, str)
one("layer name", lambda: board.get_layer_name(BoardLayer.BL_F_Cu), str)
one("net classes", project.get_net_classes)
one("class of a net", lambda: board.get_netclass_for_nets(some.net), len)
one("text variables", project.get_text_variables, lambda v: "ok")
one("expand", lambda: board.expand_text_variables("${LAYER} a"), str)
one("title block", board.get_title_block_info, lambda v: "ok")
one("box", lambda: board.get_item_bounding_box(some), lambda b: b.size.x > 0)
one("pad shapes", lambda: board.get_pad_shapes_as_polygons(board.get_pads()[0]), lambda v: "ok")
one("hit", lambda: board.hit_test(some, some.start), str)
one("as string", board.get_as_string, lambda s: s[:10])
one("graphics", board.get_graphics_defaults)
one("visible layers", board.get_visible_layers)
one("active layer", board.get_active_layer, str)
one("origin", lambda: board.get_origin(1), str)
board.set_visible_layers([BoardLayer.BL_F_Cu, BoardLayer.BL_B_Cu])
board.set_active_layer(BoardLayer.BL_B_Cu)
one("layers now", board.get_visible_layers)
one("active now", board.get_active_layer, lambda v: v == BoardLayer.BL_B_Cu)
