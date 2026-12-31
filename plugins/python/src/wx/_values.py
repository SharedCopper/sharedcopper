# SPDX-License-Identifier: AGPL-3.0-or-later
#
# wxPython's constants and small values (sizes, colors, fonts, pictures).

import base64
import colorsys
import os
import struct
import zlib

# ---- Constants, as wxWidgets has them

ID_ANY = -1
ID_NONE = -3
ID_LOWEST, ID_HIGHEST = 4999, 5999
_IDS = (
    "OPEN CLOSE NEW SAVE SAVEAS REVERT EXIT UNDO REDO HELP PRINT PRINT_SETUP PAGE_SETUP PREVIEW ABOUT HELP_CONTENTS "
    "HELP_INDEX HELP_SEARCH HELP_COMMANDS HELP_PROCEDURES HELP_CONTEXT CLOSE_ALL PREFERENCES"
)
for _i, _n in enumerate(_IDS.split()):
    globals()[f"ID_{_n}"] = 5000 + _i
for _i, _n in enumerate("EDIT CUT COPY PASTE CLEAR FIND DUPLICATE SELECTALL DELETE REPLACE REPLACE_ALL PROPERTIES".split()):
    globals()[f"ID_{_n}"] = 5030 + _i
for _i, _n in enumerate("OK CANCEL APPLY YES NO STATIC FORWARD BACKWARD DEFAULT MORE SETUP RESET CONTEXT_HELP YESTOALL NOTOALL ABORT RETRY IGNORE ADD REMOVE UP DOWN HOME REFRESH STOP INDEX".split()):
    globals()[f"ID_{_n}"] = 5100 + _i
for _i, _n in enumerate("BOLD ITALIC JUSTIFY_CENTER JUSTIFY_FILL JUSTIFY_RIGHT JUSTIFY_LEFT UNDERLINE INDENT UNINDENT ZOOM_100 ZOOM_FIT ZOOM_IN ZOOM_OUT UNDELETE EXECUTE INFO".split()):
    globals()[f"ID_{_n}"] = 5130 + _i
ID_OK, ID_CANCEL, ID_APPLY, ID_YES, ID_NO = range(5100, 5105)  # (For whoever reads this)
ID_CLOSE, ID_SAVE, ID_HELP, ID_RETRY, ID_ABORT, ID_IGNORE = 5001, 5003, 5009, 5116, 5115, 5117

NOT_FOUND = -1
DefaultCoord = -1
EmptyString = ""

HORIZONTAL, VERTICAL, BOTH = 4, 8, 12
LEFT, RIGHT, UP, DOWN = 0x10, 0x20, 0x40, 0x80
TOP, BOTTOM, WEST, EAST, NORTH, SOUTH, ALL = 0x40, 0x80, 0x10, 0x20, 0x40, 0x80, 0xF0
EXPAND = GROW = 0x2000
SHAPED = 0x4000
FIXED_MINSIZE = 0x8000
RESERVE_SPACE_EVEN_IF_HIDDEN = 2
STRETCH_NOT = 0
ALIGN_NOT = ALIGN_LEFT = ALIGN_TOP = 0
ALIGN_CENTER_HORIZONTAL = ALIGN_CENTRE_HORIZONTAL = 0x100
ALIGN_RIGHT = 0x200
ALIGN_BOTTOM = 0x400
ALIGN_CENTER_VERTICAL = ALIGN_CENTRE_VERTICAL = 0x800
ALIGN_CENTER = ALIGN_CENTRE = 0x900
CENTER = CENTRE = 1
CENTER_ON_SCREEN = CENTRE_ON_SCREEN = 2

YES, OK, NO, CANCEL, APPLY, CLOSE = 2, 4, 8, 0x10, 0x20, 0x40
YES_NO = 10
OK_DEFAULT = YES_DEFAULT = 0
NO_DEFAULT = 0x80
HELP = 0x1000
CANCEL_DEFAULT = 0x80000000
ICON_EXCLAMATION = ICON_WARNING = 0x100
ICON_HAND = ICON_ERROR = ICON_STOP = 0x200
ICON_QUESTION = 0x400
ICON_INFORMATION = 0x800
ICON_ASTERISK = 0x800
ICON_AUTH_NEEDED = 0x80000
ICON_NONE = 0x40000
ICON_MASK = 0xF00

BORDER_DEFAULT = 0
BORDER_NONE = NO_BORDER = 0x200000
BORDER_STATIC = STATIC_BORDER = 0x1000000
BORDER_SIMPLE = SIMPLE_BORDER = 0x2000000
BORDER_RAISED = RAISED_BORDER = 0x4000000
BORDER_SUNKEN = SUNKEN_BORDER = 0x8000000
BORDER_THEME = BORDER_DOUBLE = 0x10000000
BORDER_MASK = 0x1F200000
VSCROLL, HSCROLL = 0x80000000, 0x40000000
CLIP_CHILDREN, TAB_TRAVERSAL, WANTS_CHARS = 0x400000, 0x80000, 0x40000
TRANSPARENT_WINDOW, ALWAYS_SHOW_SB, FULL_REPAINT_ON_RESIZE, NO_FULL_REPAINT_ON_RESIZE = 0x100000, 0x800000, 0x10000, 0
CLIP_SIBLINGS = 0x20000000
WS_EX_VALIDATE_RECURSIVELY = 1

STAY_ON_TOP, ICONIZE, MAXIMIZE, MINIMIZE = 0x8000, 0x4000, 0x2000, 0x4000
CLOSE_BOX, MAXIMIZE_BOX, MINIMIZE_BOX, SYSTEM_MENU, CAPTION, RESIZE_BORDER = 0x1000, 0x200, 0x400, 0x800, 0x20000000, 0x40
FRAME_NO_TASKBAR, FRAME_TOOL_WINDOW, FRAME_FLOAT_ON_PARENT, FRAME_SHAPED = 2, 4, 8, 0x10
DEFAULT_FRAME_STYLE = SYSTEM_MENU | RESIZE_BORDER | MINIMIZE_BOX | MAXIMIZE_BOX | CLOSE_BOX | CAPTION | CLIP_CHILDREN
DEFAULT_DIALOG_STYLE = CAPTION | SYSTEM_MENU | CLOSE_BOX
DIALOG_NO_PARENT, DIALOG_EX_CONTEXTHELP, DIALOG_EX_METAL = 0x20, 0x80, 0x40
DIALOG_ADAPTATION_MODE_ENABLED = 1

