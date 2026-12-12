// SPDX-License-Identifier: AGPL-3.0-or-later
//
// The SOLIDWORKS backend against a real SOLIDWORKS (plans/mcad-sync.md, steps 4c and 4g):
//   dotnet run --project tests/SharedCopper.SolidWorks.Check -- --version 2026 [--hidden] [--if-idle 5] [--out <dir>] [--keep]
// Starts SOLIDWORKS hidden, builds the server's baseline (tests/fixtures/server) into a new assembly, and checks:
// it reads back unchanged; component moves read back as placements (top and bottom, 0/90/30 degrees), and the
// placed bodies sit where IDX puts them (an asymmetric package catches a mirror); a rejected move reverts; an
// outline edited in SOLIDWORKS reads back; the server's proposal shows in place and reads back as agreed.
// --hidden: run on a hidden desktop (HiddenDesktop.cs), so nothing reaches the screen. --if-idle N: exit 75 without
// starting SOLIDWORKS unless this session has seen no input for N minutes. --keep: keep the documents.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using SharedCopper.Mcad;
using SharedCopper.Mcad.Idx;
using SharedCopper.Mcad.Sync;
using SolidWorks.Interop.sldworks;
using Xarial.XCad.Enums;
using Xarial.XCad.SolidWorks;
using Xarial.XCad.SolidWorks.Enums;
using Loop = SharedCopper.Mcad.Loop;

namespace SharedCopper.SolidWorks.Check;

internal static class Program
{
    private static int passed, failed;

    private static void Check(bool ok, string what)
    {
        if (ok) passed++;
        else failed++;
        Console.WriteLine($"{(ok ? "ok  " : "FAIL")} {what}");
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct LastInput
    {
        public uint Size;
        public uint Time;
    }

    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LastInput li);

    private static double IdleMinutes()
    {
        var li = new LastInput { Size = (uint)Marshal.SizeOf<LastInput>() };
        if (!GetLastInputInfo(ref li)) throw new InvalidOperationException("GetLastInputInfo failed");
        return unchecked((uint)System.Environment.TickCount - li.Time) / 60000.0;
    }

    private static string FixtureDir()
    {
        for (var d = new DirectoryInfo(AppContext.BaseDirectory); d != null; d = d.Parent)
        {
            var f = Path.Combine(d.FullName, "tests", "fixtures", "server");
            if (Directory.Exists(f)) return f;
        }
        throw new DirectoryNotFoundException("tests/fixtures/server not found above " + AppContext.BaseDirectory);
    }

    private static int Main(string[] args)
    {
        string? version = null, outDir = null, log = null;
        double ifIdle = 0;
        bool keep = false, hidden = false;
        for (int i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--version": version = args[++i]; break;
                case "--out": outDir = args[++i]; break;
                case "--if-idle": ifIdle = double.Parse(args[++i], System.Globalization.CultureInfo.InvariantCulture); break;
                case "--keep": keep = true; break;
                case "--hidden": hidden = true; break;
                case "--log": log = args[++i]; break;
                default: Console.Error.WriteLine($"unknown argument {args[i]}"); return 2;
            }
        }
        var sv = version switch
        {
            "2025" => SwVersion_e.Sw2025,
            "2026" => SwVersion_e.Sw2026,
            _ => throw new ArgumentException("--version 2025|2026"),
        };
        if (hidden) return HiddenDesktop.Rerun(args.Where(a => a != "--hidden").ToArray(), Path.Combine(Path.GetTempPath(), $"sharedcopper-swcheck-{version}-{DateTime.Now:yyyyMMdd-HHmmss}.log"));
        if (log != null) Console.SetOut(new StreamWriter(log, false, new System.Text.UTF8Encoding(false)) { AutoFlush = true });
        if (ifIdle > 0 && IdleMinutes() < ifIdle)
        {
            Console.WriteLine($"idle {IdleMinutes():F1} min < {ifIdle} min: not starting SOLIDWORKS");
            return 75;
        }
        outDir ??= Path.Combine(Path.GetTempPath(), "sharedcopper-swcheck", $"{version}-{DateTime.Now:yyyyMMdd-HHmmss}");
        Directory.CreateDirectory(outDir);
        Console.WriteLine($"SOLIDWORKS {version}; documents in {outDir}");

