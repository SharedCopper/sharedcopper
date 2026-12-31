# SPDX-License-Identifier: AGPL-3.0-or-later
#
# wxPython's events, and the loop that waits for them. What a person does in a window comes from the app one after the
# other (_sharedcopper.next); in between, the app gets the windows as they are now (_view.py).

import heapq
import itertools
import json
import threading
import time
from collections import deque

import _box as box
import _project
import _sharedcopper

from ._values import ID_ANY, Point, Props, Rect, Size

_types = itertools.count(10000)
_new_ids = itertools.count(-32000)


def NewEventType():
    return next(_types)


def NewId():
    return next(_new_ids)


class _WindowID(int):
    def GetId(self):
        return int(self)

    GetValue = GetId


def NewIdRef(count=1):
    ids = [_WindowID(NewId()) for _ in range(count)]
    return ids[0] if count == 1 else ids


def RegisterId(_):
    pass


class PyEventBinder:
    def __init__(self, evtType, expectedIDs=0):
        self.evtType = list(evtType) if isinstance(evtType, (list, tuple)) else [evtType]
        self.typeId, self.expectedIDs = self.evtType[0], expectedIDs

    def __call__(self, target, *a):
        *ids, handler = a
        target.Bind(self, handler, id=ids[0] if ids else ID_ANY, id2=ids[1] if len(ids) > 1 else ID_ANY)


# ---- The kinds there are

_COMMANDS = (
    "BUTTON CHECKBOX CHOICE LISTBOX LISTBOX_DCLICK CHECKLISTBOX SLIDER RADIOBOX RADIOBUTTON SCROLLBAR VLBOX COMBOBOX TOOL_RCLICKED TOOL_ENTER "
    "COMBOBOX_DROPDOWN COMBOBOX_CLOSEUP TOGGLEBUTTON TEXT TEXT_ENTER TEXT_MAXLEN TEXT_URL SPINCTRL SPINCTRLDOUBLE MENU MENU_RANGE COLLAPSIBLEPANE_CHANGED "
    "FILEPICKER_CHANGED DIRPICKER_CHANGED COLOURPICKER_CHANGED FONTPICKER_CHANGED HYPERLINK SEARCH SEARCH_CANCEL UPDATE_UI "
    "NOTEBOOK_PAGE_CHANGED NOTEBOOK_PAGE_CHANGING LISTBOOK_PAGE_CHANGED LISTBOOK_PAGE_CHANGING CHOICEBOOK_PAGE_CHANGED CHOICEBOOK_PAGE_CHANGING "
    "TREEBOOK_PAGE_CHANGED TREEBOOK_PAGE_CHANGING BOOKCTRL_PAGE_CHANGED BOOKCTRL_PAGE_CHANGING SPLITTER_SASH_POS_CHANGED SPLITTER_SASH_POS_CHANGING SPLITTER_DCLICK SPLITTER_UNSPLIT "
    "LIST_ITEM_SELECTED LIST_ITEM_DESELECTED LIST_ITEM_ACTIVATED LIST_ITEM_FOCUSED LIST_ITEM_RIGHT_CLICK LIST_ITEM_MIDDLE_CLICK LIST_ITEM_CHECKED LIST_ITEM_UNCHECKED "
    "LIST_COL_CLICK LIST_COL_RIGHT_CLICK LIST_COL_BEGIN_DRAG LIST_COL_DRAGGING LIST_COL_END_DRAG LIST_BEGIN_LABEL_EDIT LIST_END_LABEL_EDIT LIST_DELETE_ITEM LIST_DELETE_ALL_ITEMS "
    "LIST_KEY_DOWN LIST_INSERT_ITEM LIST_BEGIN_DRAG LIST_BEGIN_RDRAG LIST_CACHE_HINT "
    "TREE_SEL_CHANGED TREE_SEL_CHANGING TREE_ITEM_ACTIVATED TREE_ITEM_EXPANDED TREE_ITEM_EXPANDING TREE_ITEM_COLLAPSED TREE_ITEM_COLLAPSING TREE_ITEM_RIGHT_CLICK TREE_ITEM_MENU "
    "TREE_KEY_DOWN TREE_BEGIN_DRAG TREE_END_DRAG TREE_BEGIN_LABEL_EDIT TREE_END_LABEL_EDIT TREE_ITEM_CHECKED DATE_CHANGED TIME_CHANGED"
)
_OTHERS = (
    "TIMER CLOSE QUERY_END_SESSION END_SESSION SIZE SIZING MOVE MOVING PAINT NC_PAINT ERASE_BACKGROUND SHOW ACTIVATE ACTIVATE_APP ICONIZE MAXIMIZE IDLE INIT_DIALOG WINDOW_CREATE "
    "WINDOW_DESTROY SET_FOCUS KILL_FOCUS CHILD_FOCUS KEY_DOWN KEY_UP CHAR CHAR_HOOK HOTKEY NAVIGATION_KEY HELP CONTEXT_MENU MENU_OPEN MENU_CLOSE MENU_HIGHLIGHT "
    "LEFT_DOWN LEFT_UP LEFT_DCLICK RIGHT_DOWN RIGHT_UP RIGHT_DCLICK MIDDLE_DOWN MIDDLE_UP MIDDLE_DCLICK MOTION ENTER_WINDOW LEAVE_WINDOW MOUSEWHEEL MAGNIFY "
    "MOUSE_CAPTURE_LOST MOUSE_CAPTURE_CHANGED SET_CURSOR DROP_FILES SYS_COLOUR_CHANGED DISPLAY_CHANGED DPI_CHANGED END_PROCESS SCROLL SCROLL_TOP SCROLL_BOTTOM SCROLL_LINEUP "
    "SCROLL_LINEDOWN SCROLL_PAGEUP SCROLL_PAGEDOWN SCROLL_THUMBTRACK SCROLL_THUMBRELEASE SCROLL_CHANGED SCROLLWIN CATEGORY_UI SPIN SPIN_UP SPIN_DOWN SASH_DRAGGED THREAD"
)
binders = {}
kinds = {}
for _name in (_COMMANDS + " " + _OTHERS).split():
    _t = NewEventType()
    kinds[_name] = _t
    binders[f"wxEVT_{_name}"] = binders[f"wxEVT_COMMAND_{_name}"] = _t
    binders[f"EVT_{_name}"] = PyEventBinder(_t, 1 if _name in _COMMANDS.split() or _name == "TIMER" else 0)
