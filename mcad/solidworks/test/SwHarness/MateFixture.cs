using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using SharedCopper.SolidWorks.Idx;
using SharedCopper.SolidWorks.Sync;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;
using Loop = SharedCopper.SolidWorks.Idx.Loop;

namespace SharedCopper.SolidWorks.Harness
{
    /// <summary>
    /// Mates for the keeping-mates test (plans/mcad-sync.md step 6), on the test fixture's board (test/fixture.ts,
    /// IDX frame: x 0..100, y -100..-20 mm, 1.6 mm thick), each to what an ME would mate to:
    ///
    /// - Block A: its side on the board's right side face (x = 100) and its bottom on the board's top face
    /// - Block B: its face through the board's front top edge (y = -100, z = 1.6)
    /// - Peg: concentric with U1's 1 mm hole h1 at (25, -45), its top face on the board's top face
    /// - Lid: its bottom on U1's top face (a component face)
    /// - U2 locked to the board (the component mates hold in place)
    ///
    /// Snapshot: each mate's type, error, and the persistent references of what it mates (what "mated references
    /// unchanged" compares).
    /// </summary>
    internal static class MateFixture
    {
        public sealed class MateInfo
        {
            public string Name;
            public int Type;
            public int Error;
            public bool Warning;
            public bool Suppressed;
            public List<string> Refs = new List<string>();
            public override string ToString() => $"{Name} type {Type}{(Error != 0 ? $" error {Error}{(Warning ? " (warning)" : "")}" : "")}{(Suppressed ? " suppressed" : "")}";
        }

