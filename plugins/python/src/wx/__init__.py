# SPDX-License-Identifier: AGPL-3.0-or-later
#
# What stands in for wxPython in a plugin's box, where there is no desktop: a plugin makes its windows as it always does,
# and the app shows them as its own panels, with its own controls (_view.py). It has what the plugins in KiCad's catalog
# use. A name that isn't here is an error that says so, rather than something that quietly does nothing.

import json as _json
import os as _os
import sys as _sys

import _sharedcopper
from _processes import browse as LaunchDefaultBrowser  # noqa: F401

from . import _values as _v
from ._controls import *  # noqa: F403
from ._controls import STOCK as _STOCK
from ._dialogs import *  # noqa: F403
from ._events import *  # noqa: F403
from ._events import binders as _binders
from ._events import loop as _loop
from ._paint import *  # noqa: F403
from ._values import *  # noqa: F403
from ._windows import *  # noqa: F403

__version__ = _v.VERSION_STRING
globals().update(_binders)


def __getattr__(name):
    if name.startswith("__"):
        raise AttributeError(name)
    if name in ("adv", "grid", "stc", "xrc", "lib"):
        import importlib

        return importlib.import_module(f"wx.{name}")
    raise AttributeError(f"wx.{name} isn't available in SharedCopper's stand-in for wxPython")


def version():
    return f"{_v.VERSION_STRING} sharedcopper (phoenix)"


def GetStockLabel(id_, *_):
    return _STOCK.get(id_, "")


# ---- The desktop, as far as a browser's page has one


class SystemAppearance:
    def IsDark(self):
        return False

    IsUsingDarkBackground = AreAppsDark = IsSystemDark = IsDark

    def GetName(self):
        return ""


class SystemSettings:
    @staticmethod
    def GetColour(i):
        return _v.Colour(_SYSTEM.get(i, "white"))

    @staticmethod
    def GetFont(_=0):
        return _v.Font()

    @staticmethod
    def GetMetric(i, win=None):
        return {_v.SYS_SCREEN_X: 1600, _v.SYS_SCREEN_Y: 1000}.get(i, 16)

    @staticmethod
    def GetAppearance():
        return SystemAppearance()

    @staticmethod
    def HasFeature(_):
        return False


_SYSTEM = {
    _v.SYS_COLOUR_WINDOWTEXT: "black", _v.SYS_COLOUR_BTNTEXT: "black", _v.SYS_COLOUR_MENUTEXT: "black", _v.SYS_COLOUR_LISTBOXTEXT: "black", _v.SYS_COLOUR_CAPTIONTEXT: "black", _v.SYS_COLOUR_INFOTEXT: "black",
    _v.SYS_COLOUR_GRAYTEXT: "#808080", _v.SYS_COLOUR_HIGHLIGHT: "#2060c0", _v.SYS_COLOUR_HOTLIGHT: "#2060c0", _v.SYS_COLOUR_BTNSHADOW: "#a0a0a0", _v.SYS_COLOUR_BTNFACE: "#f0f0f0", _v.SYS_COLOUR_MENU: "#f0f0f0",
}  # fmt: skip


class Display:
    def __init__(self, *_, **__):
        pass

    @staticmethod
    def GetCount():
        return 1

    @staticmethod
    def GetFromWindow(_):
        return 0

    @staticmethod
    def GetFromPoint(_):
        return 0

    def GetClientArea(self):
        return _v.Rect(0, 0, 1600, 1000)

    GetGeometry = GetClientArea

    def IsPrimary(self):
        return True

    def IsOk(self):
        return True

    def GetPPI(self):
        return _v.Size(96, 96)

    def GetScaleFactor(self):
        return 1.0


def GetDisplaySize():
    return _v.Size(1600, 1000)


def GetClientDisplayRect():
    return _v.Rect(0, 0, 1600, 1000)


def GetDisplayPPI():
    return _v.Size(96, 96)


def GetMousePosition():
    return _v.Point(0, 0)


class MouseState:
    def GetPosition(self):
        return _v.Point(0, 0)

    def LeftIsDown(self):
        return False

    RightIsDown = ControlDown = ShiftDown = AltDown = CmdDown = LeftIsDown


def GetMouseState():
    return MouseState()


def GetKeyState(_):
    return False


