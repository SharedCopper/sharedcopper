# SPDX-License-Identifier: AGPL-3.0-or-later
#
# What plugins keep for their next start, in the places where they do; and what they make each time.

import json
import os
from pathlib import Path

import wx

here = Path(__file__).parent
places = {
    "config folder": Path.home() / ".config" / "track-tools" / "settings.json",
    "home": Path.home() / "track_tools_settings.ini",
    "its own folder": here / "config.json",
}
for name, path in places.items():
    print(name, path.read_text(encoding="utf-8") if path.exists() else "nothing")
config = wx.Config("Track Tools")
print("wx", config.ReadInt("/window/width", 0), config.Read("name", "nothing"))
print("cache", (Path.home() / ".cache" / "big.json").exists())

for name, path in places.items():
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"µm": 250}, ensure_ascii=False), encoding="utf-8")
config.WriteInt("/window/width", 640)
config.Write("name", "Ω")
os.makedirs(Path.home() / ".cache", exist_ok=True)
(Path.home() / ".cache" / "big.json").write_text("again")
Path("result.csv").write_text("a,b\n")
print("written")
