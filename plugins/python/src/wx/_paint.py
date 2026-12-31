# SPDX-License-Identifier: AGPL-3.0-or-later
#
# What a plugin paints itself (a preview, a diagram): its lines, shapes, and texts, kept as they are and drawn by the app
# (a "drawing" of plugins/api/src/views.ts), sharp at any size.

import math

from . import _values as v
from ._events import Object, PaintEvent, kinds, loop
from ._values import Brush, Colour, Font, Pen, RealPoint, Rect, Size, ink

# What the app takes in one drawing
SHAPES, POINTS = 1900, 1900
MOUSE = ("LEFT_DOWN", "LEFT_UP", "LEFT_DCLICK", "MOTION")


def painted(w):
    """What @a w paints, as a drawing; None: it doesn't."""
    bitmap = getattr(w, "_bitmap", None) if w._kind is None else None
    if bitmap is not None and bitmap.size.width and not w.binds("PAINT"):
        canvas = Canvas(bitmap.size)
        canvas.picture(bitmap, 0, 0, *bitmap.size)
        w._drawn = canvas.shapes
    elif not w.binds("PAINT"):
        return None
    elif w._dirty or w._drawn is None:
        w._dirty = False
        w._canvas = Canvas(w.GetClientSize(), w._bg)
        e = PaintEvent(w._id)
        e.SetEventType(kinds["PAINT"])
        e.SetEventObject(w)
        loop.call(w._own, e)
        w._drawn = w._canvas.shapes
    if not w._drawn:
        return None
    from ._controls import cut, view

    width, height = w.GetClientSize()
    # (For a person who can't see it: what is written in it)
    says = " ".join(s["text"].strip() for s in w._drawn if s.get("text"))[:80].strip()
    look = {"natural": True, "disabled": not w.IsEnabled() or None, "tip": w._tip or None}
    if w.binds(*MOUSE):
        look["id"] = w._part()
    return view("drawing", **look, label=cut(w._tip or (w._name if w._name != type(w).__name__ else "") or says or "Drawing", 500), width=max(1, width), height=max(1, height), shapes=w._drawn[:SHAPES])