binders["wxEVT_COMMAND_BUTTON_CLICKED"] = kinds["BUTTON"]
binders["wxEVT_COMMAND_TEXT_UPDATED"] = kinds["TEXT"]
binders["wxEVT_COMMAND_MENU_SELECTED"] = kinds["MENU"]
binders["EVT_TOOL"] = binders["EVT_MENU"]
binders["EVT_MENU_RANGE"] = PyEventBinder(kinds["MENU"], 2)
binders["EVT_MOUSE_EVENTS"] = PyEventBinder([kinds[n] for n in "LEFT_DOWN LEFT_UP LEFT_DCLICK RIGHT_DOWN RIGHT_UP RIGHT_DCLICK MIDDLE_DOWN MIDDLE_UP MIDDLE_DCLICK MOTION ENTER_WINDOW LEAVE_WINDOW MOUSEWHEEL".split()])
binders["EVT_COMMAND_SCROLL"] = binders["EVT_SCROLL"]
for _n in "TOP BOTTOM LINEUP LINEDOWN PAGEUP PAGEDOWN THUMBTRACK THUMBRELEASE CHANGED".split():
    binders[f"EVT_COMMAND_SCROLL_{_n}"] = binders[f"EVT_SCROLL_{_n}"]

EVENT_PROPAGATE_NONE, EVENT_PROPAGATE_MAX = 0, 0x7FFFFFFF
wxEVT_NULL = 0


class Event(Props):
    def __init__(self, id=0, eventType=0):
        self._id, self._type, self._from, self._skipped = id, eventType, None, False
        self._up = isinstance(self, CommandEvent)
        self._time = int(time.monotonic() * 1000)

    def GetEventType(self):
        return self._type

    def SetEventType(self, t):
        self._type = t

    def GetId(self):
        return self._id

    def SetId(self, i):
        self._id = i

    def GetEventObject(self):
        return self._from

    def SetEventObject(self, o):
        self._from = o

    def GetTimestamp(self):
        return self._time

    def Skip(self, skip=True):
        self._skipped = skip

    def GetSkipped(self):
        return self._skipped

    def StopPropagation(self):
        self._up = False
        return 1

    def ResumePropagation(self, _=1):
        self._up = True

    def ShouldPropagate(self):
        return self._up

    def IsCommandEvent(self):
        return isinstance(self, CommandEvent)

    def Clone(self):
        import copy

        return copy.copy(self)


