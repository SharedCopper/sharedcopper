# SPDX-License-Identifier: AGPL-3.0-or-later
#
# wx.xrc: the Python code that wxFormBuilder writes imports it, without a use for it.


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    raise AttributeError(f"wx.xrc.{name} isn't available here: windows from XRC files aren't supported")
