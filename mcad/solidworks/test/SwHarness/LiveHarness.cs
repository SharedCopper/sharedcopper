using System;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows.Forms;
using SharedCopper.SolidWorks.Idx;
using SharedCopper.SolidWorks.Ecad;
using SharedCopper.SolidWorks.Sync;

namespace SharedCopper.SolidWorks.Harness
{
    /// <summary>
    /// SwHarness live &lt;assembly&gt;: the task pane's live sync (LiveSync) on a linked board in a hidden SolidWorks, on
    /// an STA thread with a WinForms message loop, as in SolidWorks. live-test.ts drives it through stdin, one command
    /// a line, and reads its stdout, each line stamped "[t ms]":
    ///   busy on|off         whether SolidWorks counts as busy (a command, a sketch, a drag)
    ///   apply               the pane's Apply (the board's changes held while busy)
    ///   move &lt;ref&gt; x y deg  a person moves a component, then rebuilds (y as on the board: SolidWorks' is -y)
    ///   nudge &lt;ref&gt; dx dy   a person moves a component by (dx, dy) (board coordinates, y down), then rebuilds
    ///   copper x0 y0 x1 y1 [net]  a person draws a new F.Cu copper area (a rectangle, net GND; "-": none), then rebuilds;
    ///                       prints "feature &lt;name&gt;"
    ///   drag &lt;feature&gt; x0 y0 x1 y1  moves a corner of that copper area, then rebuilds
    ///   delete &lt;feature&gt;    deletes that copper area, then rebuilds
    ///   mates &lt;snapshot&gt;    compares the assembly's mates with a mates-build snapshot ("mates ok")
    ///   send-whole          sends SolidWorks' changes as one proposal, unsplit (the server's mixed case)
    ///   save                a person saves the assembly
    ///   status              prints the live state ("state ...", "held ...", "note ...")
    ///   quit
    /// It prints LiveSync's trace ("live: ..."), "changed" on each update the pane would show, and "idle check: ..."
    /// once at start (what LiveSync.BusyReason says of a SolidWorks doing nothing).
    /// </summary>
    internal static class LiveHarness
    {
        public static int Run(string asm)
        {
            var code = 0;
            var t = new Thread(() => code = Live(Path.GetFullPath(asm)));
            t.SetApartmentState(ApartmentState.STA);
            t.Start();
            t.Join();
            return code;
        }

        static readonly DateTime T0 = DateTime.Now;
        static readonly object Out = new object();

        static void Say(string line)
        {
            lock (Out) Console.WriteLine($"[{(DateTime.Now - T0).TotalMilliseconds:0} ms] {line}");
        }

        static int Live(string asm)
        {
            using (var sw = new HiddenSolidWorks())
            {
                var ui = new WindowsFormsSynchronizationContext();
                SynchronizationContext.SetSynchronizationContext(ui);
                // Each command opens the board afresh, as the pane does: live sync changes its state file meanwhile
                SwBoard.Open(sw.Sw, asm);
                Say("idle check: " + (LiveSync.BusyReason(sw.Sw) ?? "idle"));
                var busy = false;
                var live = new LiveSync(sw.Sw, asm, "SwHarness", ui)
                {
                    Busy = () => busy ? "busy (test)" : null,
                    Trace = m => Say("live: " + m),
                };
                live.Changed = () => Say("changed");
                live.Start();

                var input = new Thread(() =>
                {
                    string line;
                    while ((line = Console.ReadLine()) != null)
                    {
                        var l = line.Trim();
                        if (l.Length == 0) continue;
                        ui.Post(__ =>
                        {
                            try { Command(SwBoard.Open(sw.Sw, asm), live, l, b => busy = b); }
                            catch (Exception ex) { Say($"FAIL {l}: {ex}"); }
                        }, null);
                        if (l == "quit") break;
                    }
                }) { IsBackground = true };
                input.Start();
                Application.Run();
                live.Dispose();
                Say($"stopped; link code {(EcadLinks.TryOpen(live.Address) == null ? "forgotten" : "kept")}");
                SwBoard.Open(sw.Sw, asm).Close();
            }
            return 0;
        }

