# SPDX-License-Identifier: AGPL-3.0-or-later
#
# A plugin with windows, as those in KiCad's catalog are written with wxPython (app/test/plugin-python.mjs, Y11 to Y15).

import threading
import time

import wx
import wx.grid
from kipy import KiCad


class PreviewPanel(wx.Panel):
    def __init__(self, parent):
        super().__init__(parent, size=(200, 80))
        self.width, self.at = 0.25, 100
        self.badge = wx.Bitmap.FromRGBA(8, 8, 0, 160, 0, 255)
        self.Bind(wx.EVT_PAINT, self.on_paint)
        self.Bind(wx.EVT_LEFT_DOWN, self.on_mouse)
        self.Bind(wx.EVT_MOTION, self.on_mouse)
        self.Bind(wx.EVT_LEFT_DCLICK, self.on_twice)

    def on_mouse(self, event):
        if event.LeftIsDown():
            self.at = event.GetX()
            self.Refresh()

    def on_twice(self, _):
        self.at = 100
        self.Refresh()

    def on_paint(self, _):
        dc = wx.PaintDC(self)
        w, h = self.GetClientSize()
        dc.SetBackground(wx.Brush(wx.Colour(20, 30, 40)))
        dc.Clear()
        dc.SetPen(wx.Pen(wx.Colour(200, 52, 52), max(1, int(self.width * 20))))
        dc.DrawLine(10, h // 2, w - 10, h // 2)
        dc.SetBrush(wx.Brush("yellow"))
        dc.DrawCircle(self.at, h // 2, 12)
        dc.DrawText(f"{self.width:.2f} mm", 12, 4)
        dc.DrawText(f"at {self.at}", 12, 58)
        dc.DrawBitmap(self.badge, w - 12, 4)


class ToolDialog(wx.Dialog):
    def __init__(self, parent, tracks):
        super().__init__(parent, title="Track Tool", style=wx.DEFAULT_DIALOG_STYLE | wx.RESIZE_BORDER)
        self.tracks = tracks
        outer = wx.BoxSizer(wx.VERTICAL)

        box = wx.StaticBoxSizer(wx.VERTICAL, self, "Tracks")
        form = wx.FlexGridSizer(cols=2, vgap=6, hgap=10)
        self.width = wx.TextCtrl(self, value="0.25")
        self.count = wx.SpinCtrl(self, min=1, max=20, initial=3)
        self.layer = wx.Choice(self, choices=["F.Cu", "In1.Cu", "In2.Cu", "In3.Cu", "In4.Cu", "B.Cu"])
        self.layer.SetSelection(0)
        self.name = wx.TextCtrl(self, value="")
        self.name.SetHint("Any net")
        for label, field in [("Width (mm):", self.width), ("Copies:", self.count), ("Layer:", self.layer), ("Net:", self.name)]:
            form.Add(wx.StaticText(self, label=label), 0, wx.ALIGN_CENTER_VERTICAL)
            form.Add(field, 1, wx.EXPAND)
        box.Add(form, 0, wx.ALL | wx.EXPAND, 5)
        outer.Add(box, 0, wx.ALL | wx.EXPAND, 10)

        self.lock = wx.CheckBox(self, label="Lock the new tracks")
        self.lock.SetToolTip("Locked tracks can't be moved by accident")
        outer.Add(self.lock, 0, wx.LEFT, 10)
        self.side = wx.RadioBox(self, label="Side", choices=["Left", "Right"])
        outer.Add(self.side, 0, wx.ALL, 10)
        self.preview = PreviewPanel(self)
        outer.Add(self.preview, 0, wx.EXPAND | wx.ALL, 10)
        self.status = wx.StaticText(self, label=f"{tracks} tracks on the board")
        outer.Add(self.status, 0, wx.LEFT, 10)

        row = wx.BoxSizer(wx.HORIZONTAL)
        for label, does in [("Net Classes…", self.on_classes), ("Slow Work", self.on_work), ("Save Report…", self.on_save), ("Fail", self.on_fail)]:
            b = wx.Button(self, label=label)
            b.Bind(wx.EVT_BUTTON, does)
            row.Add(b, 0, wx.RIGHT, 5)
        # (A picture and nothing else: two red pixels and two green ones)
        turn = wx.BitmapButton(self, bitmap=wx.Bitmap.FromBuffer(2, 2, bytes([255, 0, 0] * 2 + [0, 160, 0] * 2)))
        turn.SetToolTip("Turn")
        turn.Bind(wx.EVT_BUTTON, lambda _: self.status.SetLabel("Turned"))
        row.Add(turn, 0, wx.RIGHT, 5)
        row.AddStretchSpacer()
        self.ok = wx.Button(self, wx.ID_OK, "Apply")
        self.ok.SetDefault()
        row.Add(self.ok)
        row.Add(wx.Button(self, wx.ID_CANCEL))
        outer.Add(row, 0, wx.ALL | wx.EXPAND, 10)
        self.SetSizerAndFit(outer)

        self.width.Bind(wx.EVT_TEXT, self.on_width)
        self.lock.Bind(wx.EVT_CHECKBOX, self.on_lock)
        self.Bind(wx.EVT_BUTTON, self.on_ok, self.ok)

    def on_width(self, _):
        try:
            self.preview.width = float(self.width.GetValue())
        except ValueError:
            self.ok.Enable(False)
            self.status.SetLabel("The width isn't a number")
            self.status.SetForegroundColour(wx.RED)
            return
        self.ok.Enable(True)
        self.status.SetForegroundColour(wx.NullColour)
        self.status.SetLabel(f"{self.tracks} tracks on the board")
        self.preview.Refresh()

    def on_lock(self, e):
        self.name.Enable(not e.IsChecked())

    def on_classes(self, _):
        with ClassesDialog(self) as d:
            if d.ShowModal() == wx.ID_OK:
                self.status.SetLabel("; ".join(d.rows()))

    def on_work(self, _):
        self.gauge = wx.ProgressDialog("Working", "Starting", maximum=5, parent=self, style=wx.PD_APP_MODAL | wx.PD_CAN_ABORT)

        def work():
            for i in range(1, 6):
                time.sleep(0.15)
                wx.CallAfter(self.gauge.Update, i, f"Step {i} of 5")
            wx.CallAfter(self.done, threading.current_thread() is threading.main_thread())

        threading.Thread(target=work, daemon=True).start()

    def done(self, same):
        self.gauge.Destroy()
        self.status.SetLabel(f"Done in {'the same' if same else 'another'} thread")

    def on_save(self, _):
        with wx.FileDialog(self, "Save the report", defaultFile="tracks.csv", wildcard="CSV files (*.csv)|*.csv", style=wx.FD_SAVE | wx.FD_OVERWRITE_PROMPT) as d:
            if d.ShowModal() != wx.ID_OK:
                return
            with open(d.GetPath(), "w") as f:
                f.write(f"tracks\n{self.tracks}\n")
        self.status.SetLabel("Saved")

    def on_fail(self, _):
        raise ValueError("this button is broken")

    def on_ok(self, e):
        if wx.MessageBox(f"Change {self.count.GetValue()} tracks to {self.width.GetValue()} mm on {self.layer.GetStringSelection()}?", "Track Tool", wx.YES_NO | wx.ICON_QUESTION, self) == wx.YES:
            e.Skip()


class ClassesDialog(wx.Dialog):
    def __init__(self, parent):
        super().__init__(parent, title="Net Classes")
        s = wx.BoxSizer(wx.VERTICAL)
        self.grid = wx.grid.Grid(self)
        self.grid.CreateGrid(2, 3)
        for c, name in enumerate(["Class", "Width", "Use"]):
            self.grid.SetColLabelValue(c, name)
        self.grid.SetColFormatBool(2)
        for r, row in enumerate([("Default", "0.2", "1"), ("Power", "0.5", "")]):
            for c, x in enumerate(row):
                self.grid.SetCellValue(r, c, x)
            self.grid.SetReadOnly(r, 0)
        s.Add(self.grid, 1, wx.EXPAND)
        add = wx.Button(self, label="Add Row")
        add.Bind(wx.EVT_BUTTON, lambda _: self.grid.AppendRows(1))
        s.Add(add)
        s.Add(self.CreateButtonSizer(wx.OK | wx.CANCEL), 0, wx.EXPAND)
        self.SetSizer(s)

    def rows(self):
        return [" ".join(self.grid.GetCellValue(r, c) for c in range(3)).strip() for r in range(self.grid.GetNumberRows())]


if __name__ == "__main__":
    app = wx.App()
    dialog = ToolDialog(None, len(KiCad().get_board().get_tracks()))
    result = dialog.ShowModal()
    print("result", "OK" if result == wx.ID_OK else "Cancel", dialog.width.GetValue(), dialog.count.GetValue(), dialog.side.GetStringSelection())
    dialog.Destroy()
