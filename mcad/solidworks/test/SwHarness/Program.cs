using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using SharedCopper.SolidWorks.Ecad;
using SharedCopper.SolidWorks.Idx;
using SharedCopper.SolidWorks.Sync;

namespace SharedCopper.SolidWorks.Harness
{
    /// <summary>
    /// Drives the add-in's code in a hidden SolidWorks (no window, no focus; HiddenSolidWorks kills it if one shows).
    ///   SwHarness smoke &lt;add-in dll&gt;                load the add-in, ping it, unload (needs the HKLM entry, README)
    ///   SwHarness tryload &lt;dll&gt; &lt;{clsid}&gt;         load any add-in, report whether it appeared
    ///   SwHarness chiral &lt;out.step&gt; [out.SLDPRT]    the bottom-side check's L-shaped part
    ///   SwHarness dump &lt;file.idx&gt;                   what the add-in reads from an IDX file (no SolidWorks)
    ///   SwHarness import &lt;baseline.idx&gt; &lt;dir&gt; [name] [png]   a new board assembly from a baseline
    ///   SwHarness apply &lt;assembly&gt; &lt;file.idx&gt; [answer.idx]  a baseline, SharedCopper's proposal (writes our
    ///                                               answer) or SharedCopper's answer to ours
    ///   SwHarness edit &lt;assembly&gt; &lt;proposal.idx&gt;      the round-trip test's edits (mcad-idx-test's model A to
    ///                                               B), then the proposal of them
    ///   SwHarness propose &lt;assembly&gt; &lt;proposal.idx&gt;   the proposal of whatever changed
    ///   SwHarness render &lt;assembly&gt; &lt;png&gt; [view]    an off-screen picture (iso, top, bottom)
    ///   SwHarness step &lt;assembly&gt; &lt;out.step&gt;        the assembly as STEP
    ///   SwHarness mates-build &lt;assembly&gt; &lt;mates.txt&gt;   the keeping-mates fixture (MateFixture), and its mates
    ///   SwHarness mates-pull &lt;assembly&gt; &lt;mates.txt&gt;    pull the board's changes; the mates must be as they were
    ///   SwHarness components &lt;assembly&gt;             the board's components: ref, x, y (board coordinates, y down), side
    ///   SwHarness mates-check &lt;assembly&gt; &lt;mates.txt&gt;   the mates must be as they were then
    ///   SwHarness mates-build-any &lt;assembly&gt; &lt;mates.txt&gt; &lt;ref&gt;   the same kinds of mates on any board
    ///                                               (MateFixture.BuildAny), a lid on component &lt;ref&gt;
    ///   SwHarness report &lt;dir&gt; &lt;link&gt; &lt;code&gt; [baseline.idx]   problem reports (ReportHarness)
    ///   SwHarness live &lt;assembly&gt;                   live sync on a linked board, driven through stdin (LiveHarness)
    /// The add-in's code runs here, out of process: the same calls the task pane makes in SolidWorks.
    /// </summary>
    internal static class Program
    {
        private const string AddInId = "{E5585E12-E2B2-4AEB-9C42-34F49A88D881}";

