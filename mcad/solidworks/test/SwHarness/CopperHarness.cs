using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using SharedCopper.SolidWorks.Idx;
using SharedCopper.SolidWorks.Sync;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;

namespace SharedCopper.SolidWorks.Harness
{
    /// <summary>
    /// Read-only copper (SwBoard.Copper.cs), on test/copper-test.ts's board:
    ///   SwHarness copper &lt;dir with its .idx files&gt; &lt;work&gt;
    /// After each step, every pad, track and fill the board's state has must be in the assembly where that state says,
    /// and nothing else (InPlace: SolidWorks' own boxes of the sheets, against the IDX outlines).
    /// Prints "ok"/"FAIL" lines; exit code 1 if any check failed.
    /// </summary>
    internal static class CopperHarness
    {
        static int _failed;

        static void Check(string name, bool ok, string detail = "")
        {
            if (!ok) _failed++;
            Console.WriteLine($"{(ok ? "ok  " : "FAIL")} {name}{(!ok && detail.Length > 0 ? ": " + detail : "")}");
        }

        public static int Run(string dir, string work)
        {
            Directory.CreateDirectory(work);
            string Idx(string name) => Path.Combine(dir, name + ".idx");
            using (var sw = new HiddenSolidWorks())
            {
                var b = SwBoard.Create(sw.Sw, Path.Combine(work, "board"), "copper", IdxReader.ReadFile(Idx("baseline")));
                b.Save();
                var asm = b.AssemblyPath;
                var said = "";
                void Apply(string step)
                {
                    b.Log.Clear();
                    var answer = IdxReader.Read(b.Apply(IdxReader.ReadFile(Idx(step)), "SwHarness"));
                    Check($"{step}: accepted", answer.Accepts.Values.All(v => v == true), string.Join("; ", b.Log));
                    said = string.Join("\n", b.Log);
                    // Saved, closed and opened again: what a later session finds
                    b.Save();
                    b.Close();
                    b = SwBoard.Open(sw.Sw, asm);
                }
                string Shows(string reference) => Path.GetFileName(MateFixture.ComponentOf(b, reference).GetPathName());
                string Ids(string reference) => string.Join(",", b.State.Parts.First(p => p.File == Shows(reference)).Sheets.Select(s => s.FeatureId).OrderBy(i => i));

                InPlace(b, "import");
                Check("footprints of one package share a part, top and bottom", Shows("U1") == Shows("U2") && Shows("U1") == Shows("U3"), $"{Shows("U1")}, {Shows("U2")}, {Shows("U3")}");
                Check("no copper in the board part", b.State.Entries.Where(e => e.Agreed is CopperObj c && !c.Editable).All(e => e.FeatureId == 0));
                Program.CheckClean(b, "import");

                MateFixture.BuildAny(sw.Sw, b, "U1");
                var mates = MateFixture.Snapshot(b);
                Check("mates added, one of them on U1", mates.Count > 0 && mates.All(m => m.Error == 0));
                void Mates(string when)
                {
                    var now = MateFixture.Snapshot(b);
                    var bad = now.Where(m => m.Error != 0 || m.Suppressed || m.Refs.Any(r => r.EndsWith(":none"))).ToList();
                    Check($"{when}: the mates hold", now.Count == mates.Count && bad.Count == 0, $"{now.Count} of {mates.Count}; {string.Join(", ", bad)}");
                }

                var (part, ids) = (Shows("J1"), Ids("J1"));
                Apply("move");
                InPlace(b, "move");
                Check("move: J1's pads moved with it, not redrawn", Shows("J1") == part && Ids("J1") == ids);
                Mates("move");

                part = Shows("U2");
                Apply("pad");
                InPlace(b, "pad");
                Check("pad: U1, whose pad changed, has its own part now; U2 and U3 keep theirs", Shows("U1") != part && Shows("U2") == part && Shows("U3") == part, $"{Shows("U1")}, {Shows("U2")}, {Shows("U3")}");
                Mates("pad");

                Apply("tracks");
                InPlace(b, "tracks");
                Apply("remove");
                InPlace(b, "remove");
                Apply("add");
                InPlace(b, "add");
                Check("add: U4 shares U2's part", Shows("U4") == Shows("U2"), $"{Shows("U4")}, {Shows("U2")}");
                Mates("add");
                Program.CheckClean(b, "add");

                // A person moves J1 and the board accepts it, then changes something else before it sends J1's pads
                var j1 = b.EntryOf("J1");
                var at = ((ComponentObj)j1.Agreed).Placement;
                part = Shows("J1");
                ids = Ids("J1");
                b.SetPlacement(j1, Affine.Placement(at.AngleDeg, at.Det < 0, at.Tx + 1, at.Ty));
                var moved = b.Propose("SwHarness", null, out _);
                b.TakeAnswer(IdxReader.Read(IdxWriter.Answer(IdxReader.Read(moved), new List<bool> { true }, new List<string> { null }, "the board")));
                Apply("later");
                Check("a move the board accepted, its pads not sent yet: they stay on J1", Shows("J1") == part && Ids("J1") == ids);

                foreach (var d in new[] { CopperDetail.Pads, CopperDetail.None, CopperDetail.All })
                {
                    b.Copper = d;
                    b.Save();
                    b.Close();
                    b = SwBoard.Open(sw.Sw, asm);
                    Check($"copper {d}: kept", b.Copper == d);
                    InPlace(b, $"copper {d}", "J1");
                    Program.CheckClean(b, $"copper {d}");
                }

                AsFormat1(b);
                b.Save();
                b.Close();
                b = SwBoard.Open(sw.Sw, asm);
                Apply("after-upgrade");
                Check("a board from an earlier add-in: says it redrew the copper", said.Contains("imported with an older version"), said);
                InPlace(b, "a board from an earlier add-in", "J1");
                var drawn = b.State.Entries.Count(e => e.Agreed is CopperObj c && !c.Editable && e.FeatureId != 0);
                Check("a board from an earlier add-in: its copper's features are gone from the board part", drawn == 0 && b.State.Format == SyncState.CurrentFormat && Bodies(b.BoardPart, swBodyType_e.swSheetBody).Count == 0, $"{drawn}");
                Mates("a board from an earlier add-in");
                Program.CheckClean(b, "a board from an earlier add-in");

                // U2 in another package and place, while it can't move: refused whole, as often as it comes
                void Fixed(bool on)
                {
                    b.Activate(b.AssemblyDoc);
                    b.AssemblyDoc.ClearSelection2(true);
                    MateFixture.ComponentOf(b, "U2").Select4(false, null, false);
                    if (on) ((IAssemblyDoc)b.AssemblyDoc).FixComponent();
                    else ((IAssemblyDoc)b.AssemblyDoc).UnfixComponent();
                    b.AssemblyDoc.ClearSelection2(true);
                }
                string Place() => string.Join(" ", ((double[])MateFixture.ComponentOf(b, "U2").Transform2.ArrayData).Select(x => Geo.Fmt(x, 6)));
                Fixed(true);
                part = Shows("U2");
                var place = Place();
                foreach (var when in new[] { "held", "held, again" })
                {
                    b.Log.Clear();
                    var answer = IdxReader.Read(b.Apply(IdxReader.ReadFile(Idx("held")), "SwHarness"));
                    said = string.Join("; ", b.Log);
                    Check($"{when}: U2's new package and its pads are refused, as U2 is fixed", answer.Accepts.Values.All(v => v == false) && said.Contains("U2 is fixed in SolidWorks") && !said.Contains("couldn't"), said);
                    Check($"{when}: U2 keeps its part and place", Shows("U2") == part && Place() == place, $"{Shows("U2")}, {Place()}");
                    InPlace(b, when, "J1");
                }
                Fixed(false);
                Apply("held");
                Check("free to move: U2 has its new package's part", Shows("U2") != part, Shows("U2"));
                InPlace(b, "free to move", "J1");
                b.Close();
            }
            return _failed == 0 ? 0 : 1;
        }