class PyEvent(Event):
    pass


class CommandEvent(Event):
    def __init__(self, commandEventType=0, id=0, value=None):
        super().__init__(id, commandEventType)
        self._value = value

    def GetString(self):
        v = self._value
        o = self._from
        if v is not None and not isinstance(v, str) and hasattr(o, "GetString") and not isinstance(v, bool):
            return o.GetString(v) if 0 <= v < o.GetCount() else ""
        return v if isinstance(v, str) else ""

    def SetString(self, s):
        self._value = s

    def GetInt(self):
        return int(self._value) if isinstance(self._value, (int, float)) else 0

    SetInt = SetSelection = SetExtraLong = SetValue = SetString

    GetSelection = GetExtraLong = GetInt

    def GetValue(self):
        return self._value

    GetPosition = GetInt

    def IsChecked(self):
        return bool(self._value)

    Checked = IsChecked

    def IsSelection(self):
        return self._value not in (None, -1)

    def GetClientData(self):
        o = self._from
        return getattr(self, "_data", None) if not hasattr(o, "GetCount") else o.GetClientData(self._value)

    def SetClientData(self, d):
        self._data = d

    GetClientObject, SetClientObject = GetClientData, SetClientData


class PyCommandEvent(CommandEvent):
    pass


class NotifyEvent(CommandEvent):
    _allowed = True

    def Veto(self):
        self._allowed = False

    def Allow(self):
        self._allowed = True

    def IsAllowed(self):
        return self._allowed


SpinEvent = SpinDoubleEvent = NotifyEvent


class BookCtrlEvent(NotifyEvent):
    def __init__(self, commandEventType=0, id=0, sel=-1, oldSel=-1):
        super().__init__(commandEventType, id, sel)
        self._old = oldSel

    def GetOldSelection(self):
        return self._old


NotebookEvent = BookCtrlEvent


class ListEvent(NotifyEvent):
    def __init__(self, commandEventType=0, id=0, item=-1, col=-1):
        super().__init__(commandEventType, id, item)
        self._col = col

    def GetIndex(self):
        return self._value

    def GetColumn(self):
        return self._col

    def GetItem(self):
        return self._from.GetItem(self._value)

    def GetText(self):
        return self._from.GetItemText(self._value) if self._value >= 0 else ""

    GetLabel = GetText

    def GetData(self):
        return self._from.GetItemData(self._value)

    def GetPoint(self):
        return Point(0, 0)

    def IsEditCancelled(self):
        return False


class TreeEvent(NotifyEvent):
    def GetItem(self):
        return self._value

    def GetOldItem(self):
        return getattr(self, "_old", None)


class SplitterEvent(NotifyEvent):
    def GetSashPosition(self):
        return self._value or 0

    def SetSashPosition(self, p):
        self._value = p


class CloseEvent(Event):
    _can, vetoed = True, False

    def CanVeto(self):
        return self._can

    def SetCanVeto(self, can):
        self._can = can

    def Veto(self, veto=True):
        self.vetoed = veto

    def GetVeto(self):
        return self.vetoed

    def GetLoggingOff(self):
        return False


class TimerEvent(Event):
    def __init__(self, timer=None):
        super().__init__(timer.GetId() if timer else 0, kinds["TIMER"])
        self._timer = timer

    def GetTimer(self):
        return self._timer

    def GetInterval(self):
        return self._timer.GetInterval()


class SizeEvent(Event):
    def __init__(self, sz=(0, 0), id=0):
        super().__init__(id, kinds["SIZE"])
        self._size = Size(*sz)

    def GetSize(self):
        return self._size

    def GetRect(self):
        return Rect(0, 0, *self._size)


class MoveEvent(Event):
    def GetPosition(self):
        return Point(0, 0)


class _Plain(Event):
    def __init__(self, id=0, *_, **__):
        super().__init__(id)