TE_NO_VSCROLL, TE_READONLY, TE_MULTILINE, TE_PROCESS_TAB = 2, 0x10, 0x20, 0x40
TE_LEFT, TE_CENTER, TE_CENTRE, TE_RIGHT = 0, 0x100, 0x100, 0x200
TE_RICH, TE_PROCESS_ENTER, TE_PASSWORD, TE_AUTO_URL, TE_NOHIDESEL = 0x80, 0x400, 0x800, 0x1000, 0x2000
TE_DONTWRAP, TE_CHARWRAP, TE_WORDWRAP, TE_BESTWRAP, TE_RICH2 = HSCROLL, 0x4000, 1, 0, 0x8000
ST_NO_AUTORESIZE, ST_ELLIPSIZE_START, ST_ELLIPSIZE_MIDDLE, ST_ELLIPSIZE_END = 1, 4, 8, 16
ELLIPSIZE_NONE, ELLIPSIZE_START, ELLIPSIZE_MIDDLE, ELLIPSIZE_END = 0, 1, 2, 3
BU_LEFT, BU_TOP, BU_RIGHT, BU_BOTTOM, BU_EXACTFIT, BU_NOTEXT, BU_AUTODRAW = 0x40, 0x80, 0x100, 0x200, 1, 2, 4
CHK_2STATE, CHK_3STATE, CHK_ALLOW_3RD_STATE_FOR_USER = 0x4000, 0x1000, 0x2000
CHK_UNCHECKED, CHK_CHECKED, CHK_UNDETERMINED = 0, 1, 2
CB_SIMPLE, CB_SORT, CB_READONLY, CB_DROPDOWN = 4, 8, 0x10, 0x20
LB_SORT, LB_SINGLE, LB_MULTIPLE, LB_EXTENDED, LB_NEEDED_SB, LB_ALWAYS_SB, LB_HSCROLL = 0x10, 0x20, 0x40, 0x80, 0x200, 0x400, HSCROLL
LB_DEFAULT, LB_TOP, LB_BOTTOM, LB_LEFT, LB_RIGHT = 0, 0x40, 0x80, 0x10, 0x20
RA_SPECIFY_COLS, RA_SPECIFY_ROWS, RA_HORIZONTAL, RA_VERTICAL = 4, 8, 4, 8
RB_GROUP, RB_SINGLE = 4, 8
SP_HORIZONTAL, SP_VERTICAL, SP_ARROW_KEYS, SP_WRAP = 4, 8, 0x4000, 0x2000
SL_HORIZONTAL, SL_VERTICAL, SL_AUTOTICKS, SL_LABELS, SL_MIN_MAX_LABELS, SL_VALUE_LABEL, SL_INVERSE = 4, 8, 0x10, 0xA0, 0x20, 0x80, 0x1000
SL_LEFT, SL_TOP, SL_RIGHT, SL_BOTTOM, SL_BOTH, SL_TICKS, SL_SELRANGE = 0x40, 0x80, 0x100, 0x200, 0x400, 0x10, 0x800
GA_HORIZONTAL, GA_VERTICAL, GA_SMOOTH, GA_PROGRESS, GA_TEXT = 4, 8, 0x20, 0x10, 0x40
LI_HORIZONTAL, LI_VERTICAL = 4, 8
NB_DEFAULT = BK_DEFAULT = 0
NB_TOP, NB_BOTTOM, NB_LEFT, NB_RIGHT, NB_MULTILINE, NB_FIXEDWIDTH = 0x10, 0x20, 0x40, 0x80, 0x100, 0x200
LB_ALIGN_MASK = BK_ALIGN_MASK = 0xF0
CP_DEFAULT_STYLE, CP_NO_TLW_RESIZE = 0x80004, 2
SP_NOBORDER, SP_3DBORDER, SP_3DSASH, SP_3D, SP_LIVE_UPDATE, SP_THIN_SASH, SP_NO_XP_THEME, SP_BORDER = 0, 0x200, 0x100, 0x300, 0x80, 0, 0x400, 0x200
SHOW_SB_NEVER, SHOW_SB_DEFAULT, SHOW_SB_ALWAYS = -1, 0, 1
LC_VRULES, LC_HRULES, LC_ICON, LC_SMALL_ICON, LC_LIST, LC_REPORT, LC_NO_HEADER, LC_SINGLE_SEL = 1, 2, 4, 8, 0x10, 0x20, 0x4000, 0x2000
LC_VIRTUAL, LC_EDIT_LABELS, LC_SORT_ASCENDING, LC_SORT_DESCENDING, LC_ALIGN_TOP, LC_ALIGN_LEFT = 0x200, 0x400, 0x8000, 0x10000, 0x40, 0x80
LIST_FORMAT_LEFT, LIST_FORMAT_RIGHT, LIST_FORMAT_CENTER, LIST_FORMAT_CENTRE = 0, 1, 2, 2
LIST_AUTOSIZE, LIST_AUTOSIZE_USEHEADER = -1, -2
LIST_NEXT_ABOVE, LIST_NEXT_ALL, LIST_NEXT_BELOW, LIST_NEXT_LEFT, LIST_NEXT_RIGHT = range(5)
LIST_STATE_DONTCARE, LIST_STATE_DROPHILITED, LIST_STATE_FOCUSED, LIST_STATE_SELECTED = 0, 1, 2, 4
LIST_MASK_STATE, LIST_MASK_TEXT, LIST_MASK_IMAGE, LIST_MASK_DATA, LIST_MASK_WIDTH, LIST_MASK_FORMAT = 1, 2, 4, 8, 0x20, 0x40
LIST_HITTEST_ONITEM = 0x2A0
IMAGE_LIST_NORMAL, IMAGE_LIST_SMALL, IMAGE_LIST_STATE = 0, 1, 2
TR_DEFAULT_STYLE, TR_HAS_BUTTONS, TR_NO_LINES, TR_HIDE_ROOT, TR_SINGLE, TR_MULTIPLE, TR_LINES_AT_ROOT, TR_FULL_ROW_HIGHLIGHT, TR_EDIT_LABELS = 9, 1, 4, 0x800, 0, 0x20, 8, 0x2000, 0x200
FD_OPEN, FD_SAVE, FD_OVERWRITE_PROMPT, FD_NO_FOLLOW, FD_FILE_MUST_EXIST, FD_MULTIPLE, FD_CHANGE_DIR, FD_PREVIEW, FD_SHOW_HIDDEN = 1, 2, 4, 8, 0x10, 0x20, 0x80, 0x100, 0x200
FD_DEFAULT_STYLE = FD_OPEN
DD_CHANGE_DIR, DD_DIR_MUST_EXIST, DD_NEW_DIR_BUTTON, DD_MULTIPLE = 0x100, 0x200, 0, 0x400
DD_DEFAULT_STYLE = DEFAULT_DIALOG_STYLE | RESIZE_BORDER
FLP_OPEN, FLP_SAVE, FLP_OVERWRITE_PROMPT, FLP_FILE_MUST_EXIST, FLP_USE_TEXTCTRL, FLP_SMALL, FLP_DEFAULT_STYLE = 0x400, 0x800, 0x1000, 0x2000, 2, 0x8000, 0x2402
DIRP_DIR_MUST_EXIST, DIRP_USE_TEXTCTRL, DIRP_SMALL, DIRP_DEFAULT_STYLE = 8, 2, 0x8000, 10
CLRP_DEFAULT_STYLE, CLRP_USE_TEXTCTRL, CLRP_SHOW_LABEL, CLRP_SHOW_ALPHA = 0, 2, 8, 16
PD_CAN_ABORT, PD_APP_MODAL, PD_AUTO_HIDE, PD_ELAPSED_TIME, PD_ESTIMATED_TIME, PD_REMAINING_TIME, PD_SMOOTH, PD_CAN_SKIP = 1, 2, 4, 8, 0x10, 0x40, 0x20, 0x80
TextEntryDialogStyle = OK | CANCEL | CENTRE
CHOICEDLG_STYLE = DEFAULT_DIALOG_STYLE | RESIZE_BORDER | OK | CANCEL | CENTRE
ITEM_SEPARATOR, ITEM_NORMAL, ITEM_CHECK, ITEM_RADIO, ITEM_DROPDOWN = -1, 0, 1, 2, 3
TB_HORIZONTAL, TB_VERTICAL, TB_FLAT, TB_TEXT, TB_NOICONS, TB_NODIVIDER, TB_BOTTOM, TB_DEFAULT_STYLE = 4, 8, 0x20, 0x100, 0x80, 0x200, 0x2000, 4
STB_SIZEGRIP, STB_DEFAULT_STYLE = 0x10, 0x10070
FLEX_GROWMODE_NONE, FLEX_GROWMODE_SPECIFIED, FLEX_GROWMODE_ALL = 0, 1, 2
REMOVE_LEADING_SPACES, EXTEND_LAST_ON_EACH_LINE, WRAPSIZER_DEFAULT_FLAGS = 2, 1, 3
UPDATE_UI_RECURSE = 1

