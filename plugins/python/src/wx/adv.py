# SPDX-License-Identifier: AGPL-3.0-or-later
#
# wx.adv: what plugins use of it.

from . import _values as v
from ._controls import BitmapComboBox, HyperlinkCtrl, OwnerDrawnComboBox, TextCtrl  # noqa: F401
from ._dialogs import MessageBox
from ._events import CommandEvent, EvtHandler, binders
from ._windows import Frame

EVT_HYPERLINK = binders["EVT_HYPERLINK"]
EVT_DATE_CHANGED = binders["EVT_DATE_CHANGED"]
HL_DEFAULT_STYLE, HL_ALIGN_LEFT, HL_ALIGN_CENTRE, HL_ALIGN_RIGHT, HL_CONTEXTMENU = 0x200A, 2, 8, 4, 1
SPLASH_CENTRE_ON_SCREEN, SPLASH_TIMEOUT, SPLASH_NO_CENTRE, SPLASH_NO_TIMEOUT = 2, 4, 0, 0
HyperlinkEvent = CommandEvent


class AboutDialogInfo:
    def __init__(self):
        self.k = {}

    def __getattr__(self, name):
        if name.startswith(("Set", "Add")):
            return lambda *a: self.k.__setitem__(name[3:], a[0] if a else None)
        if name.startswith("Get"):
            return lambda: self.k.get(name[3:], "")
        raise AttributeError(name)


def AboutBox(info, parent=None):
    k = info.k
    said = [" ".join(str(k[n]) for n in ("Name", "Version") if k.get(n)), *(str(k[n]) for n in ("Description", "Copyright", "WebSite", "Licence", "License") if k.get(n))]
    MessageBox("\n\n".join(s for s in said if s), "About", v.OK, parent)


GenericAboutBox = AboutBox


class SplashScreen(Frame):
    """There is nothing to wait for."""

    def __init__(self, *_, **__):
        super().__init__(None)

    def Show(self, show=True):
        return False


class Sound:
    def __init__(self, *_):
        pass

    def Play(self, *_):
        return False

    def IsOk(self):
        return False


class NotificationMessage(EvtHandler):
    def __init__(self, title="", message="", parent=None, flags=0):
        super().__init__()
        self.title, self.message = title, message

    def Show(self, *_):
        print(f"{self.title}: {self.message}" if self.title else self.message)
        return True

    def SetTitle(self, t):
        self.title = t

    def SetMessage(self, m):
        self.message = m

    def _none(self, *_):
        return True

    SetParent = SetFlags = SetIcon = Close = AddAction = UseTaskBarIcon = _none


class TaskBarIcon(EvtHandler):
    @staticmethod
    def IsAvailable():
        return False

    def _none(self, *_):
        return False

    SetIcon = RemoveIcon = Destroy = IsIconInstalled = PopupMenu = _none


DatePickerCtrl = TextCtrl
