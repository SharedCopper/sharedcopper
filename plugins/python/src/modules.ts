// SPDX-License-Identifier: AGPL-3.0-or-later
//
// This folder's own Python modules, where a program finds them: how it waits and has threads (_box.py), its settings
// (_kept.py), other programs (_processes.py) and kicad-cli (_kicad_cli.py), the project's files (_project.py), and what
// stands in for wxPython (wx).

import box from "./_box.py";
import kept from "./_kept.py";
import kicadCli from "./_kicad_cli.py";
import processes from "./_processes.py";
import project from "./_project.py";
import wx from "./wx/__init__.py";
import controls from "./wx/_controls.py";
import dialogs from "./wx/_dialogs.py";
import events from "./wx/_events.py";
import paint from "./wx/_paint.py";
import values from "./wx/_values.py";
import view from "./wx/_view.py";
import windows from "./wx/_windows.py";
import adv from "./wx/adv.py";
import grid from "./wx/grid.py";
import lib from "./wx/lib/__init__.py";
import buttons from "./wx/lib/buttons.py";
import embeddedimage from "./wx/lib/embeddedimage.py";
import newevent from "./wx/lib/newevent.py";
import scrolledpanel from "./wx/lib/scrolledpanel.py";
import wordwrap from "./wx/lib/wordwrap.py";
import stc from "./wx/stc.py";
import xrc from "./wx/xrc.py";

export const MODULES: Record<string, string> = {
  "_box.py": box,
  "_kept.py": kept,
  "_kicad_cli.py": kicadCli,
  "_processes.py": processes,
  "_project.py": project,
  "wx/__init__.py": wx,
  "wx/_controls.py": controls,
  "wx/_dialogs.py": dialogs,
  "wx/_events.py": events,
  "wx/_paint.py": paint,
  "wx/_values.py": values,
  "wx/_view.py": view,
  "wx/_windows.py": windows,
  "wx/adv.py": adv,
  "wx/grid.py": grid,
  "wx/lib/__init__.py": lib,
  "wx/lib/buttons.py": buttons,
  "wx/lib/embeddedimage.py": embeddedimage,
  "wx/lib/newevent.py": newevent,
  "wx/lib/scrolledpanel.py": scrolledpanel,
  "wx/lib/wordwrap.py": wordwrap,
  "wx/stc.py": stc,
  "wx/xrc.py": xrc,
};