FONTFAMILY_DEFAULT, FONTFAMILY_DECORATIVE, FONTFAMILY_ROMAN, FONTFAMILY_SCRIPT, FONTFAMILY_SWISS, FONTFAMILY_MODERN, FONTFAMILY_TELETYPE = range(70, 77)
DEFAULT, DECORATIVE, ROMAN, SCRIPT, SWISS, MODERN, TELETYPE = range(70, 77)
FONTSTYLE_NORMAL, FONTSTYLE_ITALIC, FONTSTYLE_SLANT = 90, 93, 94
NORMAL, ITALIC, SLANT = 90, 93, 94
FONTWEIGHT_THIN, FONTWEIGHT_LIGHT, FONTWEIGHT_NORMAL, FONTWEIGHT_MEDIUM, FONTWEIGHT_SEMIBOLD, FONTWEIGHT_BOLD, FONTWEIGHT_EXTRABOLD, FONTWEIGHT_HEAVY = 100, 300, 400, 500, 600, 700, 800, 900
LIGHT, BOLD = 91, 700
FONTFLAG_DEFAULT = 0
FONTENCODING_DEFAULT, FONTENCODING_SYSTEM, FONTENCODING_UTF8 = -1, -1, 43

PENSTYLE_SOLID, PENSTYLE_DOT, PENSTYLE_LONG_DASH, PENSTYLE_SHORT_DASH, PENSTYLE_DOT_DASH, PENSTYLE_USER_DASH, PENSTYLE_TRANSPARENT = 100, 101, 102, 103, 104, 105, 106
SOLID, DOT, LONG_DASH, SHORT_DASH, DOT_DASH, USER_DASH, TRANSPARENT = range(100, 107)
BRUSHSTYLE_SOLID, BRUSHSTYLE_TRANSPARENT, BRUSHSTYLE_BDIAGONAL_HATCH, BRUSHSTYLE_CROSSDIAG_HATCH, BRUSHSTYLE_FDIAGONAL_HATCH, BRUSHSTYLE_CROSS_HATCH, BRUSHSTYLE_HORIZONTAL_HATCH, BRUSHSTYLE_VERTICAL_HATCH = 100, 106, 111, 112, 113, 114, 115, 116
JOIN_BEVEL, JOIN_MITER, JOIN_ROUND, CAP_ROUND, CAP_PROJECTING, CAP_BUTT = 120, 121, 122, 130, 131, 132
ODDEVEN_RULE, WINDING_RULE = 1, 2
CLEAR, XOR, INVERT, COPY = 0, 1, 2, 5
ANTIALIAS_NONE, ANTIALIAS_DEFAULT = 0, 1
INTERPOLATION_NONE, INTERPOLATION_FAST, INTERPOLATION_GOOD, INTERPOLATION_BEST = 0, 1, 2, 3
BG_STYLE_ERASE, BG_STYLE_SYSTEM, BG_STYLE_PAINT, BG_STYLE_COLOUR, BG_STYLE_TRANSPARENT = 0, 1, 2, 4, 3
BUFFER_VIRTUAL_AREA, BUFFER_CLIENT_AREA = 1, 2

BITMAP_TYPE_INVALID, BITMAP_TYPE_BMP, BITMAP_TYPE_ICO, BITMAP_TYPE_XPM, BITMAP_TYPE_PNG, BITMAP_TYPE_JPEG, BITMAP_TYPE_ANY, BITMAP_TYPE_GIF = 0, 1, 3, 9, 15, 17, 50, 13
IMAGE_QUALITY_NEAREST, IMAGE_QUALITY_NORMAL, IMAGE_QUALITY_HIGH, IMAGE_QUALITY_BILINEAR, IMAGE_QUALITY_BICUBIC = 0, 0, 4, 1, 2
IMAGE_ALPHA_OPAQUE, IMAGE_ALPHA_TRANSPARENT, IMAGE_ALPHA_THRESHOLD = 255, 0, 128