PaintEvent = EraseEvent = InitDialogEvent = SysColourChangedEvent = NavigationKeyEvent = MouseCaptureLostEvent = ProcessEvent_ = WindowDestroyEvent = _Plain


class FocusEvent(_Plain):
    def GetWindow(self):
        return None


class ShowEvent(Event):
    def __init__(self, id=0, show=False):
        super().__init__(id, kinds["SHOW"])
        self._show = show

    def IsShown(self):
        return self._show

    GetShow = IsShown


class ActivateEvent(Event):
    def __init__(self, type=0, active=True, id=0):
        super().__init__(id, type)
        self._active = active

    def GetActive(self):
        return self._active


class IdleEvent(_Plain):
    def RequestMore(self, _=True):
        pass


class UpdateUIEvent(CommandEvent):
    def Enable(self, on):
        self._from.Enable(on)

    def Check(self, on):
        self._from.SetValue(on)

    def Show(self, on):
        self._from.Show(on)

    def SetText(self, t):
        self._from.SetLabel(t)


class _Keys(Event):
    ctrl = shift = alt = meta = False

    def ControlDown(self):
        return self.ctrl

    CmdDown = RawControlDown = ControlDown

    def ShiftDown(self):
        return self.shift

    def AltDown(self):
        return self.alt

    def MetaDown(self):
        return self.meta

    def HasModifiers(self):
        return self.ctrl or self.alt

    def HasAnyModifiers(self):
        return self.ctrl or self.alt or self.shift

    def GetModifiers(self):
        return self.alt * 1 + self.ctrl * 2 + self.shift * 4


class KeyEvent(_Keys):
    def __init__(self, keyEventType=0, key=0):
        super().__init__(0, keyEventType)
        self.key = key

    def GetKeyCode(self):
        return self.key

    GetUnicodeKey = GetRawKeyCode = GetKeyCode


class MouseEvent(_Keys):
    def __init__(self, mouseEventType=0, x=0, y=0):
        super().__init__(0, mouseEventType)
        self.x, self.y, self.down, self.wheel = x, y, False, 0

    def GetX(self):
        return self.x

    def GetY(self):
        return self.y

    def GetPosition(self):
        return Point(self.x, self.y)

    def GetLogicalPosition(self, _dc=None):
        return Point(self.x, self.y)

    def LeftDown(self):
        return self._type == kinds["LEFT_DOWN"]

    def LeftUp(self):
        return self._type == kinds["LEFT_UP"]

    def LeftDClick(self):
        return self._type == kinds["LEFT_DCLICK"]

    def RightDown(self):
        return False

    RightUp = MiddleDown = MiddleUp = RightIsDown = MiddleIsDown = RightDown

    def LeftIsDown(self):
        return self.down

    def Dragging(self):
        return self.down and self._type == kinds["MOTION"]

    def Moving(self):
        return not self.down and self._type == kinds["MOTION"]

    def Entering(self):
        return False

    Leaving = Entering

    def GetWheelRotation(self):
        return self.wheel

    def GetWheelDelta(self):
        return 120

    def GetWheelAxis(self):
        return 0

    def GetButton(self):
        return 1 if self.down or self.LeftUp() else -1


# ---- What handles events


class Object(Props):
    pass