class ArtProvider:
    @staticmethod
    def GetBitmap(id_="", client="", size=None):
        b = _v.Bitmap(16, 16)
        b.name = str(id_).removeprefix("wxART_").replace("_", " ").title()
        return b

    GetBitmapBundle = GetBitmap

    @staticmethod
    def GetIcon(*_):
        return _v.Icon()

    @staticmethod
    def Push(_):
        pass

    @staticmethod
    def GetSizeHint(*_):
        return _v.Size(16, 16)

    GetNativeSizeHint = GetDIPSizeHint = GetSizeHint


class ImageHandler_:
    pass


def InitAllImageHandlers():
    pass


# ---- Words


class Log:
    level = 6

    @staticmethod
    def reset():
        Log.level = 6

    @staticmethod
    def SetActiveTarget(_=None):
        return None

    @staticmethod
    def GetActiveTarget():
        return Log()

    @staticmethod
    def SetLogLevel(n):
        Log.level = n

    @staticmethod
    def GetLogLevel():
        return Log.level

    @staticmethod
    def EnableLogging(on=True):
        return True

    @staticmethod
    def FlushActive():
        pass

    SetVerbose = SetTimestamp = DisableTimestamp = Suspend = Resume = staticmethod(lambda *_: None)


class LogNull:
    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass


LogStderr = LogBuffer = LogGui = LogWindow = LogTextCtrl = LogNull


def LogMessage(s, *a):
    print(s % a if a else s, file=_sys.stderr)


LogWarning = LogStatus = LogInfo = LogDebug = LogVerbose = LogGeneric = LogMessage


def LogError(s, *a):
    from ._events import CallAfter

    CallAfter(MessageBox, s % a if a else s, "Error", _v.OK | _v.ICON_ERROR)  # noqa: F405


LogFatalError = LogSysError = LogError


def GetTranslation(s, *_):
    return s


class Locale:
    def __init__(self, *_, **__):
        pass

    def _none(self, *_, **__):
        return True

    Init = AddCatalog = AddCatalogLookupPathPrefix = IsOk = IsLoaded = _none

    def GetCanonicalName(self):
        return "en_US"

    GetName = GetSysName = GetCanonicalName

    def GetString(self, s, *_):
        return s

    @staticmethod
    def GetSystemLanguage():
        return _v.LANGUAGE_ENGLISH_US

    @staticmethod
    def GetLanguageInfo(_):
        return None

    @staticmethod
    def AddCatalogLookupPathPrefix_(_):
        pass


def Bell():
    pass


# ---- The person's computer: files that go to them, a text to copy


class StandardPaths:
    @staticmethod
    def Get():
        return StandardPaths()

    def GetUserConfigDir(self):
        return _made("/home/python/.config")

    GetUserDataDir = GetUserLocalDataDir = GetConfigDir = GetDataDir = GetUserConfigDir

    def GetTempDir(self):
        return "/tmp"

    def GetDocumentsDir(self):
        return _made("/home/python")

    GetAppDocumentsDir = GetDocumentsDir

    def GetExecutablePath(self):
        return _sys.executable or "python"

    def GetResourcesDir(self):
        return "/plugin"

    GetPluginsDir = GetInstallPrefix = GetResourcesDir


def _made(path):
    _os.makedirs(path, exist_ok=True)
    return path