class Canvas:
    """Where a DC draws: shapes, over what was there before."""

    def __init__(self, size, on=None):
        self.size = Size(*size)
        self.shapes = []
        self.on = on.Get(False) if on is not None and on.IsOk() else (255, 255, 255)

    def fill(self, colour):
        self.shapes = [{"rect": [0, 0, max(1, self.size.width), max(1, self.size.height)], "fill": ink(colour, self.on)}]
        self.on = Colour(colour).Get(False)

    def add(self, shape, pen, brush, scale=1.0):
        look = {}
        if brush is not None and brush.style != v.BRUSHSTYLE_TRANSPARENT and brush.colour.IsOk() and brush.colour.alpha > 0:
            look["fill"] = ink(brush.colour, self.on)
        if pen is not None and pen.style != v.PENSTYLE_TRANSPARENT and pen.colour.IsOk() and pen.colour.alpha > 0:
            look["stroke"] = ink(pen.colour, self.on)
            look["width"] = round(max(1, pen.width) * scale, 3)
            if pen.style in (101, 102, 103, 104, 105):
                look["dashed"] = True
        if look and len(self.shapes) < SHAPES:
            self.shapes.append({**shape, **look})

    def path(self, points, pen, brush, closed=False, scale=1.0):
        points = [[round(x, 2), round(y, 2)] for x, y in points if math.isfinite(x) and math.isfinite(y)]
        if len(points) == 1:
            points = points * 2
        if len(points) < 2:
            return
        step = -(-len(points) // POINTS)
        self.add({"path": points[::step], **({"closed": True} if closed else {})}, pen, brush, scale)

    def picture(self, p, x, y, w, h):
        """@a p, or what was drawn on it, there and as large as that."""
        if p._canvas is not None:
            self.copy(p._canvas, x, y, w / max(1, p._canvas.size.width))
        elif p._href() and len(self.shapes) < SHAPES:
            self.shapes.append({"image": p._href(), "rect": [round(n, 2) for n in (x, y, w, h)]})

    def copy(self, other, x, y, k=1.0):
        go = lambda p: [round(p[0] * k + x, 2), round(p[1] * k + y, 2)]
        for s in other.shapes[: SHAPES - len(self.shapes)]:
            s = dict(s)
            if "rect" in s:
                s["rect"] = [*go(s["rect"]), round(s["rect"][2] * k, 2), round(s["rect"][3] * k, 2)]
            elif "circle" in s:
                s["circle"] = [*go(s["circle"]), round(s["circle"][2] * k, 2)]
            elif "path" in s:
                s["path"] = [go(p) for p in s["path"]]
            else:
                s["at"] = go(s["at"])
            for n in ("width", "size", "r"):
                if n in s:
                    s[n] = round(s[n] * k, 3)
            self.shapes.append(s)

    def text(self, s, x, y, font, colour, scale=1.0):
        for i, line in enumerate(s.split("\n")):
            if line.strip() and len(self.shapes) < SHAPES:
                size = font.size / 0.75 * scale
                self.shapes.append({"text": line[:100], "at": [round(x, 2), round(y + (i + 0.5) * font.height() * scale, 2)], "size": round(size, 2), "align": "start", "fill": ink(colour, self.on)})


def ellipse(x, y, rx, ry, a=0.0, b=2 * math.pi):
    n = max(8, min(72, int(6 + math.sqrt(max(abs(rx), abs(ry))) * 4)))
    n = max(2, round(n * min(1, abs(b - a) / (2 * math.pi))))
    return [(x + rx * math.cos(a + (b - a) * i / n), y + ry * math.sin(a + (b - a) * i / n)) for i in range(n + 1)]


def _xy(a, n=2):
    """@a n numbers, given alone or as a point and a size."""
    out = []
    while len(out) < n:
        x, *a = a
        out.extend(x if not isinstance(x, (int, float)) else [x])
    return out, a


class DC(Object):
    def __init__(self, what=None, *_):
        self._canvas = getattr(what, "_canvas", None) or Canvas(what.GetClientSize() if hasattr(what, "GetClientSize") else (400, 300), getattr(what, "_bg", None))
        self._pen, self._brush, self._font, self._fg, self._bg_, self._back = Pen(), Brush(), Font(getattr(what, "_font", None) or Font()), v.BLACK, v.WHITE, Brush(getattr(what, "_bg", None) or v.WHITE)
        self._ox = self._oy = 0.0
        self._sx = self._sy = 1.0
        if isinstance(what, v._Picture):
            self.SelectObject(what)

    def IsOk(self):
        return True

    def _at(self, x, y):
        return x * self._sx + self._ox, y * self._sy + self._oy

    # Its state

    def SetPen(self, p):
        self._pen = p

    def GetPen(self):
        return self._pen

    def SetBrush(self, b):
        self._brush = b

    def GetBrush(self):
        return self._brush

    def SetFont(self, f):
        self._font = Font(f)

    def GetFont(self):
        return self._font

    def SetTextForeground(self, c):
        self._fg = Colour(c)

    def GetTextForeground(self):
        return self._fg

    def SetTextBackground(self, c):
        self._bg_ = Colour(c)

    def GetTextBackground(self):
        return self._bg_

    def SetBackground(self, b):
        self._back = b if isinstance(b, Brush) else Brush(b)

    def GetBackground(self):
        return self._back

    def _none(self, *_, **__):
        return True

    SetBackgroundMode = SetLogicalFunction = SetAxisOrientation = SetMapMode = SetLayoutDirection = SetPalette = StartDoc = EndDoc = StartPage = EndPage = Flush = _none
    SetClippingRegion = SetDeviceClippingRegion = DestroyClippingRegion = SelectObjectAsSource = CalcBoundingBox = ResetBoundingBox = _none

    def SetDeviceOrigin(self, x, y):
        self._ox, self._oy = x, y

    def SetLogicalOrigin(self, x, y):
        self._ox, self._oy = -x * self._sx, -y * self._sy

    def SetUserScale(self, x, y):
        self._sx, self._sy = x, y

    SetLogicalScale = SetUserScale

    def GetUserScale(self):
        return self._sx, self._sy

    def GetSize(self):
        return Size(*self._canvas.size)

    def GetTextExtent(self, s, *_):
        lines = str(s).split("\n")
        return Size(round(max(self._font.width(t) for t in lines)), self._font.height() * len(lines))

    GetMultiLineTextExtent = GetTextExtent

    def GetFullTextExtent(self, s, font=None):
        f = font or self._font
        return round(f.width(s)), f.height(), 3, 0

    def GetPartialTextExtents(self, s):
        return [round(self._font.width(s[: i + 1])) for i in range(len(s))]

    def GetCharWidth(self):
        return round(self._font.width("x"))

    def GetCharHeight(self):
        return self._font.height()

    def GetPPI(self):
        return Size(96, 96)

    def GetContentScaleFactor(self):
        return 1.0

    def LogicalToDeviceX(self, x):
        return round(x * self._sx + self._ox)

    def LogicalToDeviceY(self, y):
        return round(y * self._sy + self._oy)

    # What it draws

    def Clear(self):
        self._canvas.fill(self._back.colour if self._back.colour.IsOk() else v.WHITE)

    def _path(self, points, closed=False, brush=None):
        self._canvas.path([self._at(x, y) for x, y in points], self._pen, brush, closed, self._sx)

    def DrawLine(self, *a):
        (x1, y1, x2, y2), _ = _xy(a, 4)
        self._path([(x1, y1), (x2, y2)])

    def DrawLines(self, points, xoffset=0, yoffset=0):
        self._path([(p[0] + xoffset, p[1] + yoffset) for p in points])

    DrawSpline = DrawLines

    def DrawPolygon(self, points, xoffset=0, yoffset=0, fill_style=1):
        self._path([(p[0] + xoffset, p[1] + yoffset) for p in points], True, self._brush)

    def DrawPolygonList(self, polygons, pens=None, brushes=None):
        for i, p in enumerate(polygons):
            if pens is not None:
                self.SetPen(pens[i] if isinstance(pens, (list, tuple)) else pens)
            if brushes is not None:
                self.SetBrush(brushes[i] if isinstance(brushes, (list, tuple)) else brushes)
            self.DrawPolygon(p)

    def DrawPolyPolygon(self, polygons, *a):
        for p in polygons:
            self.DrawPolygon(p)

    def DrawRoundedRectangle(self, *a):
        (x, y, w, h), rest = _xy(a, 4)
        r = rest[0] if rest else 0
        x, y = self._at(x, y)
        w, h = w * self._sx, h * self._sy
        # (Its line lies inside)
        self._canvas.add({"rect": [round(min(x, x + w), 2), round(min(y, y + h), 2), round(abs(w), 2), round(abs(h), 2)], **({"r": round(abs(r) * self._sx, 2)} if r else {})}, self._pen, self._brush, self._sx)

    DrawRectangle = DrawRoundedRectangle

    def DrawCircle(self, *a):
        (x, y), (r, *_) = _xy(a)
        x, y = self._at(x, y)
        self._canvas.add({"circle": [round(x, 2), round(y, 2), round(abs(r) * self._sx, 2)]}, self._pen, self._brush, self._sx)

    def DrawEllipse(self, *a):
        (x, y, w, h), _ = _xy(a, 4)
        self._path(ellipse(x + w / 2, y + h / 2, w / 2, h / 2)[:-1], True, self._brush)

    def DrawArc(self, *a):
        (x1, y1, x2, y2, xc, yc), _ = _xy(a, 6)
        r = math.hypot(x1 - xc, y1 - yc)
        a1, a2 = math.atan2(y1 - yc, x1 - xc), math.atan2(y2 - yc, x2 - xc)
        # (Against the clock, on the screen)
        while a2 >= a1:
            a2 -= 2 * math.pi
        self._path([*ellipse(xc, yc, r, r, a1, a2), (xc, yc)] if self._brush.style != v.BRUSHSTYLE_TRANSPARENT else ellipse(xc, yc, r, r, a1, a2), False, self._brush)

    def DrawEllipticArc(self, *a):
        (x, y, w, h, start, end), _ = _xy(a, 6)
        self._path(ellipse(x + w / 2, y + h / 2, w / 2, h / 2, -math.radians(start), -math.radians(end)), False, None)

    def DrawPoint(self, *a):
        (x, y), _ = _xy(a)
        self._path([(x, y), (x + 0.5, y)])

    def DrawText(self, text, *a):
        (x, y), _ = _xy(a)
        self._canvas.text(str(text), *self._at(x, y), self._font, self._fg, self._sx)

    def DrawRotatedText(self, text, *a):
        (x, y), _ = _xy(a)
        self.DrawText(text, x, y)

    def DrawLabel(self, text, *a, **k):
        a = [x for x in a if not isinstance(x, v.Bitmap)]
        rect = k.get("rect") or a[0]
        align = k.get("alignment", a[1] if len(a) > 1 and isinstance(a[1], int) else 0)
        x, y, w, h = rect
        tw, th = self.GetTextExtent(text)
        x += (w - tw) / 2 if align & v.ALIGN_CENTER_HORIZONTAL else w - tw if align & v.ALIGN_RIGHT else 0
        y += (h - th) / 2 if align & v.ALIGN_CENTER_VERTICAL else h - th if align & v.ALIGN_BOTTOM else 0
        self.DrawText(text, x, y)

    def GradientFillLinear(self, rect, first, last, *_):
        x, y, w, h = rect
        self._canvas.add({"rect": [x, y, w, h]}, None, Brush(first))

    GradientFillConcentric = GradientFillLinear

    def DrawBitmap(self, bitmap, *a, **k):
        x, y = (k["x"], k["y"]) if "x" in k else k["pt"] if "pt" in k else a[:2] if isinstance(a[0], (int, float)) else a[0]
        self._canvas.picture(bitmap, *self._at(x, y), bitmap.size.width * self._sx, bitmap.size.height * self._sy)

    DrawIcon = DrawBitmap

    def SelectObject(self, bitmap):
        """Draw on @a bitmap from here on (a MemoryDC)."""
        if bitmap is None or not bitmap.size.width:
            return
        if bitmap._canvas is None:
            on = Canvas(bitmap.size)
            on.picture(bitmap, 0, 0, *bitmap.size)
            bitmap._canvas = on
        self._canvas = bitmap._canvas

    SelectObjectAsSource = SelectObject

    def Blit(self, x, y, _w, _h, source, xsrc=0, ysrc=0, *_, **__):
        x, y = self._at(x, y)
        if source._canvas is not self._canvas:
            self._canvas.copy(source._canvas, x - xsrc * self._sx, y - ysrc * self._sy, self._sx)
        return True

    def StretchBlit(self, x, y, w, h, source, xsrc, ysrc, wsrc, *_, **__):
        x, y = self._at(x, y)
        k = w * self._sx / max(1, wsrc)
        self._canvas.copy(source._canvas, x - xsrc * k, y - ysrc * k, k)
        return True

    def _nothing(self, *_, **__):
        pass

    DrawCheckMark = CrossHair = FloodFill = _nothing

    def DrawLineList(self, lines, pens=None):
        for i, line in enumerate(lines):
            if pens is not None:
                self.SetPen(pens[i] if isinstance(pens, (list, tuple)) else pens)
            self.DrawLine(*line)

    def DrawRectangleList(self, rects, pens=None, brushes=None):
        for i, r in enumerate(rects):
            if pens is not None:
                self.SetPen(pens[i] if isinstance(pens, (list, tuple)) else pens)
            if brushes is not None:
                self.SetBrush(brushes[i] if isinstance(brushes, (list, tuple)) else brushes)
            self.DrawRectangle(*r)

    def GetGraphicsContext(self):
        return GraphicsContext(self)

    def SetGraphicsContext(self, _):
        pass


PaintDC = BufferedPaintDC = AutoBufferedPaintDC = BufferedDC = ClientDC = WindowDC = GCDC = MemoryDC = DC


def AutoBufferedPaintDCFactory(w):
    return DC(w)


def ScreenDC():
    return DC()


class DCClipper:
    def __init__(self, *_):
        pass


DCPenChanger = DCBrushChanger = DCTextColourChanger = DCFontChanger = DCClipper


# ---- GraphicsContext: with its own places, and paths


class GraphicsMatrix(Object):
    def __init__(self, a=1.0, b=0.0, c=0.0, d=1.0, tx=0.0, ty=0.0):
        self.m = (a, b, c, d, tx, ty)

    def Get(self):
        return self.m

    def Set(self, *a):
        self.m = GraphicsMatrix(*a).m

    def _then(self, a, b, c, d, tx, ty):
        """First this one's numbers, then what was there."""
        A, B, C, D, X, Y = self.m
        self.m = (a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, tx * A + ty * C + X, tx * B + ty * D + Y)

    def Concat(self, t):
        self._then(*t.m)

    def Translate(self, x, y):
        self._then(1, 0, 0, 1, x, y)

    def Scale(self, x, y):
        self._then(x, 0, 0, y, 0, 0)

    def Rotate(self, r):
        c, s = math.cos(r), math.sin(r)
        self._then(c, s, -s, c, 0, 0)

    def TransformPoint(self, x, y):
        a, b, c, d, tx, ty = self.m
        return a * x + c * y + tx, b * x + d * y + ty

    def Invert(self):
        a, b, c, d, tx, ty = self.m
        det = a * d - b * c
        self.m = (d / det, -b / det, -c / det, a / det, (c * ty - d * tx) / det, (b * tx - a * ty) / det)

    def IsIdentity(self):
        return self.m == (1, 0, 0, 1, 0, 0)

    def scale(self):
        a, b, c, d, *_ = self.m
        return math.sqrt(abs(a * d - b * c)) or 1.0


class GraphicsPath(Object):
    def __init__(self):
        self.parts = []  # [points, closed]

    def _last(self):
        return self.parts[-1][0][-1] if self.parts else (0.0, 0.0)

    def MoveToPoint(self, *a):
        (x, y), _ = _xy(a)
        self.parts.append([[(x, y)], False])

    def _add(self, points):
        if not self.parts:
            self.parts.append([[], False])
        elif self.parts[-1][1]:
            self.parts.append([[self.parts[-1][0][0]], False])
        self.parts[-1][0].extend(points)

    def AddLineToPoint(self, *a):
        (x, y), _ = _xy(a)
        self._add([(x, y)])

    def AddCurveToPoint(self, *a):
        (ax, ay, bx, by, x, y), _ = _xy(a, 6)
        x0, y0 = self._last()
        t = [i / 16 for i in range(1, 17)]
        self._add([((1 - s) ** 3 * x0 + 3 * (1 - s) ** 2 * s * ax + 3 * (1 - s) * s * s * bx + s**3 * x, (1 - s) ** 3 * y0 + 3 * (1 - s) ** 2 * s * ay + 3 * (1 - s) * s * s * by + s**3 * y) for s in t])

    def AddQuadCurveToPoint(self, cx, cy, x, y):
        x0, y0 = self._last()
        self.AddCurveToPoint(x0 + 2 / 3 * (cx - x0), y0 + 2 / 3 * (cy - y0), x + 2 / 3 * (cx - x), y + 2 / 3 * (cy - y), x, y)

    def AddArc(self, *a):
        (x, y), (r, start, end, *way) = _xy(a)
        clockwise = way[0] if way else True
        if clockwise:
            while end < start:
                end += 2 * math.pi
        else:
            while end > start:
                end -= 2 * math.pi
        arc = ellipse(x, y, r, r, start, end)
        # (From where it is, a line leads to the arc)
        self._add(arc) if self.parts and not self.parts[-1][1] else self.parts.append([arc, False])

    def AddArcToPoint(self, x1, y1, x2, y2, r):
        self._add([(x1, y1), (x2, y2)])

    def AddCircle(self, x, y, r):
        self.parts.append([ellipse(x, y, r, r)[:-1], True])

    def AddEllipse(self, x, y, w, h):
        self.parts.append([ellipse(x + w / 2, y + h / 2, w / 2, h / 2)[:-1], True])

    def AddRectangle(self, x, y, w, h):
        self.parts.append([[(x, y), (x + w, y), (x + w, y + h), (x, y + h)], True])

    def AddRoundedRectangle(self, x, y, w, h, r):
        r = min(abs(r), abs(w) / 2, abs(h) / 2)
        q = math.pi / 2
        corners = [(x + w - r, y + r, -q), (x + w - r, y + h - r, 0), (x + r, y + h - r, q), (x + r, y + r, 2 * q)]
        self.parts.append([[p for cx, cy, a in corners for p in ellipse(cx, cy, r, r, a, a + q)], True])

    def AddPath(self, p):
        self.parts.extend([list(points), closed] for points, closed in p.parts)

    def CloseSubpath(self):
        if self.parts:
            self.parts[-1][1] = True

    def GetCurrentPoint(self):
        return RealPoint(*self._last())

    def GetBox(self):
        points = [p for part, _ in self.parts for p in part] or [(0, 0)]
        xs, ys = zip(*points)
        return Rect(min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys))

    def Contains(self, *_):
        return False

    def Transform(self, m):
        for part in self.parts:
            part[0] = [m.TransformPoint(*p) for p in part[0]]