CURSOR_NONE, CURSOR_ARROW, CURSOR_RIGHT_ARROW, CURSOR_BULLSEYE, CURSOR_CHAR, CURSOR_CROSS, CURSOR_HAND, CURSOR_IBEAM = range(8)
CURSOR_LEFT_BUTTON, CURSOR_MAGNIFIER, CURSOR_MIDDLE_BUTTON, CURSOR_NO_ENTRY, CURSOR_PAINT_BRUSH, CURSOR_PENCIL = range(8, 14)
CURSOR_POINT_LEFT, CURSOR_POINT_RIGHT, CURSOR_QUESTION_ARROW, CURSOR_RIGHT_BUTTON, CURSOR_SIZENESW, CURSOR_SIZENS, CURSOR_SIZENWSE, CURSOR_SIZEWE, CURSOR_SIZING = range(14, 23)
CURSOR_SPRAYCAN, CURSOR_WAIT, CURSOR_WATCH, CURSOR_BLANK, CURSOR_DEFAULT, CURSOR_ARROWWAIT = range(23, 29)

_COLOURS = (
    "SCROLLBAR BACKGROUND ACTIVECAPTION INACTIVECAPTION MENU WINDOW WINDOWFRAME MENUTEXT WINDOWTEXT CAPTIONTEXT ACTIVEBORDER "
    "INACTIVEBORDER APPWORKSPACE HIGHLIGHT HIGHLIGHTTEXT BTNFACE BTNSHADOW GRAYTEXT BTNTEXT INACTIVECAPTIONTEXT BTNHIGHLIGHT 3DDKSHADOW "
    "3DLIGHT INFOTEXT INFOBK LISTBOX HOTLIGHT GRADIENTACTIVECAPTION GRADIENTINACTIVECAPTION MENUHILIGHT MENUBAR LISTBOXTEXT LISTBOXHIGHLIGHTTEXT"
)
for _i, _n in enumerate(_COLOURS.split()):
    globals()[f"SYS_COLOUR_{_n}"] = _i
SYS_COLOUR_DESKTOP, SYS_COLOUR_3DFACE, SYS_COLOUR_3DSHADOW, SYS_COLOUR_3DHIGHLIGHT, SYS_COLOUR_3DHILIGHT, SYS_COLOUR_FRAMEBK = 1, 15, 16, 20, 20, 15
SYS_OEM_FIXED_FONT, SYS_ANSI_FIXED_FONT, SYS_ANSI_VAR_FONT, SYS_SYSTEM_FONT, SYS_DEVICE_DEFAULT_FONT, SYS_SYSTEM_FIXED_FONT, SYS_DEFAULT_GUI_FONT = 10, 11, 12, 13, 14, 16, 17
for _i, _n in enumerate("MOUSE_BUTTONS BORDER_X BORDER_Y CURSOR_X CURSOR_Y DCLICK_X DCLICK_Y DRAG_X DRAG_Y EDGE_X EDGE_Y HSCROLL_ARROW_X HSCROLL_ARROW_Y HTHUMB_X ICON_X ICON_Y ICONSPACING_X ICONSPACING_Y WINDOWMIN_X WINDOWMIN_Y SCREEN_X SCREEN_Y FRAMESIZE_X FRAMESIZE_Y SMALLICON_X SMALLICON_Y HSCROLL_Y VSCROLL_X".split()):
    globals()[f"SYS_{_n}"] = _i + 1

_KEYS = dict(BACK=8, TAB=9, RETURN=13, ESCAPE=27, SPACE=32, DELETE=127, START=300, CANCEL=303, CLEAR=305, SHIFT=306, ALT=307, CONTROL=308, MENU=309, PAUSE=310)
for _i, _n in enumerate("END HOME LEFT UP RIGHT DOWN SELECT PRINT EXECUTE SNAPSHOT INSERT HELP".split()):
    _KEYS[_n] = 312 + _i
for _i in range(10):
    _KEYS[f"NUMPAD{_i}"] = 324 + _i
for _i in range(24):
    _KEYS[f"F{_i + 1}"] = 340 + _i
_KEYS.update(PAGEUP=366, PAGEDOWN=367, NUMPAD_ENTER=370)
for _i, _n in enumerate("HOME LEFT UP RIGHT DOWN PAGEUP PAGEDOWN END BEGIN INSERT DELETE EQUAL MULTIPLY ADD SEPARATOR SUBTRACT DECIMAL DIVIDE".split()):
    _KEYS[f"NUMPAD_{_n}"] = 375 + _i
for _n, _i in _KEYS.items():
    globals()[f"WXK_{_n}"] = _i
WXK_COMMAND, WXK_NONE = 308, 0
MOD_NONE, MOD_ALT, MOD_CONTROL, MOD_CMD, MOD_SHIFT, MOD_META, MOD_ALL = 0, 1, 2, 2, 4, 8, 0xFFFF
ACCEL_NORMAL, ACCEL_ALT, ACCEL_CTRL, ACCEL_SHIFT, ACCEL_CMD = 0, 1, 2, 4, 2
MOUSE_BTN_ANY, MOUSE_BTN_NONE, MOUSE_BTN_LEFT, MOUSE_BTN_MIDDLE, MOUSE_BTN_RIGHT = -1, 0, 1, 2, 3
MOUSE_WHEEL_VERTICAL, MOUSE_WHEEL_HORIZONTAL = 0, 1

_ART = (
    "ADD_BOOKMARK DEL_BOOKMARK HELP_SIDE_PANEL HELP_SETTINGS HELP_BOOK HELP_FOLDER HELP_PAGE GO_BACK GO_FORWARD GO_UP GO_DOWN GO_TO_PARENT "
    "GO_HOME GOTO_FIRST GOTO_LAST FILE_OPEN FILE_SAVE FILE_SAVE_AS PRINT HELP TIP REPORT_VIEW LIST_VIEW NEW_DIR HARDDISK FLOPPY CDROM REMOVABLE "
    "FOLDER FOLDER_OPEN GO_DIR_UP EXECUTABLE_FILE NORMAL_FILE TICK_MARK CROSS_MARK ERROR QUESTION WARNING INFORMATION MISSING_IMAGE COPY CUT PASTE "
    "DELETE NEW UNDO REDO PLUS MINUS CLOSE QUIT FIND FIND_AND_REPLACE FULL_SCREEN EDIT REFRESH STOP TOOLBAR MENU FRAME_ICON CMN_DIALOG HELP_BROWSER "
    "MESSAGE_BOX BUTTON OTHER LIST"
)
for _n in _ART.split():
    globals()[f"ART_{_n}"] = f"wxART_{_n}"

LOG_FatalError, LOG_Error, LOG_Warning, LOG_Message, LOG_Status, LOG_Info, LOG_Debug = range(7)
EXEC_ASYNC, EXEC_SYNC = 0, 1
SIGNONE, SIGHUP, SIGINT, SIGKILL, SIGTERM = 0, 1, 2, 9, 15
LANGUAGE_DEFAULT, LANGUAGE_UNKNOWN, LANGUAGE_ENGLISH, LANGUAGE_ENGLISH_US = 0, 1, 230, 251
Platform = "__WXGTK__"
PlatformInfo = ("__WXGTK__", "unicode", "phoenix", "wxGTK", "gtk3")
VERSION = (4, 2, 4, "")
VERSION_STRING = __version__ = "4.2.4"


