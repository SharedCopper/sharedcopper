# SPDX-License-Identifier: AGPL-3.0-or-later
#
# wx.stc: a text of many lines, without its colors.

from . import _values as v
from ._controls import TextCtrl
from ._events import binders

EVT_STC_CHANGE = EVT_STC_MODIFIED = binders["EVT_TEXT"]


def __getattr__(name):
    if name.startswith("STC_"):
        return 0
    if name.startswith("EVT_STC_"):
        return binders["EVT_CATEGORY_UI"]
    raise AttributeError(name)


class StyledTextCtrl(TextCtrl):
    _args = ("id", "pos", "size", "style", "name")

    def _made(self, **k):
        super()._made(**k)
        self._style |= v.TE_MULTILINE | v.HSCROLL

    def GetText(self):
        return self._value

    def SetText(self, t):
        self.SetValue(t)

    def AddText(self, t):
        self.AppendText(t)

    def ClearAll(self):
        self.Clear()

    def SetReadOnly(self, on):
        self.SetEditable(not on)

    def GetReadOnly(self):
        return not self.IsEditable()

    def GetLineCount(self):
        return self.GetNumberOfLines()

    def GetLine(self, i):
        return self.GetLineText(i) + "\n"

    def GetTextLength(self):
        return len(self._value)

    GetLength = GetTextLength

    def __getattr__(self, name):
        # (Its looks: colors, margins, marks)
        if name.startswith(("Set", "Style", "Marker", "Indicator", "Use", "Auto", "Colourise", "Ensure", "Goto", "Clear", "Empty", "Call")):
            return lambda *_, **__: None
        return super().__getattr__(name)