class GraphicsContext(Object):
    def __init__(self, dc=None):
        self._canvas = getattr(dc, "_canvas", None) or Canvas((400, 300))
        self._pen, self._brush, self._font, self._fg, self._m, self._kept = None, None, Font(), v.BLACK, GraphicsMatrix(), []

    @staticmethod
    def Create(what=None, *_):
        return GraphicsContext(what if hasattr(what, "_canvas") else DC(what))

    CreateMeasuringContext = CreateFromUnknownDC = Create

    def _none(self, *_, **__):
        return True

    SetAntialiasMode = SetInterpolationQuality = SetCompositionMode = Clip = ResetClip = Flush = BeginLayer = EndLayer = EnableOffset = DisableOffset = Destroy = StartDoc = EndDoc = _none

    def DrawBitmap(self, bitmap, x, y, w, h):
        a, b, c, d, X, Y = self._m.m
        self._canvas.picture(bitmap, a * x + c * y + X, b * x + d * y + Y, w * a, h * d)

    DrawIcon = DrawBitmap

    def CreateBitmap(self, bitmap):
        return bitmap

    def GetSize(self):
        return tuple(float(x) for x in self._canvas.size)

    def SetPen(self, p):
        self._pen = p if isinstance(p, Pen) or p is None else Pen(p)

    def SetBrush(self, b):
        self._brush = b if isinstance(b, Brush) or b is None else Brush(b)

    def CreatePen(self, p):
        return Pen(p)

    def CreateBrush(self, b):
        return Brush(b)

    def CreateLinearGradientBrush(self, x1, y1, x2, y2, *a):
        return Brush(a[0] if isinstance(a[0], (Colour, str, tuple)) else a[0].start)

    def CreateRadialGradientBrush(self, *a):
        return Brush(next(x for x in a if isinstance(x, (Colour, str, tuple))))

    def SetFont(self, f, colour=None):
        self._font = f if isinstance(f, Font) else Font(f)
        self._fg = Colour(colour) if colour is not None else getattr(f, "_ink", self._fg)

    def CreateFont(self, f, colour=v.BLACK, *_):
        f = Font(f) if isinstance(f, Font) else Font(f * 0.75)
        f._ink = Colour(colour)
        return f

    def GetTextExtent(self, s):
        return float(self._font.width(s)), float(self._font.height())

    def GetFullTextExtent(self, s):
        return (*self.GetTextExtent(s), 3.0, 0.0)

    def GetPartialTextExtents(self, s):
        return [self._font.width(s[: i + 1]) for i in range(len(s))]

    # Where

    def PushState(self):
        self._kept.append((self._pen, self._brush, self._font, self._fg, self._m.m))

    def PopState(self):
        self._pen, self._brush, self._font, self._fg, self._m.m = self._kept.pop()

    def Translate(self, x, y):
        self._m.Translate(x, y)

    def Scale(self, x, y):
        self._m.Scale(x, y)

    def Rotate(self, r):
        self._m.Rotate(r)

    def GetTransform(self):
        return GraphicsMatrix(*self._m.m)

    def SetTransform(self, m):
        self._m.m = m.m

    def ConcatTransform(self, m):
        self._m.Concat(m)

    def CreateMatrix(self, *a):
        return GraphicsMatrix(*(a[0].m if a and isinstance(a[0], GraphicsMatrix) else a))

    # What

    def CreatePath(self):
        return GraphicsPath()

    def _draw(self, path, pen, brush):
        for points, closed in path.parts:
            at = [self._m.TransformPoint(*p) for p in points]
            self._canvas.path(at, pen, brush, closed, self._m.scale())

    def DrawPath(self, path, _=1):
        self._draw(path, self._pen, self._brush)

    def FillPath(self, path, _=1):
        self._draw(path, None, self._brush)

    def StrokePath(self, path):
        self._draw(path, self._pen, None)

    def StrokeLine(self, x1, y1, x2, y2):
        self.StrokeLines([(x1, y1), (x2, y2)])

    def StrokeLines(self, points):
        p = GraphicsPath()
        p.parts.append([[tuple(q) for q in points], False])
        self.StrokePath(p)

    def StrokeLineSegments(self, begins, ends):
        for a, b in zip(begins, ends):
            self.StrokeLines([a, b])

    def DrawLines(self, points, _=1):
        p = GraphicsPath()
        p.parts.append([[tuple(q) for q in points], False])
        self.DrawPath(p)

    def _shape(name):
        def draw(self, *a):
            p = GraphicsPath()
            getattr(p, name)(*a)
            self.DrawPath(p)

        return draw

    DrawRectangle, DrawRoundedRectangle, DrawEllipse = _shape("AddRectangle"), _shape("AddRoundedRectangle"), _shape("AddEllipse")

    def ClearRectangle(self, *a):
        p = GraphicsPath()
        p.AddRectangle(*a)
        self._draw(p, None, Brush(Colour(*self._canvas.on)))

    def DrawText(self, text, x, y, *_):
        x, y = self._m.TransformPoint(x, y)
        self._canvas.text(str(text), x, y, self._font, self._fg, self._m.scale())

    DrawRotatedText = DrawText

    @staticmethod
    def GetRenderer_():
        return GraphicsRenderer()

    GetRenderer = GetRenderer_


class GraphicsRenderer(Object):
    @staticmethod
    def GetDefaultRenderer():
        return GraphicsRenderer()

    GetDirect2DRenderer = GetCairoRenderer = GetGDIPlusRenderer = GetDefaultRenderer

    def CreateContext(self, what):
        return GraphicsContext.Create(what)

    CreateMeasuringContext = CreateContextFromUnknownDC = CreateContext

    def GetName(self):
        return "sharedcopper"


class GraphicsGradientStops:
    def __init__(self, start=v.BLACK, end=v.BLACK):
        self.start, self.end = start, end

    def Add(self, *_):
        pass