# ---- Get and Set, also as properties: win.Label is win.GetLabel() and win.SetLabel()


class Props:
    def __init_subclass__(cls, **k):
        super().__init_subclass__(**k)
        # (Of wxPython's own classes only: a plugin's have their own names)
        if cls.__module__ != "wx" and not cls.__module__.startswith("wx."):
            return
        for name in [n for n in vars(cls) if n.startswith("Get") and callable(vars(cls)[n])]:
            short = name[3:]
            if short and not hasattr(cls, short):
                setattr(cls, short, property(lambda self, g=name: getattr(self, g)(), lambda self, v, s="Set" + short: getattr(self, s)(v)))


class _Tuple(Props):
    """A few numbers with names, as a tuple too."""

    _names = ()

    def __init__(self, *a, **k):
        if len(a) == 1 and not isinstance(a[0], (int, float)):
            a = tuple(a[0])
        a = [*a, *[k.get(n, self._rest) for n in self._names[len(a) :]]]
        for n, v in zip(self._names, a, strict=True):
            setattr(self, n, int(v))

    _rest = 0

    def Get(self, includeSkip=True):
        return tuple(getattr(self, n) for n in self._names)

    def Set(self, *a):
        self.__init__(*a)

    def __iter__(self):
        return iter(self.Get())

    def __len__(self):
        return len(self._names)

    def __getitem__(self, i):
        return self.Get()[i]

    def __setitem__(self, i, v):
        setattr(self, self._names[i], v)

    def __eq__(self, other):
        try:
            return self.Get() == tuple(other)
        except TypeError:
            return False

    def __hash__(self):
        return hash(self.Get())

    def __repr__(self):
        return f"wx.{type(self).__name__}{self.Get()}"

    def __bool__(self):
        return any(self.Get())

    def __add__(self, o):
        return type(self)(*(a + b for a, b in zip(self, o)))

    def __sub__(self, o):
        return type(self)(*(a - b for a, b in zip(self, o)))

    def __mul__(self, f):
        return type(self)(*(a * f for a in self))

    __rmul__ = __mul__

    def __truediv__(self, f):
        return type(self)(*(a / f for a in self))

    def __neg__(self):
        return self * -1


class Size(_Tuple):
    _names = ("width", "height")
    _rest = 0

    def GetWidth(self):
        return self.width

    def GetHeight(self):
        return self.height

    def SetWidth(self, w):
        self.width = w

    def SetHeight(self, h):
        self.height = h

    def IncBy(self, *a):
        d = Size(*a) if len(a) > 1 or not isinstance(a[0], (int, float)) else Size(a[0], a[0])
        self.width, self.height = self.width + d.width, self.height + d.height

    def DecBy(self, *a):
        d = Size(*a) if len(a) > 1 or not isinstance(a[0], (int, float)) else Size(a[0], a[0])
        self.width, self.height = self.width - d.width, self.height - d.height

    def IncTo(self, s):
        self.width, self.height = max(self.width, s[0]), max(self.height, s[1])

    def DecTo(self, s):
        self.width, self.height = min(self.width, s[0]), min(self.height, s[1])

    def Scale(self, x, y):
        self.width, self.height = int(self.width * x), int(self.height * y)
        return self

    def IsFullySpecified(self):
        return self.width != -1 and self.height != -1

    def SetDefaults(self, s):
        self.width = s[0] if self.width == -1 else self.width
        self.height = s[1] if self.height == -1 else self.height

    # (Its short names)
    x = property(lambda self: self.width, lambda self, v: setattr(self, "width", v))
    y = property(lambda self: self.height, lambda self, v: setattr(self, "height", v))


class Point(_Tuple):
    _names = ("x", "y")


class RealPoint(_Tuple):
    _names = ("x", "y")

    def __init__(self, *a, **k):
        super().__init__(*a, **k)
        a = a[0] if len(a) == 1 else a
        if len(a) == 2:
            self.x, self.y = map(float, a)


Point2D = RealPoint


class Rect(_Tuple):
    _names = ("x", "y", "width", "height")

    def __init__(self, *a, **k):
        if len(a) == 2:
            (x, y), (w, h) = a
            # (From two points, or from a point and a size)
            a = (x, y, w - x + 1, h - y + 1) if isinstance(a[1], Point) else (x, y, w, h)
        elif len(a) == 1 and isinstance(a[0], Size):
            a = (0, 0, *a[0])
        elif "pos" in k or "size" in k:
            a = (*k.pop("pos", (0, 0)), *k.pop("size", (0, 0)))
        super().__init__(*a, **k)

    def GetX(self):
        return self.x

    def GetY(self):
        return self.y

    def GetWidth(self):
        return self.width

    def GetHeight(self):
        return self.height

    def GetLeft(self):
        return self.x

    def GetTop(self):
        return self.y

    def GetRight(self):
        return self.x + self.width - 1

    def GetBottom(self):
        return self.y + self.height - 1

    def GetPosition(self):
        return Point(self.x, self.y)

    def GetSize(self):
        return Size(self.width, self.height)

    def GetTopLeft(self):
        return Point(self.x, self.y)

    def GetBottomRight(self):
        return Point(self.GetRight(), self.GetBottom())

    left = property(GetLeft)
    top = property(GetTop)
    right = property(GetRight)
    bottom = property(GetBottom)

    def SetX(self, v):
        self.x = v

    def SetY(self, v):
        self.y = v

    def SetWidth(self, v):
        self.width = v

    def SetHeight(self, v):
        self.height = v

    def Contains(self, *a):
        x, y = a if len(a) == 2 else a[0]
        return self.x <= x < self.x + self.width and self.y <= y < self.y + self.height

    def Intersects(self, o):
        i = Rect(*self).Intersect(o)
        return i.width > 0 and i.height > 0

    def Intersect(self, o):
        x, y = max(self.x, o.x), max(self.y, o.y)
        r = min(self.x + self.width, o.x + o.width)
        b = min(self.y + self.height, o.y + o.height)
        return Rect(x, y, max(0, r - x), max(0, b - y))

    def Union(self, o):
        x, y = min(self.x, o.x), min(self.y, o.y)
        return Rect(x, y, max(self.x + self.width, o.x + o.width) - x, max(self.y + self.height, o.y + o.height) - y)

    def Inflate(self, dx, dy=None):
        dy = dx if dy is None else dy
        self.x, self.y, self.width, self.height = self.x - dx, self.y - dy, self.width + 2 * dx, self.height + 2 * dy
        return self

    def Deflate(self, dx, dy=None):
        return self.Inflate(-dx, None if dy is None else -dy)

    def Offset(self, *a):
        dx, dy = a if len(a) == 2 else a[0]
        self.x, self.y = self.x + dx, self.y + dy

    def IsEmpty(self):
        return self.width <= 0 or self.height <= 0