class EvtHandler(Object):
    def __init__(self):
        self._setup()

    def _setup(self):
        # (A plugin's class may use a window before its base's __init__ was called)
        if "_handlers" not in self.__dict__:
            self._handlers, self._handles = [], True

    def Bind(self, event, handler, source=None, id=ID_ANY, id2=ID_ANY):
        self._setup()
        if not callable(handler):
            raise TypeError(f"{handler!r} can't be called")
        for t in event.evtType:
            self._handlers.insert(0, (t, source.GetId() if source is not None else int(id), int(id2), handler))

    def Connect(self, id, lastId, eventType, func):
        self._setup()
        self._handlers.insert(0, (eventType, id, lastId, func))

    def Unbind(self, event, source=None, id=ID_ANY, id2=ID_ANY, handler=None):
        want = source.GetId() if source is not None else int(id)
        for h in list(self._handlers):
            if h[0] in event.evtType and (want == ID_ANY or h[1] == want) and (handler is None or h[3] == handler):
                self._handlers.remove(h)
                return True
        return False

    def binds(self, *names):
        return any(h[0] in [kinds[n] for n in names] for h in self.__dict__.get("_handlers", ()))

    def _above(self):
        return None

    def _own(self, event):
        """This one's handlers for @a event; True: one of them took it."""
        for h in list(self._handlers) if self._handles else ():
            t, first, last, call = h
            if t != event._type or not (first in (ID_ANY, event._id) or (last != ID_ANY and first <= event._id <= last)) or h not in self._handlers:
                continue
            event._skipped = False
            call(event)
            if not event._skipped:
                return True
        return False

    def ProcessEvent(self, event):
        self._setup()
        at = self
        while at is not None:
            if at._own(event):
                return True
            if not event._up or getattr(at, "_ends", False):
                break
            at = at._above()
        event._skipped = True
        app = loop.app
        return app is not None and self is not app and app._own(event)

    HandleWindowEvent = ProcessEventLocally = SafelyProcessEvent = ProcessEvent

    def GetEventHandler(self):
        return self

    def AddPendingEvent(self, event):
        loop.later(self.ProcessEvent, event)

    def QueueEvent(self, event):
        loop.later(self.ProcessEvent, event)

    def SetEvtHandlerEnabled(self, on):
        self._handles = on

    def GetEvtHandlerEnabled(self):
        return self._handles

    def CallAfter(self, call, *a, **k):
        CallAfter(call, *a, **k)


# ---- The loop


class Loop:
    # What to look at after each thing that was done
    after = []

    def __init__(self):
        self.app = None
        self.pending = deque()
        self.timers = []
        self.n = itertools.count()
        self.tops = []  # Windows on the page, the first made first
        self.modal = []  # Dialogs that everything else waits for
        self.depth = 0
        self.shown = {}
        self.at = 0.0
        self.busy = False

    def later(self, call, *a, **k):
        self.pending.append((call, a, k))
        _sharedcopper.wake()
        if box.ident() != box.MAIN and time.monotonic() - self.at > 0.05:
            # (A thread that computes gives the windows a turn when it has something to say)
            box.sleep(0)

    def call(self, call, *a, **k):
        """A handler that fails doesn't end the program, as in wxPython: it is said, and the windows stay."""
        try:
            return call(*a, **k)
        except Exception as e:
            _sharedcopper.problem(box.trace(e).rstrip())
        finally:
            for each in self.after:
                each()

    def show(self, now=True):
        """The app gets the windows that changed."""
        from ._view import panel

        t = time.monotonic()
        if self.busy or not now and t - self.at < 0.1:
            return
        self.busy = True
        try:
            there = {}
            for top in list(self.tops):
                if top._shown:
                    # (One that everything waits for: the others can't be used until it's answered)
                    there[top._key] = {**panel(top), "waits": self.waits(top), "seen": top._seen}
            for key in [k for k in self.shown if k not in there]:
                del self.shown[key]
                _sharedcopper.close(key)
            for key, what in there.items():
                said = json.dumps(what)
                if self.shown.get(key) != said:
                    self.shown[key] = said
                    _sharedcopper.show(key, said)
        finally:
            self.busy = False
            self.at = time.monotonic()

    def waits(self, top):
        """It can't be used: a dialog that was opened since has to be answered first."""
        return bool(self.modal) and top is not self.modal[-1] and top._since < self.modal[-1]._since

    def once(self, wait=True):
        """The next thing there is to do; with @a wait, when there is one."""
        if self.pending:
            call, a, k = self.pending.popleft()
            self.call(call, *a, **k)
            return True
        now = time.monotonic()
        if self.timers and self.timers[0][0] <= now:
            _, _, fire = heapq.heappop(self.timers)
            self.call(fire)
            return True
        self.show()
        if self.pending:
            return True
        left = -1 if not self.timers else max(0, self.timers[0][0] - now) * 1000
        said = box.wait(_sharedcopper.next(left if wait else 0))
        if said is None:
            return False
        self.take(json.loads(said))
        return True

    def take(self, m):
        _project.changed()
        top = next((t for t in self.tops if t._key == m["window"]), None)
        if top is None or not top._shown or self.waits(top):
            return
        if m["kind"] == "close":
            # (It is off the page already, and comes back if the plugin wants to keep it)
            self.shown.pop(top._key, None)
            top._seen = 0
            self.call(top._asked_to_close)
            return
        top._seen = max(top._seen, m["n"])
        w = top._parts.get(m["id"])
        if w:
            what, part = w
            self.call(what._input, part, m["kind"], m.get("value"))

    def until(self, done):
        self.depth += 1
        try:
            while not done():
                self.once()
        finally:
            self.depth -= 1

    def at_time(self, seconds, fire):
        entry = (time.monotonic() + seconds, next(self.n), fire)
        heapq.heappush(self.timers, entry)
        _sharedcopper.wake()
        return entry

    def forget(self, entry):
        if entry in self.timers:
            self.timers.remove(entry)
            heapq.heapify(self.timers)