        private static int Main(string[] args)
        {
            var t0 = DateTime.Now;
            SwBoard.Trace = m => Console.Error.WriteLine($"[{(DateTime.Now - t0).TotalSeconds,6:F1}s] {m}");
            try
            {
                switch (args.Length > 0 ? args[0] : "")
                {
                    case "smoke": return Smoke(args[1].StartsWith("{") ? args[1] : Path.GetFullPath(args[1]));
                    case "tryload": return TryLoad(args[1].StartsWith("{") ? args[1] : Path.GetFullPath(args[1]), args[2]);
                    case "chiral":
                        using (var sw = new HiddenSolidWorks()) Fixtures.ChiralPart(sw.Sw, args[1], args.Length > 2 ? args[2] : null);
                        Console.WriteLine("wrote " + args[1]);
                        return 0;
                    case "dump": return Dump(args[1]);
                    case "import": return Import(args[1], args[2], args.Length > 3 ? args[3] : null, args.Length > 4 ? args[4] : null);
                    case "apply": return ApplyFile(args[1], args[2], args.Length > 3 ? args[3] : null);
                    case "edit": return Edit(args[1], args.Length > 2 ? args[2] : null);
                    case "link-ping": return LinkPing(args[1], args[2]);
                    case "link-import": return LinkImport(args[1], args[2], args[3], args[4]);
                    case "link-pull": return Linked(args[1], b => Session.Pull(b, "SwHarness", args.Length > 2 && args[2] == "again"));
                    case "link-send": return Linked(args[1], b => Session.Send(b, "SwHarness", args.Length > 2 ? args[2] : null), null);
                    case "link-answers": return Linked(args[1], b => Session.TakeAnswers(b), "answers");
                    case "link-forget": EcadLinks.TryOpen(args[1])?.Forget(); return 0;
                    case "propose": return Propose(args[1], args[2]);
                    case "render": return Render(args[1], args[2], args.Length > 3 ? args[3] : "iso");
                    case "step": return Step(args[1], args[2]);
                    case "bottom": return BottomSide.Run(args.Skip(1).ToArray());
                    case "probe": return Probe.Run(args[1]);
                    case "mates-build": return MatesBuild(args[1], args[2]);
                    case "mates-pull": return MatesPull(args[1], args[2]);
                    case "mates-check": return MatesCheck(args[1], args[2]);
                    case "mates-build-any": return MatesBuild(args[1], args[2], args[3]);
                    case "components":
                    {
                        // Board coordinates, Y down (KiCad's): the outline's box, then each component
                        var objs = SyncState.Load(Path.GetFullPath(args[1])).Entries.Select(e => e.Current ?? e.Agreed).ToList();
                        foreach (var bo in objs.OfType<BoardObj>())
                        {
                            var pts = bo.Outline.Select(r => r.Outer).SelectMany(l => l.IsCircle
                                ? new[] { new Pt(l.Center.X - l.Radius, l.Center.Y - l.Radius), new Pt(l.Center.X + l.Radius, l.Center.Y + l.Radius) }
                                : l.Segs.Select(s => s.A)).ToList();
                            if (pts.Count > 0)
                                Console.WriteLine($"board {Geo.Fmt(pts.Min(p => p.X))} {Geo.Fmt(-pts.Max(p => p.Y))} {Geo.Fmt(pts.Max(p => p.X))} {Geo.Fmt(-pts.Min(p => p.Y))}");
                        }
                        foreach (var c in objs.OfType<ComponentObj>())
                            Console.WriteLine($"component {c.Ref} {Geo.Fmt(c.Placement.Tx)} {Geo.Fmt(-c.Placement.Ty)} {(c.Bottom ? "bottom" : "top")}");
                        return 0;
                    }
                    case "report": return ReportHarness.Run(Path.GetFullPath(args[1]), args[2], args[3], args.Length > 4 ? Path.GetFullPath(args[4]) : null);
                    case "live": return LiveHarness.Run(args[1]);
                    case "copper": return CopperHarness.Run(Path.GetFullPath(args[1]), Path.GetFullPath(args[2]));
                    case "bench": return Bench(args[1], args[2], args[3]);
                    case "bench-apply": return BenchApply(args[1], Path.GetFullPath(args[2]), Path.GetFullPath(args[3]));
                    default:
                        Console.Error.WriteLine("usage: see Program.cs");
                        return 2;
                }
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine(ex);
                return 1;
            }
        }