class GBPosition(_Tuple):
    _names = ("row", "col")


class GBSpan(_Tuple):
    _names = ("rowspan", "colspan")
    _rest = 1


DefaultSize, DefaultPosition, DefaultSpan = Size(-1, -1), Point(-1, -1), GBSpan(1, 1)


# ---- Colors, fonts, pens, brushes

_NAMED = {
    "black": "000000", "white": "ffffff", "red": "ff0000", "green": "00ff00", "blue": "0000ff", "yellow": "ffff00", "cyan": "00ffff", "magenta": "ff00ff",
    "grey": "808080", "gray": "808080", "light grey": "c0c0c0", "light gray": "c0c0c0", "dark grey": "2f2f2f", "dark gray": "2f2f2f", "dim grey": "545454",
    "orange": "cc3232", "brown": "a52a2a", "navy": "23238e", "gold": "cc7f32", "purple": "b000ff", "pink": "ffc0cb", "maroon": "8e236b", "dark green": "2f4f2f",
    "forest green": "238e23", "lime green": "32cd32", "sky blue": "3299cc", "steel blue": "236b8e", "firebrick": "8e2323", "violet": "4f2f4f", "tan": "db9370",
}  # fmt: skip


class Colour(Props):
    def __init__(self, *a, **k):
        if len(a) == 1 and isinstance(a[0], int):
            a = (a[0] & 255, a[0] >> 8 & 255, a[0] >> 16 & 255)
        if len(a) == 1 and a[0] is not None:
            a = a[0]
        if isinstance(a, str):
            s = a.strip()
            if s.lower().startswith("rgb"):
                a = [float(v) for v in s[s.index("(") + 1 : s.index(")")].split(",")]
                a[3:] = [v * 255 for v in a[3:]]
            else:
                s = _NAMED.get(s.lower(), s.lstrip("#"))
                try:
                    a = bytes.fromhex(s if len(s) != 3 else "".join(c * 2 for c in s))
                except ValueError:
                    a = ()
        a = [*(int(v) for v in a if v is not None), *([k["alpha"]] if "alpha" in k else [])]
        self._ok = len(a) >= 3
        self.red, self.green, self.blue, self.alpha = (*(a[:3] if self._ok else (0, 0, 0)), a[3] if len(a) > 3 else 255)

    def Set(self, *a):
        self.__init__(*a)

    def IsOk(self):
        return self._ok

    def Red(self):
        return self.red

    def Green(self):
        return self.green

    def Blue(self):
        return self.blue

    def Alpha(self):
        return self.alpha

    GetRed, GetGreen, GetBlue, GetAlpha = Red, Green, Blue, Alpha

    def Get(self, includeAlpha=True):
        return (self.red, self.green, self.blue, self.alpha)[: 4 if includeAlpha else 3]

    def GetAsString(self, flags=4):
        if self.alpha != 255:
            return f"rgba({self.red}, {self.green}, {self.blue}, {self.alpha / 255:.3f})"
        return f"#{self.red:02X}{self.green:02X}{self.blue:02X}" if flags & 4 else f"rgb({self.red}, {self.green}, {self.blue})"

    def GetRGB(self):
        return self.red | self.green << 8 | self.blue << 16

    def GetLuminance(self):
        return (0.299 * self.red + 0.587 * self.green + 0.114 * self.blue) / 255

    def ChangeLightness(self, by):
        to, f = (255, (by - 100) / 100) if by > 100 else (0, (100 - by) / 100)
        return Colour(*(round(v + (to - v) * f) for v in self.Get(False)), self.alpha)

    def MakeDisabled(self, brightness=255):
        return Colour(*(round(0.4 * v + 0.6 * brightness) for v in self.Get(False)), self.alpha)

    def __iter__(self):
        return iter(self.Get())

    def __getitem__(self, i):
        return self.Get()[i]

    def __len__(self):
        return 4

    def __eq__(self, o):
        try:
            return self.Get() == Colour(o).Get() and self._ok == Colour(o)._ok
        except (TypeError, ValueError):
            return False

    def __hash__(self):
        return hash(self.Get())

    def __bool__(self):
        return self._ok

    def __repr__(self):
        return f"wx.Colour{self.Get()}"


def ink(c, on=(255, 255, 255)):
    """@a c for a drawing: one that is partly clear as it is over @a on."""
    c = c if isinstance(c, Colour) else Colour(c)
    a = c.alpha / 255
    return "#" + "".join(f"{round(v * a + w * (1 - a)):02x}" for v, w in zip(c.Get(False), on))


def tone(c):
    """What a text in this color means to say; None: nothing in particular."""
    if c is None or not c.IsOk():
        return None
    hue, light, sat = colorsys.rgb_to_hls(*(v / 255 for v in c.Get(False)))
    if sat < 0.25:
        return "note" if 0.25 < light < 0.75 else None
    return "error" if hue < 0.045 or hue > 0.93 else "warning" if hue < 0.17 else "good" if 0.22 < hue < 0.46 else None


NullColour = Colour()
BLACK, WHITE, RED, GREEN, BLUE, YELLOW, CYAN = (Colour(n) for n in "black white red green blue yellow cyan".split())
LIGHT_GREY = Colour("light grey")


class FontInfo:
    def __init__(self, size=None):
        self.k = {"pointSize": size if not isinstance(size, (Size, tuple)) else size[1]}

    def _and(self, **k):
        self.k.update(k)
        return self

    def Family(self, f):
        return self._and(family=f)

    def FaceName(self, n):
        return self._and(faceName=n)

    def Bold(self, b=True):
        return self._and(weight=700 if b else 400)

    def Weight(self, w):
        return self._and(weight=w)

    def Italic(self, i=True):
        return self._and(style=93 if i else 90)

    def Style(self, s):
        return self._and(style=s)

    def Underlined(self, u=True):
        return self._and(underline=u)

    def Light(self, _=True):
        return self

    def Encoding(self, _):
        return self