loop = Loop()


def changed():
    """A window changed while the program goes on (a gauge in a long loop): the app hears of it now and then."""
    if loop.depth and not loop.busy and box.ident() == box.MAIN:
        loop.show(now=False)


def CallAfter(call, *a, **k):
    if not callable(call):
        raise TypeError("callableObj is not callable")
    loop.later(call, *a, **k)


def PostEvent(target, event):
    target.AddPendingEvent(event)


def SafeYield(win=None, onlyIfNeeded=False):
    return Yield()


def Yield(onlyIfNeeded=False):
    loop.show()
    while loop.once(wait=False):
        pass
    return True


YieldIfNeeded = Yield


def WakeUpIdle():
    pass


class Timer(EvtHandler):
    def __init__(self, owner=None, id=ID_ANY):
        super().__init__()
        self._owner, self._tid = owner, NewId() if id == ID_ANY else id
        self._ms, self._one, self._entry = 0, False, None

    def SetOwner(self, owner, id=ID_ANY):
        self._owner, self._tid = owner, self._tid if id == ID_ANY else id

    def GetOwner(self):
        return self._owner

    def GetId(self):
        return self._tid

    def GetInterval(self):
        return self._ms

    def IsRunning(self):
        return self._entry is not None

    def IsOneShot(self):
        return self._one

    def Start(self, milliseconds=-1, oneShot=False):
        self.Stop()
        self._ms = self._ms if milliseconds == -1 else milliseconds
        self._one = oneShot
        self._entry = loop.at_time(self._ms / 1000, self._fire)
        return True

    def StartOnce(self, milliseconds=-1):
        return self.Start(milliseconds, True)

    def Stop(self):
        if self._entry:
            loop.forget(self._entry)
        self._entry = None

    def _fire(self):
        if getattr(self._owner, "_gone", False):
            self._entry = None
            return
        self._entry = None if self._one else loop.at_time(max(0.01, self._ms / 1000), self._fire)
        self.Notify()

    def Notify(self):
        e = TimerEvent(self)
        e.SetEventObject(self)
        (self._owner or self).ProcessEvent(e)

    def Destroy(self):
        self.Stop()


class PyTimer(Timer):
    def __init__(self, notify):
        super().__init__()
        self.Notify = notify


class CallLater:
    def __init__(self, millis, callableObj, *a, **k):
        self._call, self._a, self._k, self._ms, self._entry, self._ran, self.result = callableObj, a, k, millis, None, False, None
        self.Start()

    def Start(self, millis=None, *a, **k):
        self.Stop()
        self._ms = self._ms if millis is None else millis
        self._a, self._k = a or self._a, k or self._k
        self._ran = False
        self._entry = loop.at_time(self._ms / 1000, self._fire)

    Restart = Start

    def Stop(self):
        if self._entry:
            loop.forget(self._entry)
        self._entry = None

    def _fire(self):
        self._entry, self._ran = None, True
        self.result = self._call(*self._a, **self._k)

    def IsRunning(self):
        return self._entry is not None

    def HasRun(self):
        return self._ran

    def GetInterval(self):
        return self._ms

    def GetResult(self):
        return self.result

    def SetArgs(self, *a, **k):
        self._a, self._k = a, k

    Notify = _fire
    Interval = property(GetInterval)
    Result = property(GetResult)


FutureCall = CallLater


def IsMainThread():
    return threading.get_ident() == box.MAIN


def MilliSleep(ms):
    time.sleep(ms / 1000)


def Sleep(s):
    time.sleep(s)