        static int Dump(string path)
        {
            var m = IdxReader.ReadFile(path);
            Console.WriteLine($"{m.Kind}: {m.Description} (IDX {m.IdxVersion}, created {m.Created}, modified {m.Modified})");
            foreach (var o in m.Objects)
            {
                var extra = o switch
                {
                    BoardObj b => $"{b.Outline.Count} region(s), {b.Outline.Sum(r => r.Holes.Count)} cutout(s), {Geo.Fmt(b.Thickness)} mm, layers {string.Join(" ", b.Layers.Select(l => $"{l.Name}[{Geo.Fmt(l.Lower)}..{Geo.Fmt(l.Upper)}]"))}",
                    ComponentObj c => $"{(c.Bottom ? "bottom" : "top")} {Geo.Fmt(c.Placement.AngleDeg)}° at ({Geo.Fmt(c.Placement.Tx)}, {Geo.Fmt(c.Placement.Ty)}), {c.PackageName}, h {Geo.Fmt(c.Height)}, model {c.Model?.Identifier}",
                    HoleObj h => $"{(h.Via ? "via" : h.Plated ? "PTH" : "NPTH")} {h.Padstack} at ({Geo.Fmt(h.Placement.Tx)}, {Geo.Fmt(h.Placement.Ty)})",
                    CopperObj c => $"{c.GeometryType} {c.Layer} net {c.Net} {(c.Editable ? "editable" : "read-only")} z {Geo.Fmt(c.Lower)}..{Geo.Fmt(c.Upper)}, {c.Regions.Count} region(s), {c.Strokes.Count} stroke(s)",
                    KeepoutObj k => $"{string.Join("+", k.Purposes)} layers {k.Layers} side {k.Side} z {k.Lower}..{k.Upper}",
                    _ => "",
                };
                Console.WriteLine($"  {o.Kind,-9} {o.Id} key {o.Key}: {extra}");
            }
            foreach (var t in m.Transactions)
                Console.WriteLine($"  transaction: {string.Join("; ", t.Changes.Select(c => $"{c.NewItem} <- {c.Predecessor?.ToString() ?? "new"}{(c.Deleted.Count > 0 ? " deletes " + string.Join(",", c.Deleted) : "")}{(m.Accepts.TryGetValue(IdxMessage.StateKey(c.NewItem), out var a) ? $" accept={a}" : "")}"))}");
            return 0;
        }

        /// <summary>No difference between SolidWorks and the agreed states: what was built reads back as what was sent.</summary>
        internal static bool CheckClean(SwBoard b, string when)
        {
            var warnings = new List<string>();
            var diffs = b.Changes(warnings);
            foreach (var w in warnings) Console.WriteLine("warning: " + w);
            Console.WriteLine(diffs.Count == 0 ? $"ok   {when}: SolidWorks reads back as the agreed state" : $"FAIL {when}: SolidWorks differs from the agreed state: {string.Join(", ", diffs.Select(d => (d.Now ?? d.Before).Label))}");
            return diffs.Count == 0;
        }

        static int Import(string idx, string dir, string name, string png)
        {
            var msg = IdxReader.ReadFile(idx);
            name = name ?? Path.GetFileNameWithoutExtension(idx);
            using (var sw = new HiddenSolidWorks())
            {
                var b = SwBoard.Create(sw.Sw, dir, name, msg, new[] { Path.GetDirectoryName(Path.GetFullPath(idx)) });
                b.Save();
                foreach (var l in b.Log) Console.WriteLine("log: " + l);
                Console.WriteLine(b.Summary());
                var ok = CheckClean(b, "import");
                if (png != null) Renderer.Png(sw.Sw, b.AssemblyDoc, png, "iso");
                b.Close();
                Console.WriteLine("wrote " + b.AssemblyPath);
                return ok ? 0 : 1;
            }
        }