class Font(Props):
    def __init__(self, pointSize=10, family=70, style=90, weight=400, underline=False, faceName="", encoding=0):
        if isinstance(pointSize, FontInfo):
            pointSize, k = None, dict(pointSize.k)
            self.__init__(**{**k, "pointSize": k.get("pointSize") or 10})
            return
        if isinstance(pointSize, Font):
            self.__dict__.update(pointSize.__dict__)
            return
        if isinstance(pointSize, (Size, tuple)):
            pointSize = pointSize[1] * 0.75
        self.size, self.family, self.style, self.weight, self.underline, self.face = pointSize, family, style, {90: 400, 91: 300, 92: 700}.get(weight, weight), underline, faceName

    def _with(self, **k):
        f = Font(self)
        f.__dict__.update(k)
        return f

    def IsOk(self):
        return True

    def GetPointSize(self):
        return int(self.size)

    def GetFractionalPointSize(self):
        return float(self.size)

    def SetPointSize(self, s):
        self.size = s

    SetFractionalPointSize = SetPointSize

    def GetPixelSize(self):
        return Size(0, round(self.size / 0.75))

    def SetPixelSize(self, s):
        self.size = s[1] * 0.75

    def GetWeight(self):
        return self.weight

    GetNumericWeight = GetWeight

    def SetWeight(self, w):
        self.weight = {90: 400, 91: 300, 92: 700}.get(w, w)

    SetNumericWeight = SetWeight

    def GetFamily(self):
        return self.family

    def SetFamily(self, f):
        self.family = f

    def GetStyle(self):
        return self.style

    def SetStyle(self, s):
        self.style = s

    def GetFaceName(self):
        return self.face

    def SetFaceName(self, n):
        self.face = n
        return True

    def GetUnderlined(self):
        return self.underline

    def SetUnderlined(self, u):
        self.underline = u

    def IsFixedWidth(self):
        return self.family in (75, 76)

    def Bold(self):
        return self._with(weight=700)

    def Italic(self):
        return self._with(style=93)

    def Underlined(self):
        return self._with(underline=True)

    def Larger(self):
        return self._with(size=self.size * 1.2)

    def Smaller(self):
        return self._with(size=self.size / 1.2)

    def Scaled(self, f):
        return self._with(size=self.size * f)

    def GetBaseFont(self):
        return self._with(weight=400, style=90, underline=False)

    def _to(self, f):
        self.__dict__.update(f.__dict__)
        return self

    def MakeBold(self):
        return self._to(self.Bold())

    def MakeItalic(self):
        return self._to(self.Italic())

    def MakeUnderlined(self):
        return self._to(self.Underlined())

    def MakeLarger(self):
        return self._to(self.Larger())

    def MakeSmaller(self):
        return self._to(self.Smaller())

    def Scale(self, f):
        return self._to(self.Scaled(f))

    def GetNativeFontInfoDesc(self):
        return f"{self.face or 'Sans'} {self.size}"

    # (What is drawn and measured is about that wide; the browser has the letters)
    def width(self, text):
        em = self.size / 0.75
        if self.IsFixedWidth():
            return 0.6 * em * len(text)
        return em * sum(0.3 if c in "iljtfI.,:;'|!()[] " else 0.85 if c in "mwMW@%" else 0.66 if c.isupper() else 0.55 for c in text) * (1.05 if self.weight >= 600 else 1)

    def height(self):
        return round(self.size / 0.75 * 1.25)


NullFont = Font()
NullFont.IsOk = lambda: False
NORMAL_FONT, SMALL_FONT, ITALIC_FONT, SWISS_FONT = Font(10), Font(8), Font(10, style=93), Font(10)


class Pen(Props):
    def __init__(self, colour="black", width=1, style=100):
        if isinstance(colour, (Pen, GraphicsPenInfo)):
            colour, width, style = colour.colour, colour.width, colour.style
        self.colour, self.width, self.style = Colour(colour), width, style

    def IsOk(self):
        return True

    def GetColour(self):
        return self.colour

    def SetColour(self, *a):
        self.colour = Colour(*a)

    def GetWidth(self):
        return self.width

    def SetWidth(self, w):
        self.width = w

    def GetStyle(self):
        return self.style

    def SetStyle(self, s):
        self.style = s

    def _look(self, *_):
        pass

    SetCap = SetJoin = SetDashes = _look


class GraphicsPenInfo:
    def __init__(self, colour="black", width=1.0, style=100):
        self.colour, self.width, self.style = Colour(colour), width, style

    def Colour(self, c):
        self.colour = Colour(c)
        return self

    def Width(self, w):
        self.width = w
        return self

    def Style(self, s):
        self.style = s
        return self

    def _look(self, *_):
        return self

    Cap = Join = Dashes = _look


class Brush(Props):
    def __init__(self, colour="white", style=100):
        if isinstance(colour, Brush):
            colour, style = colour.colour, colour.style
        self.colour, self.style = Colour(colour) if not isinstance(colour, Bitmap) else NullColour, style

    def IsOk(self):
        return True

    def GetColour(self):
        return self.colour

    def SetColour(self, *a):
        self.colour = Colour(*a)

    def GetStyle(self):
        return self.style

    def SetStyle(self, s):
        self.style = s


# ---- Pictures: a file as it is, pixels as a PNG, or what a plugin drew on one


KINDS = {b"\x89PNG": "png", b"GIF8": "gif", b"\xff\xd8\xff": "jpeg"}


def _measure(data):
    if data[:4] == b"\x89PNG":
        return struct.unpack(">II", data[16:24])
    if data[:4] == b"GIF8":
        return struct.unpack("<HH", data[6:10])
    if data[:2] == b"BM":
        return struct.unpack("<ii", data[18:26])
    if data[:2] == b"\xff\xd8":
        at = 2
        while at + 9 < len(data) and data[at] == 0xFF:
            if 0xC0 <= data[at + 1] <= 0xCF and data[at + 1] not in (0xC4, 0xC8, 0xCC):
                h, w = struct.unpack(">HH", data[at + 5 : at + 9])
                return w, h
            at += 2 + struct.unpack(">H", data[at + 2 : at + 4])[0]
    return 16, 16