        static double[] Unit(double[] v) { var l = Math.Sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]); return new[] { v[0] / l, v[1] / l, v[2] / l }; }

        static IEnumerable<IFace2> Faces(Component2 comp)
        {
            object info;
            var bodies = (object[])comp.GetBodies3((int)swBodyType_e.swSolidBody, out info) ?? new object[0];
            foreach (IBody2 b in bodies)
                foreach (IFace2 f in (object[])b.GetFaces() ?? new object[0]) yield return f;
        }

        /// <summary>A planar face of @comp (its own frame, mm) with this outward normal through this point.</summary>
        static IFace2 Plane(Component2 comp, double[] normal, double[] pointMm, Func<IFace2, bool> extra = null)
        {
            foreach (var f in Faces(comp))
            {
                var s = (ISurface)f.GetSurface();
                if (!s.IsPlane()) continue;
                var n = Unit((double[])f.Normal);
                if (Math.Abs(n[0] - normal[0]) > 1e-6 || Math.Abs(n[1] - normal[1]) > 1e-6 || Math.Abs(n[2] - normal[2]) > 1e-6) continue;
                var p = (double[])s.PlaneParams;
                var d = (pointMm[0] / 1000 - p[3]) * n[0] + (pointMm[1] / 1000 - p[4]) * n[1] + (pointMm[2] / 1000 - p[5]) * n[2];
                if (Math.Abs(d) > 1e-8) continue;
                if (extra != null && !extra(f)) continue;
                return f;
            }
            throw new InvalidOperationException($"{comp.Name2}: no planar face with normal ({string.Join(", ", normal)}) through ({string.Join(", ", pointMm)})");
        }

        static IFace2 Cylinder(Component2 comp, double xMm, double yMm, double rMm)
        {
            foreach (var f in Faces(comp))
            {
                var s = (ISurface)f.GetSurface();
                if (!s.IsCylinder()) continue;
                var c = (double[])s.CylinderParams;
                if (Math.Abs(c[0] * 1000 - xMm) < 1e-4 && Math.Abs(c[1] * 1000 - yMm) < 1e-4 && Math.Abs(c[6] * 1000 - rMm) < 1e-4) return f;
            }
            throw new InvalidOperationException($"{comp.Name2}: no cylinder r {rMm} at ({xMm}, {yMm})");
        }

        /// <summary>A straight edge of @face whose two ends are these (mm, either way round).</summary>
        static IEdge Edge(IFace2 face, double[] aMm, double[] bMm)
        {
            bool At(IVertex v, double[] p)
            {
                var q = (double[])v.GetPoint();
                return Math.Abs(q[0] * 1000 - p[0]) < 1e-4 && Math.Abs(q[1] * 1000 - p[1]) < 1e-4 && Math.Abs(q[2] * 1000 - p[2]) < 1e-4;
            }
            foreach (IEdge e in (object[])face.GetEdges())
            {
                var s = (IVertex)e.GetStartVertex();
                var t = (IVertex)e.GetEndVertex();
                if (s == null || t == null) continue;
                if ((At(s, aMm) && At(t, bMm)) || (At(s, bMm) && At(t, aMm))) return e;
            }
            throw new InvalidOperationException("no such edge");
        }

        static string Box(ISldWorks sw, string dir, string name, double x, double y, double z)
        {
            var sq = Loop.Of(new[]
            {
                new Seg(new Pt(0, 0), new Pt(x, 0)), new Seg(new Pt(x, 0), new Pt(x, y)),
                new Seg(new Pt(x, y), new Pt(0, y)), new Seg(new Pt(0, y), new Pt(0, 0)),
            });
            return Part(sw, dir, name, new[] { sq }, z);
        }

        static string Part(ISldWorks sw, string dir, string name, IEnumerable<Loop> loops, double height)
        {
            var path = Path.Combine(dir, name + ".SLDPRT");
            var doc = (IModelDoc2)sw.NewDocument(sw.GetUserPreferenceStringValue((int)swUserPreferenceStringValue_e.swDefaultTemplatePart), 0, 0, 0);
            int e = 0, w = 0;
            if (!doc.Extension.SaveAs3(path, 0, (int)swSaveAsOptions_e.swSaveAsOptions_Silent, null, null, ref e, ref w)) throw new InvalidOperationException($"couldn't save {path}: {e}");
            sw.ActivateDoc3(doc.GetTitle(), false, (int)swRebuildOnActivation_e.swDontRebuildActiveDoc, ref e);
            var geo = new SwGeometry(doc);
            geo.Extrude(geo.Sketch(name, loops, true), 0, height, name);
            doc.Save3((int)swSaveAsOptions_e.swSaveAsOptions_Silent, ref e, ref w);
            return path;
        }

        static Component2 Add(IAssemblyDoc asm, IMathUtility math, string path, double x, double y, double z)
        {
            var t = (MathTransform)math.CreateTransform(new double[] { 1, 0, 0, 0, 1, 0, 0, 0, 1, x / 1000, y / 1000, z / 1000, 1, 0, 0, 0 });
            var r = (object[])asm.AddComponents3(new[] { path }, new object[] { t }, new[] { "" });
            return (Component2)r[0];
        }

        static void Mate(IModelDoc2 asmDoc, string name, swMateType_e type, params object[] entities)
        {
            asmDoc.ClearSelection2(true);
            foreach (var en in entities)
            {
                var ok = en is Component2 c ? c.Select4(true, null, false) : ((IEntity)en).Select4(true, null);
                if (!ok) throw new InvalidOperationException($"{name}: couldn't select {en}");
            }
            int err;
            var m = ((IAssemblyDoc)asmDoc).AddMate5((int)type, (int)swMateAlign_e.swMateAlignCLOSEST, false, 0, 0, 0, 0, 0, 0, 0, 0, false, false, 0, out err);
            asmDoc.ClearSelection2(true);
            if (m == null || err != (int)swAddMateError_e.swAddMateError_NoError) throw new InvalidOperationException($"{name}: AddMate5 error {err}");
            ((IFeature)m).Name = name;
        }

        public static Component2 BoardComponent(SwBoard b) =>
            ((object[])((IAssemblyDoc)b.AssemblyDoc).GetComponents(true)).Cast<Component2>()
            .First(c => string.Equals(c.GetPathName(), b.BoardPart.GetPathName(), StringComparison.OrdinalIgnoreCase));

        public static void Build(ISldWorks sw, SwBoard b)
        {
            var dir = Path.GetDirectoryName(b.AssemblyPath);
            var math = (IMathUtility)sw.GetMathUtility();
            var asmDoc = b.AssemblyDoc;
            var asm = (IAssemblyDoc)asmDoc;
            var blockA = Box(sw, dir, "block-a", 10, 5, 3);
            var blockB = Box(sw, dir, "block-b", 10, 5, 3);
            var lid = Box(sw, dir, "lid", 4, 4, 0.5);
            var peg = Part(sw, dir, "peg", new[] { Loop.Circle(new Pt(0, 0), 0.5) }, 5);
            int e = 0;
            sw.ActivateDoc3(asmDoc.GetTitle(), false, (int)swRebuildOnActivation_e.swDontRebuildActiveDoc, ref e);
            var board = BoardComponent(b);
            var T = 1.6;
            var top = Plane(board, new double[] { 0, 0, 1 }, new[] { 50, -60, T });
            var bottomSide = Plane(board, new double[] { 0, -1, 0 }, new double[] { 50, -100, 0.8 });

            var a = Add(asm, math, blockA, 100, -60, T);
            Mate(asmDoc, "A on the right side", swMateType_e.swMateCOINCIDENT, Plane(board, new double[] { 1, 0, 0 }, new[] { 100, -60, 0.8 }), Plane(a, new double[] { -1, 0, 0 }, new double[] { 0, 2, 1 }));
            Mate(asmDoc, "A on the top face", swMateType_e.swMateCOINCIDENT, top, Plane(a, new double[] { 0, 0, -1 }, new double[] { 5, 2, 0 }));

            var bb = Add(asm, math, blockB, 40, -105, T);
            Mate(asmDoc, "B through the front top edge", swMateType_e.swMateCOINCIDENT, Edge(bottomSide, new double[] { 0, -100, T }, new double[] { 100, -100, T }), Plane(bb, new double[] { 0, 1, 0 }, new double[] { 5, 5, 1 }));

            var p = Add(asm, math, peg, 25, -45, T - 5);
            Mate(asmDoc, "Peg in h1", swMateType_e.swMateCONCENTRIC, Cylinder(board, 25, -45, 0.5), CylinderOf(p));
            Mate(asmDoc, "Peg on the top face", swMateType_e.swMateCOINCIDENT, top, Plane(p, new double[] { 0, 0, 1 }, new double[] { 0, 0, 5 }));

            var u1 = ComponentOf(b, "U1");
            var u1Top = Faces(u1).Where(f => ((ISurface)f.GetSurface()).IsPlane() && Unit((double[])f.Normal)[2] > 1 - 1e-9).OrderByDescending(f => ((double[])((ISurface)f.GetSurface()).PlaneParams)[5]).First();
            var at = (double[])u1.Transform2.ArrayData;
            var l = Add(asm, math, lid, at[9] * 1000 - 2, at[10] * 1000 - 2, at[11] * 1000 + 3);
            Mate(asmDoc, "Lid on U1", swMateType_e.swMateCOINCIDENT, u1Top, Plane(l, new double[] { 0, 0, -1 }, new double[] { 2, 2, 0 }));

            Mate(asmDoc, "U2 locked", swMateType_e.swMateLOCK, board, ComponentOf(b, "U2"));
            asmDoc.ForceRebuild3(false);
        }

        static IFace2 CylinderOf(Component2 c) => Faces(c).First(f => ((ISurface)f.GetSurface()).IsCylinder());

        static double[] Center(IFace2 f)
        {
            var b = (double[])f.GetBox();
            return new[] { (b[0] + b[3]) / 2 * 1000, (b[1] + b[4]) / 2 * 1000, (b[2] + b[5]) / 2 * 1000 };
        }

        /// <summary>
        /// The same kinds of mates on any board (the end-to-end test's, on a board someone made), found from its
        /// faces: block A on the board's largest side face and its top face; block B through a top edge of that side;
        /// a peg concentric with the board's smallest hole (if it has one) on its top face; a lid on @lidOn's top face.
        /// </summary>
        public static void BuildAny(ISldWorks sw, SwBoard b, string lidOn)
        {
            var dir = Path.GetDirectoryName(b.AssemblyPath);
            var math = (IMathUtility)sw.GetMathUtility();
            var asmDoc = b.AssemblyDoc;
            var asm = (IAssemblyDoc)asmDoc;
            var blockA = Box(sw, dir, "block-a", 10, 5, 3);
            var blockB = Box(sw, dir, "block-b", 10, 5, 3);
            var lid = Box(sw, dir, "lid", 4, 4, 0.5);
            var peg = Part(sw, dir, "peg", new[] { Loop.Circle(new Pt(0, 0), 0.5) }, 5);
            int e = 0;
            sw.ActivateDoc3(asmDoc.GetTitle(), false, (int)swRebuildOnActivation_e.swDontRebuildActiveDoc, ref e);
            var board = BoardComponent(b);
            var planes = Faces(board).Where(f => ((ISurface)f.GetSurface()).IsPlane()).ToList();
            // The board's top: the highest face facing up (copper bodies are other bodies of the part, not its faces)
            var top = planes.Where(f => Unit((double[])f.Normal)[2] > 1 - 1e-9).OrderByDescending(f => f.GetArea()).First();
            var T = ((double[])((ISurface)top.GetSurface()).PlaneParams)[5] * 1000;
            var side = planes.Where(f => Math.Abs(Unit((double[])f.Normal)[2]) < 1e-9).OrderByDescending(f => f.GetArea()).First();
            var sc = Center(side);

            var a = Add(asm, math, blockA, sc[0], sc[1], T);
            Mate(asmDoc, "A on a side", swMateType_e.swMateCOINCIDENT, side, Plane(a, new double[] { -1, 0, 0 }, new double[] { 0, 2, 1 }));
            Mate(asmDoc, "A on the top face", swMateType_e.swMateCOINCIDENT, top, Plane(a, new double[] { 0, 0, -1 }, new double[] { 5, 2, 0 }));

            // Block B: through the side's top edge (a straight edge at the board's top)
            var edge = ((object[])side.GetEdges()).Cast<IEdge>().First(ed =>
            {
                var s = (IVertex)ed.GetStartVertex();
                var t = (IVertex)ed.GetEndVertex();
                return s != null && t != null && Math.Abs(((double[])s.GetPoint())[2] * 1000 - T) < 1e-4 && Math.Abs(((double[])t.GetPoint())[2] * 1000 - T) < 1e-4;
            });
            var bb = Add(asm, math, blockB, sc[0], sc[1], T + 5);
            Mate(asmDoc, "B through a top edge", swMateType_e.swMateCOINCIDENT, edge, Plane(bb, new double[] { 0, 1, 0 }, new double[] { 5, 5, 1 }));

            // A hole through the board itself (copper bodies' round pads sit above or below it)
            bool Through(IFace2 f)
            {
                var bx = (double[])f.GetBox();
                return Math.Abs(Math.Min(bx[2], bx[5]) * 1000) < 1e-3 && Math.Abs(Math.Max(bx[2], bx[5]) * 1000 - T) < 1e-3;
            }
            var hole = Faces(board).Where(f => ((ISurface)f.GetSurface()).IsCylinder() && Through(f)).OrderBy(f => ((double[])((ISurface)f.GetSurface()).CylinderParams)[6]).FirstOrDefault();
            if (hole != null)
            {
                var c = (double[])((ISurface)hole.GetSurface()).CylinderParams;
                var p = Add(asm, math, peg, c[0] * 1000, c[1] * 1000, T - 5);
                Mate(asmDoc, "Peg in a hole", swMateType_e.swMateCONCENTRIC, hole, CylinderOf(p));
                Mate(asmDoc, "Peg on the top face", swMateType_e.swMateCOINCIDENT, top, Plane(p, new double[] { 0, 0, 1 }, new double[] { 0, 0, 5 }));
            }

            var u = ComponentOf(b, lidOn);
            var uTop = Faces(u).Where(f => ((ISurface)f.GetSurface()).IsPlane() && Unit((double[])f.Normal)[2] > 1 - 1e-9).OrderByDescending(f => ((double[])((ISurface)f.GetSurface()).PlaneParams)[5]).First();
            var at = (double[])u.Transform2.ArrayData;
            var l = Add(asm, math, lid, at[9] * 1000 - 2, at[10] * 1000 - 2, at[11] * 1000 + 3);
            Mate(asmDoc, $"Lid on {lidOn}", swMateType_e.swMateCOINCIDENT, uTop, Plane(l, new double[] { 0, 0, -1 }, new double[] { 2, 2, 0 }));
            asmDoc.ForceRebuild3(false);
        }

        public static Component2 ComponentOf(SwBoard b, string reference) =>
            ((IAssemblyDoc)b.AssemblyDoc).GetComponentByName(b.EntryOf(reference).Component) ?? throw new InvalidOperationException($"no component {reference}");

        public static List<MateInfo> Snapshot(SwBoard b)
        {
            var asmDoc = b.AssemblyDoc;
            var list = new List<MateInfo>();
            for (var f = (IFeature)asmDoc.FirstFeature(); f != null; f = (IFeature)f.GetNextFeature())
            {
                if (f.GetTypeName2() != "MateGroup") continue;
                for (var m = (IFeature)f.GetFirstSubFeature(); m != null; m = (IFeature)m.GetNextSubFeature())
                {
                    if (!(m.GetSpecificFeature2() is IMate2 mate)) continue;
                    var info = new MateInfo { Name = m.Name, Type = mate.Type, Error = m.GetErrorCode2(out var warn), Warning = warn, Suppressed = m.IsSuppressed() };
                    for (var i = 0; i < mate.GetMateEntityCount(); i++)
                    {
                        var me = mate.MateEntity(i);
                        var r = me.Reference;
                        var comp = me.ReferenceComponent;
                        var pr = r == null ? null : asmDoc.Extension.GetPersistReference3(r) as byte[];
                        info.Refs.Add($"{comp?.Name2}:{me.ReferenceType2}:{(pr == null ? "none" : Convert.ToBase64String(pr))}");
                    }
                    list.Add(info);
                }
            }
            return list;
        }

        /// <summary>A snapshot as a file: a mate per line, name, type, error and references tab-separated.</summary>
        public static void Write(string path, List<MateInfo> mates) =>
            File.WriteAllLines(path, mates.Select(m => string.Join("\t", new[] { m.Name, m.Type.ToString(), m.Error.ToString(), m.Suppressed ? "1" : "0" }.Concat(m.Refs))));

        public static List<MateInfo> Read(string path) =>
            File.ReadAllLines(path).Where(l => l.Length > 0).Select(l => l.Split('\t')).Select(f => new MateInfo
            {
                Name = f[0], Type = int.Parse(f[1]), Error = int.Parse(f[2]), Suppressed = f[3] == "1", Refs = f.Skip(4).ToList(),
            }).ToList();

        /// <summary>What differs between two snapshots: missing mates, errors, and changed references.</summary>
        public static List<string> Compare(SwBoard b, List<MateInfo> before, List<MateInfo> after)
        {
            var ext = b.AssemblyDoc.Extension;
            // Persistent references aren't byte-for-byte the same in another session: SolidWorks compares them
            bool Same(string x, string y)
            {
                if (x == y) return true;
                var p = x.Split(new[] { ':' }, 3);
                var q = y.Split(new[] { ':' }, 3);
                if (p[0] != q[0] || p[1] != q[1] || p[2] == "none" || q[2] == "none") return false;
                return ext.IsSamePersistentID(Convert.FromBase64String(p[2]), Convert.FromBase64String(q[2])) == (int)swObjectEquality.swObjectSame;
            }
            var bad = new List<string>();
            if (before.Count != after.Count) bad.Add($"{after.Count} mates, was {before.Count}");
            foreach (var m in before)
            {
                var n = after.FirstOrDefault(x => x.Name == m.Name);
                if (n == null) { bad.Add($"{m.Name}: gone"); continue; }
                if (n.Error != 0) bad.Add($"{m.Name}: error {n.Error}{(n.Warning ? " (warning)" : "")}");
                if (n.Suppressed) bad.Add($"{m.Name}: suppressed");
                for (var i = 0; i < Math.Max(m.Refs.Count, n.Refs.Count); i++)
                    if (i >= m.Refs.Count || i >= n.Refs.Count || !Same(m.Refs[i], n.Refs[i])) bad.Add($"{m.Name}: reference {i} changed");
            }
            return bad;
        }
    }
}