        static int ApplyFile(string asm, string idx, string answerOut)
        {
            var msg = IdxReader.ReadFile(idx);
            using (var sw = new HiddenSolidWorks())
            {
                var b = SwBoard.Open(sw.Sw, asm);
                b.ModelFolders.Add(Path.GetDirectoryName(Path.GetFullPath(idx)));
                var ok = true;
                if (msg.Kind == "changes" && msg.Accepts.Count > 0 && msg.Accepts.Values.All(v => v.HasValue) && b.State.Pending.Count > 0)
                {
                    var (yes, no) = b.TakeAnswer(msg);
                    Console.WriteLine($"answer: {yes} accepted, {no} rejected");
                }
                else
                {
                    var answer = b.Apply(msg, "SwHarness");
                    if (answer != null)
                    {
                        var a = IdxReader.Read(answer);
                        Console.WriteLine($"applied SharedCopper's proposal: {a.Accepts.Values.Count(v => v == true)} item(s) accepted, {a.Accepts.Values.Count(v => v == false)} refused");
                        ok = a.Accepts.Values.All(v => v == true);
                        if (answerOut != null) File.WriteAllText(answerOut, answer);
                    }
                }
                foreach (var l in b.Log) Console.WriteLine("log: " + l);
                b.Save();
                ok &= CheckClean(b, "apply");
                Console.WriteLine(b.Summary());
                b.Close();
                return ok ? 0 : 1;
            }
        }

        static int Propose(string asm, string outPath)
        {
            using (var sw = new HiddenSolidWorks())
            {
                var b = SwBoard.Open(sw.Sw, asm);
                var text = b.Propose("SwHarness", null, out var id);
                if (text == null) Console.WriteLine("nothing changed");
                else { File.WriteAllText(outPath, text); Console.WriteLine($"proposal {id}: {outPath}"); }
                b.Save();
                b.Close();
                return 0;
            }
        }

        /// <summary>
        /// The MCAD side of the round trip: mcad-idx-test.ts's model A becomes its model B where MCAD may change it
        /// (KiCad frame there; IDX here is y negated): U1 to (32.5, 47.25) at 45°, U2 to (72, 55.5) at 120° on the
        /// bottom, the board's corner (100, 100) to (100, 98), the zone's corner (45, 95) to (48, 95), a new copper area
        /// on F.Cu (VCC) at (60..70, 70..80), and keepout k1 removed.
        /// </summary>
        static int Edit(string asm, string outPath)
        {
            using (var sw = new HiddenSolidWorks())
            {
                var b = SwBoard.Open(sw.Sw, asm);
                b.SetPlacement(b.EntryOf("U1"), Affine.Placement(45, false, 32.5, -47.25));
                b.SetPlacement(b.EntryOf("U2"), Affine.Placement(120, true, 72, -55.5));
                var n1 = b.DragCorner(b.EntryOf("board"), new Pt(100, -100), new Pt(100, -98));
                var n2 = b.DragCorner(b.EntryOf("copper:z1@F.Cu"), new Pt(45, -95), new Pt(48, -95));
                Console.WriteLine($"dragged corners: board {n1} point(s), zone {n2} point(s)");
                var square = Loop.Of(new[]
                {
                    new Seg(new Pt(60, -80), new Pt(70, -80)), new Seg(new Pt(70, -80), new Pt(70, -70)),
                    new Seg(new Pt(70, -70), new Pt(60, -70)), new Seg(new Pt(60, -70), new Pt(60, -80)),
                });
                b.AddCopperArea("F.Cu", "VCC", new Region { Outer = square });
                b.Delete(b.EntryOf("keepout:k1"));
                if (outPath != null)
                {
                    var text = b.Propose("SwHarness", "Moved U1 and U2 to clear the bosses", out var id);
                    File.WriteAllText(outPath, text);
                    Console.WriteLine($"proposal {id}: {outPath}");
                }
                foreach (var l in b.Log) Console.WriteLine("log: " + l);
                b.Save();
                b.Close();
                return 0;
            }
        }

        /// <summary>A call that needs the link code and no baseline (pull answers 409 without one): checks the code.</summary>
        static int LinkPing(string link, string code)
        {
            using (var server = EcadLinks.New(link, code))
            {
                try
                {
                    server.Pull("SwHarness").GetAwaiter().GetResult();
                    Console.WriteLine("link code accepted");
                    return 0;
                }
                catch (ServerError e) when (e.Status == 409)
                {
                    Console.WriteLine("link code accepted (" + e.Message + ")");
                    return 0;
                }
                catch (ServerError e)
                {
                    Console.WriteLine($"refused ({e.Status}): {e.Message}");
                    return 1;
                }
            }
        }

