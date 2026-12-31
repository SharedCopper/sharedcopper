# SPDX-License-Identifier: AGPL-3.0-or-later
from .._events import CommandEvent, Event, NewEventType, PyEventBinder


def _new(base):
    kind = NewEventType()

    class New(base):
        def __init__(self, *a, **k):
            super().__init__(*a)
            self._type = kind
            self.__dict__.update(k)

    return New, PyEventBinder(kind, 1)


def NewEvent():
    return _new(Event)


def NewCommandEvent():
    return _new(CommandEvent)