def _png(w, h, data, alpha=None, channels=3):
    """Pixels as a PNG; @a alpha: each one's, apart from its colors."""
    data = bytes(data)
    if len(data) < w * h * channels:
        raise ValueError(f"There are {len(data)} bytes for a picture of {w} by {h}")
    if alpha is not None:
        four = bytearray(w * h * 4)
        for i in range(3):
            four[i::4] = data[i : w * h * 3 : 3]
        four[3::4] = bytes(alpha)[: w * h]
        data, channels = bytes(four), 4
    row = w * channels
    chunk = lambda kind, body: struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
    rows = b"".join(b"\0" + data[i * row : (i + 1) * row] for i in range(h))
    head = struct.pack(">IIBBBBB", w, h, 8, 6 if channels == 4 else 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", head) + chunk(b"IDAT", zlib.compress(rows, 1)) + chunk(b"IEND", b"")


class _Picture(Props):
    """`_file`: a PNG, JPEG, or GIF; `_canvas`: what was drawn on it (_paint.py)."""

    def __init__(self, what=None, *a, **k):
        self.name, self.size, self._ok, self._file, self._canvas, self._url = "", Size(0, 0), True, None, None, None
        what = what if what is not None else k.get("name") or k.get("filename") or k.get("img") or k.get("icon")
        if isinstance(what, _Picture):
            self.name, self.size, self._ok = what.name, Size(*what.size), what._ok
            self._file, self._canvas, self._url = what._file, what._canvas, what._url
        elif isinstance(what, (str, os.PathLike)):
            self.LoadFile(what)
        elif isinstance(what, (Size, tuple, list)):
            self.size = Size(*what)
        elif isinstance(what, (int, float)) and a:
            self.size = Size(what, a[0])
            if len(a) > 1 and isinstance(a[1], (bytes, bytearray, memoryview)):
                self._pixels(a[1], a[2] if len(a) > 2 else None)
        elif hasattr(what, "read"):
            self._read(what.read())
        elif isinstance(what, (bytes, bytearray)):
            self._read(bytes(what))
        elif what is None:
            self._ok = bool(k)

    def _read(self, data):
        self.size, self._url, self._canvas = Size(*_measure(data)), None, None
        self._file = data if any(data.startswith(k) for k in KINDS) else None

    def _pixels(self, data, alpha=None, channels=3):
        self._file, self._url, self._canvas = _png(self.size.width, self.size.height, data, alpha, channels), None, None
        return self

    def _href(self):
        """For the app; None: there is nothing to see."""
        if self._url is None and self._file:
            kind = next(v for k, v in KINDS.items() if self._file.startswith(k))
            self._url = f"data:image/{kind};base64,{base64.b64encode(self._file).decode()}"
        return self._url

    def LoadFile(self, name, *_, **__):
        self.name = os.fspath(name) if isinstance(name, (str, os.PathLike)) else ""
        try:
            if self.name:
                with open(self.name, "rb") as f:
                    self._read(f.read())
            else:
                self._read(name.read())
            self._ok = True
        except OSError:
            self._ok = False
        return self._ok

    def SetData(self, data, alpha=None):
        self._pixels(data, alpha)

    def SaveFile(self, name, *_, **__):
        if not self._file:
            raise NotImplementedError("A picture that was drawn can't be saved here")
        with open(name, "wb") as f:
            f.write(self._file)
        return True

    def IsOk(self):
        return self._ok

    def GetWidth(self):
        return self.size.width

    def GetHeight(self):
        return self.size.height

    def GetSize(self):
        return Size(*self.size)

    def GetLogicalSize(self):
        return Size(*self.size)

    def __bool__(self):
        return self._ok

    def _sized(self, w, h, *_):
        p = type(self)(self)
        p.size = Size(w, h)
        return p

    def Scale(self, w, h, *_, **__):
        return self._sized(w, h)

    def Rescale(self, w, h, *_, **__):
        self.size = Size(w, h)
        return self

    def _same(self, *_, **__):
        return self

    Mirror = Rotate = Rotate90 = Rotate180 = ConvertToDisabled = ConvertToGreyscale = Copy = Size_ = _same

    def _nothing(self, *_, **__):
        pass

    SetMaskColour = SetMask = SetAlpha = InitAlpha = UseAlpha = SetScaleFactor = CopyFromIcon = CopyFromBitmap = SetRGB = Replace = SetOption = Destroy = _nothing

    def GetData(self):
        return bytes(self.size.width * self.size.height * 3)

    def HasAlpha(self):
        return False


class Image(_Picture):
    def ConvertToBitmap(self, *_):
        return Bitmap(self)


class Bitmap(_Picture):
    def ConvertToImage(self):
        return Image(self)

    @staticmethod
    def FromBuffer(w, h, data):
        return Bitmap(w, h)._pixels(data)

    @staticmethod
    def FromBufferRGBA(w, h, data):
        return Bitmap(w, h)._pixels(data, None, 4)

    @staticmethod
    def FromRGBA(w, h, red=0, green=0, blue=0, alpha=0):
        return Bitmap(w, h)._pixels(bytes((red, green, blue, alpha)) * (w * h), None, 4)

    @staticmethod
    def NewFromPNGData(data, _size=0):
        return Bitmap(bytes(data))

    FromPNGData = NewFromPNGData


class Icon(_Picture):
    pass


class Cursor(_Picture):
    pass


class BitmapBundle(_Picture):
    def GetBitmap(self, size=None):
        return Bitmap(self)

    GetBitmapFor = GetBitmap

    def GetDefaultSize(self):
        return Size(*self.size)

    @staticmethod
    def FromBitmap(b, *_):
        # (The smallest of a list, which is made for a plain screen)
        return BitmapBundle(b[0] if isinstance(b, (list, tuple)) else b)

    FromBitmaps = FromImage = FromFiles = FromIconBundle = FromBitmap

    @staticmethod
    def FromSVG(_data, size):
        return BitmapBundle(Size(*size))

    FromSVGFile = FromSVG


class IconBundle(Props):
    def __init__(self, *a):
        self.icons = [Icon(a[0])] if a else []

    def AddIcon(self, icon, *_):
        self.icons.append(Icon(icon))

    def GetIconCount(self):
        return len(self.icons)

    def GetIcon(self, *_):
        return self.icons[0] if self.icons else NullIcon

    def IsEmpty(self):
        return not self.icons


NullBitmap, NullIcon, NullImage, NullCursor = Bitmap(), Icon(), Image(), Cursor()
BLACK_PEN, WHITE_PEN, GREY_PEN, RED_PEN = Pen("black"), Pen("white"), Pen("grey"), Pen("red")
TRANSPARENT_PEN, NullPen = Pen("black", 1, 106), Pen("black", 1, 106)
BLACK_BRUSH, WHITE_BRUSH, GREY_BRUSH, RED_BRUSH = Brush("black"), Brush("white"), Brush("grey"), Brush("red")
TRANSPARENT_BRUSH, NullBrush = Brush("white", 106), Brush("white", 106)
STANDARD_CURSOR, HOURGLASS_CURSOR, CROSS_CURSOR = Cursor(CURSOR_ARROW), Cursor(CURSOR_WAIT), Cursor(CURSOR_CROSS)