        static int LinkImport(string link, string code, string dir, string name)
        {
            using (var sw = new HiddenSolidWorks())
            {
                var b = Session.LinkAndImport(sw.Sw, EcadLinks.New(link, code), dir, name, "SwHarness");
                Console.WriteLine(b.Summary());
                var ok = CheckClean(b, "import");
                b.Close();
                return ok ? 0 : 1;
            }
        }

        static int Linked(string asm, Func<SwBoard, string> step, string what = "linked")
        {
            using (var sw = new HiddenSolidWorks())
            {
                var b = SwBoard.Open(sw.Sw, asm);
                Console.WriteLine(step(b));
                foreach (var l in b.Log) Console.WriteLine("log: " + l);
                // Until the board answers, what was sent differs from the agreed state: nothing to check then
                var ok = what == null || CheckClean(b, what);
                b.Close();
                return ok ? 0 : 1;
            }
        }

        static int MatesBuild(string asm, string snapshot, string lidOn = null)
        {
            using (var sw = new HiddenSolidWorks())
            {
                var b = SwBoard.Open(sw.Sw, asm);
                if (lidOn == null) MateFixture.Build(sw.Sw, b);
                else MateFixture.BuildAny(sw.Sw, b, lidOn);
                var mates = MateFixture.Snapshot(b);
                var bad = mates.Where(m => m.Error != 0 || m.Suppressed).ToList();
                foreach (var m in mates) Console.WriteLine("mate " + m);
                MateFixture.Write(snapshot, mates);
                b.Save();
                b.Close();
                Console.WriteLine(bad.Count == 0 ? $"ok   {mates.Count} mates, none in error" : $"FAIL mates in error: {string.Join(", ", bad)}");
                return bad.Count == 0 ? 0 : 1;
            }
        }

        static int MatesPull(string asm, string snapshot)
        {
            using (var sw = new HiddenSolidWorks())
            {
                var b = SwBoard.Open(sw.Sw, asm);
                Console.WriteLine(Session.Pull(b, "SwHarness"));
                foreach (var l in b.InPlace) Console.WriteLine("in place: " + l);
                foreach (var l in b.Log) Console.WriteLine("log: " + l);
                var ok = SameMates(b, snapshot) & CheckClean(b, "pull");
                b.Close();
                return ok ? 0 : 1;
            }
        }

        static int MatesCheck(string asm, string snapshot)
        {
            using (var sw = new HiddenSolidWorks())
            {
                var b = SwBoard.Open(sw.Sw, asm);
                var ok = SameMates(b, snapshot);
                b.Close();
                return ok ? 0 : 1;
            }
        }

        static bool SameMates(SwBoard b, string snapshot)
        {
            var bad = MateFixture.Compare(b, MateFixture.Read(snapshot), MateFixture.Snapshot(b));
            Console.WriteLine(bad.Count == 0 ? "ok   mates: same count, none in error, references unchanged" : $"FAIL mates: {string.Join("; ", bad)}");
            return bad.Count == 0;
        }

        /// <summary>
        /// The speed bench (README "Speed"): the add-in at @dll (registered), inside a hidden SolidWorks, imports @dir's
        /// baseline.idx and applies its changes in order (test/bench.ts writes them). Times are as a person would wait:
        /// the add-in runs in SolidWorks, on its thread, as from the pane.
        /// </summary>
        static int Bench(string dll, string dir, string work)
        {
            using (var sw = new HiddenSolidWorks())
            {
                var addIn = Loaded(sw, dll);
                dir = Path.GetFullPath(dir);
                work = Path.GetFullPath(work);
                Console.WriteLine($"import: {(string)addIn.Import(Path.Combine(dir, "baseline.idx"), work, "bench")}");
                foreach (var step in new[] { "move", "edit", "pads" })
                    Console.WriteLine($"{step}: {(string)addIn.Apply(Path.Combine(work, "bench.SLDASM"), Path.Combine(dir, step + ".idx"), Path.Combine(work, step + "-answer.idx"))}");
                return 0;
            }
        }