        static void Command(SwBoard b, LiveSync live, string line, Action<bool> setBusy)
        {
            var a = line.Split(' ');
            double D(int i) => double.Parse(a[i], System.Globalization.CultureInfo.InvariantCulture);
            switch (a[0])
            {
                case "busy":
                    setBusy(a[1] == "on");
                    break;
                case "apply":
                    live.ApplyNow();
                    break;
                case "move":
                {
                    var e = b.EntryOf(a[1]);
                    var c = (ComponentObj)(e.Current ?? e.Agreed);
                    b.SetPlacement(e, Affine.Placement(D(4), c.Bottom, D(2), -D(3)));
                    b.AssemblyDoc.ForceRebuild3(false);
                    break;
                }
                case "nudge":
                {
                    var e = b.EntryOf(a[1]);
                    var p = ((ComponentObj)(e.Current ?? e.Agreed)).Placement;
                    var c = (ComponentObj)(e.Current ?? e.Agreed);
                    b.SetPlacement(e, Affine.Placement(p.AngleDeg, c.Bottom, p.Tx + D(2), p.Ty - D(3)));
                    b.AssemblyDoc.ForceRebuild3(false);
                    break;
                }
                case "copper":
                {
                    var (x0, y0, x1, y1) = (D(1), -D(2), D(3), -D(4));
                    var square = Idx.Loop.Of(new[]
                    {
                        new Seg(new Pt(x0, y0), new Pt(x1, y0)), new Seg(new Pt(x1, y0), new Pt(x1, y1)),
                        new Seg(new Pt(x1, y1), new Pt(x0, y1)), new Seg(new Pt(x0, y1), new Pt(x0, y0)),
                    });
                    var made = b.AddCopperArea("F.Cu", a.Length > 5 ? (a[5] == "-" ? "" : a[5]) : "GND", new Region { Outer = square });
                    b.Save();
                    // Its feature id: the commands below take it (a name has spaces)
                    Say($"feature {made.FeatureId} {made.FeatureName}");
                    b.AssemblyDoc.ForceRebuild3(false);
                    break;
                }
                case "drag":
                {
                    // drag <feature id> x0 y0 x1 y1: a corner of a copper area or keepout (board coordinates, y down)
                    var e = b.State.Entries.First(x => x.FeatureId == int.Parse(a[1]));
                    Say($"dragged {b.DragCorner(e, new Pt(D(2), -D(3)), new Pt(D(4), -D(5)))} point(s)");
                    b.Save();
                    b.AssemblyDoc.ForceRebuild3(false);
                    break;
                }
                case "delete":
                {
                    b.Delete(b.State.Entries.First(x => x.FeatureId == int.Parse(a[1])));
                    b.Save();
                    b.AssemblyDoc.ForceRebuild3(false);
                    break;
                }
                case "mates":
                {
                    var bad = MateFixture.Compare(b, MateFixture.Read(a[1]), MateFixture.Snapshot(b));
                    Say(bad.Count == 0 ? "mates ok" : "mates FAIL " + string.Join("; ", bad));
                    break;
                }
                case "send-whole":
                {
                    // Everything SolidWorks changed as one proposal, as the add-in never sends it (the split's other side)
                    var text = b.Propose("SwHarness", null, out var id);
                    if (text == null) { Say("send-whole: nothing"); break; }
                    using (var s = Session.LinkOf(b))
                        Say("send-whole: " + Session.Sent(b, id, s.Propose(text).GetAwaiter().GetResult()));
                    break;
                }
                case "save":
                {
                    int err = 0, warn = 0;
                    b.AssemblyDoc.Save3(1 /* silent */, ref err, ref warn);
                    break;
                }
                case "status":
                    Say($"state {live.Connection}{(live.ConnectionNote != null ? ": " + live.ConnectionNote : "")}");
                    Say($"held {live.BoardChanged}");
                    Say($"note {live.Note}");
                    break;
                case "quit":
                    Application.ExitThread();
                    return;
                default:
                    Say("FAIL unknown command " + line);
                    return;
            }
            Say("done " + line);
        }
    }
}