class ConfigBase:
    """A program's settings, in a file of their own (_kept.py)."""

    _one = None

    def __init__(self, appName="", vendorName="", localFilename="", *_, **__):
        name = "".join(c if c.isalnum() or c in "-_." else "_" for c in localFilename or appName or "settings")
        self.file, self.at = f"{_made('/home/python/.config/wx')}/{name}.json", "/"
        self.k = {}
        if _os.path.isfile(self.file):
            with open(self.file, encoding="utf-8") as f:
                self.k = _json.load(f)

    def _keep(self):
        with open(self.file, "w", encoding="utf-8") as f:
            _json.dump(self.k, f, default=str)
        return True

    def _name(self, key):
        return key if key.startswith("/") else f"{self.at.rstrip('/')}/{key}"

    def Read(self, key, default=""):
        return str(self.k.get(self._name(key), default))

    def ReadInt(self, key, default=0):
        return int(self.k.get(self._name(key), default))

    def ReadFloat(self, key, default=0.0):
        return float(self.k.get(self._name(key), default))

    def ReadBool(self, key, default=False):
        return bool(self.k.get(self._name(key), default))

    def Write(self, key, value):
        self.k[self._name(key)] = value
        return self._keep()

    WriteInt = WriteFloat = WriteBool = Write

    def HasEntry(self, key):
        return self._name(key) in self.k

    def Exists(self, key):
        return any(k.startswith(self._name(key)) for k in self.k)

    HasGroup = Exists

    def DeleteEntry(self, key, *_):
        was = self.k.pop(self._name(key), None)
        return self._keep() and was is not None

    def DeleteGroup(self, key):
        at = self._name(key)
        self.k = {k: x for k, x in self.k.items() if not k.startswith(at)}
        return self._keep()

    def DeleteAll(self):
        self.k = {}
        return self._keep()

    def SetPath(self, p):
        self.at = p if p.startswith("/") else self._name(p)

    def GetPath(self):
        return self.at

    def Flush(self, *_):
        return True

    @classmethod
    def Get(cls, *_):
        ConfigBase._one = ConfigBase._one or cls()
        return ConfigBase._one

    @staticmethod
    def Set(c):
        was, ConfigBase._one = ConfigBase._one, c
        return was


Config = FileConfig = ConfigBase


class DataObject:
    def __init__(self, *_):
        self.data = None


class TextDataObject(DataObject):
    def __init__(self, text=""):
        self.data = text

    def GetText(self):
        return self.data

    def SetText(self, t):
        self.data = t

    def GetTextLength(self):
        return len(self.data)


class BitmapDataObject(DataObject):
    pass


class FileDataObject(DataObject):
    def GetFilenames(self):
        return []

    def AddFile(self, _):
        pass


class DataFormat:
    def __init__(self, what=1):
        self.what = what


DF_INVALID, DF_TEXT, DF_BITMAP, DF_UNICODETEXT, DF_FILENAME, DF_HTML = 0, 1, 2, 13, 15, 30


class DropTarget:
    def __init__(self, *_):
        pass

    def SetDataObject(self, _):
        pass


FileDropTarget = TextDropTarget = DropTarget


class Clipboard:
    @staticmethod
    def Get():
        return TheClipboard

    def Open(self):
        return True

    def Close(self):
        pass

    def IsOpened(self):
        return False

    def Flush(self):
        return True

    def Clear(self):
        pass

    def SetData(self, data):
        import _box as box

        return isinstance(data, TextDataObject) and bool(box.wait(_sharedcopper.copy(str(data.data))))

    AddData = SetData

    def GetData(self, _):
        return False

    def IsSupported(self, _):
        return False

    def UsePrimarySelection(self, *_):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass


TheClipboard = Clipboard()


def LaunchDefaultApplication(document, *_):
    """The browser opens no files of a plugin's; the person gets it, and can open it."""
    if not _os.path.isfile(document):
        return False
    _sharedcopper.save(_os.fspath(document))
    return True


def Execute(*_, **__):
    return -1 if _[1:] and _[1] else 0


def Shell(*_):
    return False


def GetUserId():
    return "python"


GetUserName = GetHostName = GetFullHostName = GetUserId


def GetHomeDir():
    return "/home/python"


GetUserHome = GetHomeDir


def GetOsVersion(*_):
    return 0, 0, 0


def GetOsDescription():
    return "SharedCopper"


def GetProcessId():
    return 1


class SingleInstanceChecker:
    def __init__(self, *_, **__):
        pass

    def IsAnotherRunning(self):
        return False

    def Create(self, *_):
        return True


class BusyCursor:
    def __enter__(self):
        _loop.show()
        return self

    def __exit__(self, *_):
        pass


class WindowDisabler:
    def __init__(self, *_):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *_):
        pass


WindowUpdateLocker = WindowDisabler


def BeginBusyCursor(*_):
    _loop.show()


def EndBusyCursor():
    pass


def IsBusy():
    return False


def SetCursor(_):
    pass


class AcceleratorEntry:
    def __init__(self, *_, **__):
        pass


AcceleratorTable = AcceleratorEntry


class StockGDI:
    pass


# (from wx import *, and dir(wx), have what the rest of it has)
__all__ = [n for n in globals() if not n.startswith("_")] + ["_"]
_ = GetTranslation