        static dynamic Loaded(HiddenSolidWorks sw, string dll)
        {
            sw.Sw.LoadAddIn(dll);
            dynamic addIn = sw.Sw.GetAddInObject(AddInId) ?? throw new InvalidOperationException("the add-in didn't load: register it, and run unelevated (README)");
            Console.WriteLine((string)addIn.Ping());
            return addIn;
        }

        /// <summary>As Bench, one change to a board imported before (twice: the second is with the board open).</summary>
        static int BenchApply(string dll, string asm, string idx)
        {
            using (var sw = new HiddenSolidWorks())
            {
                var addIn = Loaded(sw, dll);
                for (var i = 0; i < 2; i++) Console.WriteLine($"apply: {(string)addIn.Apply(asm, idx, Path.ChangeExtension(asm, ".answer.idx"))}");
                return 0;
            }
        }

        static int Render(string asm, string png, string view)
        {
            using (var sw = new HiddenSolidWorks())
            {
                var b = SwBoard.Open(sw.Sw, asm);
                Renderer.Png(sw.Sw, b.AssemblyDoc, png, view);
                b.Close();
                return 0;
            }
        }

        static int Step(string asm, string outPath)
        {
            using (var sw = new HiddenSolidWorks())
            {
                var b = SwBoard.Open(sw.Sw, asm);
                Renderer.SaveAs(b.AssemblyDoc, outPath);
                b.Close();
                Console.WriteLine("wrote " + outPath);
                return 0;
            }
        }

        private static int TryLoad(string dll, string clsid)
        {
            using (var sw = new HiddenSolidWorks())
            {
                var r = sw.Sw.LoadAddIn(dll);
                var loaded = sw.Sw.GetAddInObject(clsid) != null;
                Console.WriteLine($"LoadAddIn = {r}, loaded={loaded}");
                if (loaded) sw.Sw.UnloadAddIn(dll);
                return loaded ? 0 : 1;
            }
        }

        private static int Smoke(string dll)
        {
            using (var sw = new HiddenSolidWorks())
            {
                Console.WriteLine($"SolidWorks {sw.Sw.RevisionNumber()} PID {sw.ProcessId}, visible={sw.Sw.Visible}");

                // LoadAddIn returns 0 even when SolidWorks does not know the add-in,
                // so success is judged by GetAddInObject.
                var load = sw.Sw.LoadAddIn(dll);
                dynamic addIn = sw.Sw.GetAddInObject(AddInId);
                Console.WriteLine($"LoadAddIn: {load}, loaded={addIn != null}");
                try
                {
                    var mods = System.Diagnostics.Process.GetProcessById(sw.ProcessId).Modules.Cast<System.Diagnostics.ProcessModule>()
                        .Where(m => m.ModuleName.IndexOf("SharedCopper", StringComparison.OrdinalIgnoreCase) >= 0 || m.ModuleName.IndexOf("Xarial", StringComparison.OrdinalIgnoreCase) >= 0 || m.ModuleName.StartsWith("clr", StringComparison.OrdinalIgnoreCase) || m.ModuleName.StartsWith("mscoree", StringComparison.OrdinalIgnoreCase))
                        .Select(m => m.FileName);
                    Console.WriteLine("SolidWorks has loaded: " + string.Join(", ", mods));
                }
                catch (Exception ex) { Console.WriteLine("modules: " + ex.Message); }
                if (addIn == null)
                {
                    Console.WriteLine("not loaded: is HKLM\\SOFTWARE\\SolidWorks\\AddIns\\" + AddInId + " present? (see README)");
                    return 1;
                }
                Console.WriteLine($"Ping: {addIn.Ping()}");

                var unload = sw.Sw.UnloadAddIn(dll);
                var gone = sw.Sw.GetAddInObject(AddInId) == null;
                Console.WriteLine($"UnloadAddIn: {unload}, unloaded={gone}");
                return unload == 0 && gone ? 0 : 1;
            }
        }
    }
}