        ISwApplication app;
        using (var startDeadline = new CancellationTokenSource(TimeSpan.FromMinutes(5)))
        {
            try
            {
                app = SwApplicationFactory.Create(sv, ApplicationState_e.Hidden | ApplicationState_e.Silent, startDeadline.Token);
            }
            catch (Exception e)
            {
                Console.WriteLine($"FAIL SOLIDWORKS {version} didn't start: {e.GetType().Name}: {e.Message}");
                foreach (var w in HiddenDesktop.VisibleWindows()) Console.WriteLine($"     window {w}");
                // Every window on a hidden desktop is this check's (SOLIDWORKS, its activation wizard): stop their
                // processes, or they outlive the desktop. Only with --hidden: on the user's desktop they may be the user's.
                if (log != null)
                    foreach (int owner in HiddenDesktop.DesktopProcesses().Where(x => x != Process.GetCurrentProcess().Id))
                    {
                        using var p = Process.GetProcessById(owner);
                        Console.WriteLine($"     stopping {p.ProcessName} (pid {owner}), which this check started");
                        p.Kill();
                    }
                return 1;
            }
        }
        int pid = app.Process.Id;
        try
        {
            var sw = app.Sw;
            sw.Visible = false;
            Console.WriteLine($"started SOLIDWORKS {sw.RevisionNumber()} (pid {pid})");
            Run(sw, outDir);
        }
        catch (Exception e)
        {
            failed++;
            Console.WriteLine($"FAIL {e.GetType().Name}: {e.Message}\n{e.StackTrace}");
        }
        finally
        {
            try
            {
                app.Sw.CloseAllDocuments(true);
                app.Sw.ExitApp();
            }
            catch (COMException)
            {
            }
            var p = Process.GetProcesses().FirstOrDefault(x => x.Id == pid);
            if (p != null && !p.WaitForExit(30000)) p.Kill();
            if (!keep && failed == 0) Directory.Delete(outDir, true);
        }
        Console.WriteLine($"{passed} passed, {failed} failed");
        return failed == 0 ? 0 : 1;
    }

    private static void Run(ISldWorks sw, string dir)
    {
        string fixtures = FixtureDir();
        var baseline = IdxReader.ReadBaseline(File.ReadAllText(Path.Combine(fixtures, "sharedcopper-idx-4.5_baseline_00.idx")));
        var bindings = new Dictionary<string, string>();
        var cad = new SwBoard(sw, Path.Combine(dir, "Test board.SLDASM"));
        cad.Build(baseline.Clone(), bindings);
        Check(File.Exists(cad.AssemblyPath) && File.Exists(Path.Combine(dir, SwBoard.BoardPart)), "the baseline builds an assembly and a board part");
        var comps = baseline.All<ComponentObject>().ToList();
        Check(comps.All(c => bindings.ContainsKey(c.External)) && bindings.ContainsKey(baseline.Board!.External), "every component and the board are bound");

        Expect(cad, baseline, bindings, "the built assembly reads back unchanged");
        CheckBodies(sw, cad, baseline, bindings);

        // Moves made in SOLIDWORKS: each component to new places, top and bottom
        foreach (var (rot, side) in new[] { (0.0, Side.Top), (90.0, Side.Top), (30.0, Side.Bottom), (0.0, Side.Bottom), (90.0, Side.Bottom), (30.0, Side.Top) })
        {
            var moved = baseline.Clone();
            foreach (var c in comps)
            {
                var at = c.Placement.Apply(default);
                moved.Put(c with { Placement = Affine.Placement(rot, side, at.X + 1.25, at.Y - 2.5) });
            }
            MoveInSolidWorks(sw, cad, moved, bindings);
            var reading = cad.Read(baseline, bindings);
            Check(reading.Problems.Count == 0 && reading.Missing.Count == 0, $"moves to {rot}° {side} read without problems: {string.Join("; ", reading.Problems)}");
            Check(comps.All(c => reading.Objects[c.External].SameAs(moved.Objects[c.External])), $"moves to {rot}° {side} read back as placements");
            CheckBodies(sw, cad, moved, bindings, $" at {rot}° {side}");
        }

        // SharedCopper rejected the moves: the agreed placements come back
        cad.Revert(baseline, comps.Select(c => c.External).ToList(), bindings);
        Expect(cad, baseline, bindings, "rejected moves revert");

        // An outline edited in SOLIDWORKS: the right edge moved out 5 mm
        var board = baseline.Board!;
        var wider = board with { Outline = board.Outline.Select(r => r with { Outer = Shift(r.Outer, 5) }).ToList() };
        var edited = baseline.Clone();
        edited.Put(wider);
        cad.Revert(edited, new[] { board.External }, bindings);
        var r2 = cad.Read(baseline, bindings);
        var b2 = r2.Objects[board.External] as BoardObject;
        Check(b2 != null && b2.SameAs(wider) && !b2.SameAs(board), $"an outline edited in SOLIDWORKS reads back{(b2 == null ? "" : ": " + Describe(b2.Outline))}");
        cad.Revert(baseline, new[] { board.External }, bindings);
        Expect(cad, baseline, bindings, "the outline reverts");

        // SharedCopper's proposal, shown in place
        var proposal = IdxReader.ReadProposal(File.ReadAllText(Path.Combine(fixtures, "sharedcopper-idx-4.5_change_01.idx")), baseline);
        var changes = proposal.Transactions.SelectMany(t => t.Changes).ToList();
        var after = baseline.Clone();
        SyncState.Apply(after, changes);
        var refsBefore = bindings.Where(kv => kv.Key.Contains("component:c1")).Select(kv => kv.Value).ToList();
        cad.Update(after, changes, bindings);
        Expect(cad, after, bindings, "SharedCopper's proposal shows and reads back as agreed");
        Check(bindings.Where(kv => kv.Key.Contains("component:c1")).Select(kv => kv.Value).SequenceEqual(refsBefore), "a moved component stays the same component (its mates would stay)");
        Check(after.All<ComponentObject>().All(c => bindings.ContainsKey(c.External)), "a component SharedCopper added is bound");
        CheckBodies(sw, cad, after, bindings, " after the proposal");
    }

    private static string Describe(IReadOnlyList<Region> rs) =>
        string.Join(" | ", rs.Select(r => $"outer {r.Outer} holes [{string.Join("; ", r.Holes)}]"));

    private static Loop Shift(Loop l, double dx)
    {
        double maxX = l.Flatten().Max(p => p.X);
        Pt S(Pt p) => Math.Abs(p.X - maxX) < 1e-6 ? new Pt(p.X + dx, p.Y) : p;
        return Loop.Of(l.Segs.Select(s => new Seg(S(s.A), S(s.B), s.Sweep)));
    }

    /// <summary>The CAD reads back as @p design: nothing missing, no problems, every object the same.</summary>
    private static void Expect(SwBoard cad, Design design, Dictionary<string, string> bindings, string what)
    {
        var r = cad.Read(design, bindings);
        var differ = r.Objects.Where(kv => !design.Objects.TryGetValue(kv.Key, out var o) || !o.SameAs(kv.Value)).Select(kv => kv.Value.Name).ToList();
        foreach (var kv in r.Objects)
            if (kv.Value is BoardObject got && design.Objects.TryGetValue(kv.Key, out var o) && o is BoardObject want && !want.SameAs(got))
                Console.WriteLine($"     board: thickness {Geo.Fmt(got.Thickness)} want {Geo.Fmt(want.Thickness)}\n     got  {Describe(got.Outline)}\n     want {Describe(want.Outline)}");
        Check(r.Missing.Count == 0 && r.Problems.Count == 0 && differ.Count == 0,
            $"{what}{(differ.Count > 0 ? ": differ " + string.Join(", ", differ) : "")}{(r.Problems.Count > 0 ? ": " + string.Join("; ", r.Problems) : "")}{(r.Missing.Count > 0 ? ": missing " + string.Join(", ", r.Missing) : "")}");
    }

    /// <summary>Move components the way a user would: set their transforms in the assembly (not through the backend).</summary>
    private static void MoveInSolidWorks(ISldWorks sw, SwBoard cad, Design moved, Dictionary<string, string> bindings)
    {
        var asm = SwModel.Open(sw, cad.AssemblyPath);
        var mu = (IMathUtility)sw.GetMathUtility();
        foreach (var c in moved.All<ComponentObject>())
        {
            if (!bindings.TryGetValue(c.External, out var b) || b == "none") continue;
            var comp = (IComponent2)asm.Extension.GetObjectByPersistReference3(Convert.FromBase64String(b.Substring("component:".Length)), out _);
            // A user's frame: the board's top face as SOLIDWORKS sees it, built here from first principles
            double t = c.Placement.PlacementOf().Rot * Math.PI / 180, cs = Math.Cos(t), sn = Math.Sin(t);
            var at = c.Placement.Apply(default);
            bool bottom = c.Side == Side.Bottom;
            // Local axes' images in SOLIDWORKS (X right, Y up out of the board, Z toward the viewer = IDX -y)
            double[] x = { cs, 0, -sn };
            double[] up = bottom ? new double[] { 0, -1, 0 } : new double[] { 0, 1, 0 };
            // Local IDX y's image: IDX (−sin, cos) on top, (sin, −cos) mirrored on the bottom; in SOLIDWORKS (x, 0, −y)
            double[] y = bottom ? new[] { sn, 0, cs } : new[] { -sn, 0, -cs };
            // local SOLIDWORKS axes: X = local x, Y = local z (up), Z = −local y
            double[] data =
            {
                x[0], x[1], x[2],
                up[0], up[1], up[2],
                -y[0], -y[1], -y[2],
                at.X * SwFrame.M, (bottom ? 0 : moved.Thickness) * SwFrame.M, -at.Y * SwFrame.M,
                1, 0, 0, 0,
            };
            comp.Transform2 = (MathTransform)mu.CreateTransform(data);
        }
        asm.EditRebuild3();
    }

    /// <summary>Each placed package body against where IDX puts its outline: every outline corner, mapped by IDX's
    /// placement, is a corner of the body as SOLIDWORKS places it (its own math, MathPoint × Transform2), on the
    /// face it should be on. A mirror or a wrong rotation moves the corners of an asymmetric package.</summary>
    private static void CheckBodies(ISldWorks sw, SwBoard cad, Design design, Dictionary<string, string> bindings, string when = "")
    {
        var asm = SwModel.Open(sw, cad.AssemblyPath);
        var mu = (IMathUtility)sw.GetMathUtility();
        var bad = new List<string>();
        foreach (var c in design.All<ComponentObject>())
        {
            if (!bindings.TryGetValue(c.External, out var b) || b == "none") continue;
            var comp = (IComponent2)asm.Extension.GetObjectByPersistReference3(Convert.FromBase64String(b.Substring("component:".Length)), out _);
            var part = (IPartDoc)comp.GetModelDoc2();
            var xf = comp.Transform2;
            var placed = SwModel.Solids(part)
                .SelectMany(body => (body.GetVertices() as object[] ?? Array.Empty<object>()).Cast<IVertex>())
                .Select(v => (double[])((IMathPoint)((IMathPoint)mu.CreatePoint((double[])v.GetPoint())).MultiplyTransform(xf)).ArrayData)
                .Select(p => SwFrame.FromSw(p))
                .ToList();
            double h = Math.Max(c.Package.Height, SwBoard.MinHeight);
            double far = c.Side == Side.Top ? design.Thickness + h : -h;
            var corners = c.Package.Outline.SelectMany(r => r.Outer.Segs.Select(s => c.Placement.Apply(s.A))).ToList();
            var lost = corners.Where(q => !placed.Any(p => Math.Abs(p.X - q.X) < 1e-3 && Math.Abs(p.Y - q.Y) < 1e-3 && Math.Abs(p.Z - far) < 1e-3)).ToList();
            if (corners.Count == 0) bad.Add($"{c.Ref}: no corners to check");
            else if (lost.Count > 0) bad.Add($"{c.Ref}: no body corner at {string.Join(" ", lost.Take(3))} z {Geo.Fmt(far, 3)}");
        }
        Check(bad.Count == 0, $"package bodies sit where IDX puts them{when}{(bad.Count > 0 ? ": " + string.Join("; ", bad) : "")}");
    }
}