        static List<IBody2> Bodies(IModelDoc2 part, swBodyType_e type) => ((object[])((IPartDoc)part).GetBodies2((int)type, false) ?? new object[0]).Cast<IBody2>().ToList();

        static List<double[]> Boxes(IEnumerable<double[]> boxes) => boxes.OrderBy(x => Math.Round(x[0], 2)).ThenBy(x => Math.Round(x[1], 2)).ThenBy(x => x[2]).ToList();

        /// <summary>Every sheet in the assembly against the agreed read-only copper: as many, and the same boxes (mm, 10 µm).
        /// (@but: a component whose pads the board hasn't sent since it moved.)</summary>
        static void InPlace(SwBoard b, string when, string but = null)
        {
            var detail = b.Copper;
            var skip = but == null ? null : b.EntryOf(but).Id.Object;
            var want = new List<double[]>();
            foreach (var e in b.State.Entries)
            {
                if (!(e.Agreed is CopperObj c) || c.Editable || e.Owner != null && e.Owner == skip) continue;
                if (detail == CopperDetail.None || detail == CopperDetail.Pads && c.GeometryType != "COPPER_PAD") continue;
                foreach (var l in c.Regions.Select(r => r.Outer).Concat(c.Strokes.Select(Geo.StrokeOutline)))
                {
                    var p = Geo.Flatten(l);
                    want.Add(new[] { p.Min(q => q.X), p.Min(q => q.Y), c.Layer.StartsWith("B.") ? c.Lower : c.Upper, p.Max(q => q.X), p.Max(q => q.Y) });
                }
            }
            var have = new List<double[]>();
            var skipped = but == null ? null : b.EntryOf(but).Component;
            foreach (Component2 comp in (object[])((IAssemblyDoc)b.AssemblyDoc).GetComponents(true))
            {
                if (comp.Name2 == skipped) continue;
                var t = (double[])comp.Transform2.ArrayData;
                foreach (IBody2 body in (object[])comp.GetBodies3((int)swBodyType_e.swSheetBody, out _) ?? new object[0])
                {
                    // Its vertices and edges' middles, in the assembly (a box of a turned body would be too big)
                    var pts = new List<double[]>();
                    foreach (IEdge edge in (object[])body.GetEdges() ?? new object[0])
                    {
                        var curve = (ICurve)edge.GetCurve();
                        var ps = (double[])edge.GetCurveParams2();
                        for (var k = 0; k <= 8; k++)
                        {
                            var q = (double[])curve.Evaluate2(ps[6] + (ps[7] - ps[6]) * k / 8, 0);
                            pts.Add(new[] { 0, 1, 2 }.Select(i => (q[0] * t[i] + q[1] * t[3 + i] + q[2] * t[6 + i] + t[9 + i]) * 1000).ToArray());
                        }
                    }
                    have.Add(new[] { pts.Min(q => q[0]), pts.Min(q => q[1]), pts[0][2], pts.Max(q => q[0]), pts.Max(q => q[1]) });
                }
            }
            want = Boxes(want);
            var left = have.ToList();
            var missing = new List<double[]>();
            foreach (var w in want)
            {
                var i = left.FindIndex(h => Enumerable.Range(0, 5).All(k => Math.Abs(h[k] - w[k]) < 0.01));
                if (i < 0) missing.Add(w);
                else left.RemoveAt(i);
            }
            string Show(List<double[]> l) => string.Join(" ", l.Take(3).Select(x => $"[{string.Join(" ", x.Select(v => Geo.Fmt(v, 3)))}]"));
            Check($"{when}: {want.Count} piece(s) of copper where the board has them", missing.Count == 0 && left.Count == 0, $"{missing.Count} missing {Show(missing)}, {left.Count} extra {Show(left)}");
        }

        /// <summary>The board as the add-in drew it before SyncState.Format: a sketch and an extrude per copper item in the board part.</summary>
        static void AsFormat1(SwBoard b)
        {
            b.Copper = CopperDetail.None;
            b.Activate(b.BoardPart);
            var geo = new SwGeometry(b.BoardPart);
            foreach (var e in b.State.Entries)
            {
                if (!(e.Agreed is CopperObj c) || c.Editable) continue;
                var loops = c.Regions.SelectMany(r => new[] { r.Outer }.Concat(r.Holes)).Concat(c.Strokes.Select(Geo.StrokeOutline));
                var f = geo.Extrude(geo.Sketch($"Copper {c.Layer} sketch", loops, false), c.Lower, c.Upper, $"Copper {c.Layer}");
                (e.FeatureId, e.FeatureName, e.Part, e.Owner, e.PadsAt) = (f.GetID(), f.Name, Path.GetFileName(b.BoardPart.GetPathName()), null, null);
            }
            foreach (var e in b.State.Entries.Where(e => e.Agreed is ComponentObj)) e.PadsAt = null;
            b.State.Parts.RemoveAll(p => p.Package != null);
            b.State.Copper = CopperDetail.All;
            b.State.Format = 0;
        }
    }
}
