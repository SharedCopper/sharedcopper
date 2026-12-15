using System;
using System.Collections.Generic;
using System.Linq;
using SharedCopper.SolidWorks.Idx;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;
using Loop = SharedCopper.SolidWorks.Idx.Loop;

namespace SharedCopper.SolidWorks.Sync
{
    /// <summary>
    /// Changes a sketch's loops in place (plans/mcad-sync.md step 6, "in place, keeping mates"). SolidWorks names the
    /// faces and edges a feature makes after the sketch entities they come from, so a mate on a board edge survives an
    /// outline change only if that edge's sketch entity does. So each loop is matched to its new loop (same count and
    /// kinds of segments, the alignment that moves its points least) and its points are moved; only what has no match
    /// is deleted or drawn. A loop that changed shape keeps the segments that didn't move.
    ///
    /// A sketch holds one group (the board outline, a copper area) or several (the holes cut: one group per hole,
    /// found by its sketch entities' ids, kept in the sidecar). Each group is checked afterwards: if SolidWorks didn't
    /// end where it was asked, the group is redrawn whole and that is logged (its mates may need repair).
    /// </summary>
    internal sealed class SketchEdit
    {
        public sealed class Group
        {
            public string Name;
            /// <summary>Its sketch entities (SketchEdit.SegId), as last recorded.</summary>
            public List<string> Ids;
            /// <summary>Its loops before (to find its entities in a shared sketch when Ids is null or stale).</summary>
            public List<Loop> Old;
            /// <summary>Its loops after; null: removed.</summary>
            public List<Loop> Target;
            /// <summary>After: its entities.</summary>
            public List<string> Result = new List<string>();
            /// <summary>After: how many entities kept their identity, and whether it had to be redrawn whole.</summary>
            public int Kept;
            public bool Redrawn;
        }

        /// <summary>A sketch segment as the matcher sees it: model mm.</summary>
        sealed class Sk
        {
            public ISketchSegment Seg;
            public string Id;
            public ISketchPoint P0, P1, C;
            public Pt A, B, Center;
            public double Sweep, Radius;
            public bool IsCircle;
        }

        /// <summary>A segment in a loop's order.</summary>
        struct Oriented
        {
            public Sk S;
            public bool Rev;
            public Pt Start => Rev ? S.B : S.A;
            public Pt End => Rev ? S.A : S.B;
            public double Sweep => Rev ? -S.Sweep : S.Sweep;
            public ISketchPoint StartPoint => Rev ? S.P1 : S.P0;
            public ISketchPoint EndPoint => Rev ? S.P0 : S.P1;
        }

        sealed class CurLoop
        {
            public List<Oriented> Segs = new List<Oriented>();
            public Sk Circle;
            public bool IsCircle => Circle != null;
        }

        const double Tol = 1e-4; // mm

        readonly IModelDoc2 _doc;
        readonly SwGeometry _geo;
        double[] _toSketch; // model (m) -> sketch (m)
        double[] _toModel;
        public List<string> Log { get; } = new List<string>();

        public SketchEdit(SwGeometry geo) { _geo = geo; _doc = geo.Doc; }

        public static string SegId(ISketchSegment s)
        {
            var id = (int[])s.GetID();
            return $"{s.GetType()}:{id[0]}:{id[1]}";
        }

        // ---- Reading

        Pt Model(ISketchPoint p)
        {
            var m = _toModel;
            var s = m.Length > 12 && m[12] != 0 ? m[12] : 1;
            return new Pt((p.X * m[0] + p.Y * m[3] + p.Z * m[6]) * s * 1000 + m[9] * 1000, (p.X * m[1] + p.Y * m[4] + p.Z * m[7]) * s * 1000 + m[10] * 1000);
        }

        (double x, double y) ToSketch(Pt p)
        {
            var m = _toSketch;
            var s = m.Length > 12 && m[12] != 0 ? m[12] : 1;
            double x = p.X / 1000, y = p.Y / 1000;
            return ((x * m[0] + y * m[3]) * s + m[9], (x * m[1] + y * m[4]) * s + m[10]);
        }

        Dictionary<string, Sk> ReadAll(ISketch sketch)
        {
            _toModel = (double[])((MathTransform)((MathTransform)sketch.ModelToSketchTransform).Inverse()).ArrayData;
            _toSketch = (double[])((MathTransform)sketch.ModelToSketchTransform).ArrayData;
            var sense = _toModel[0] * _toModel[4] - _toModel[1] * _toModel[3] < 0 ? -1 : 1;
            var all = new Dictionary<string, Sk>();
            foreach (ISketchSegment seg in (object[])sketch.GetSketchSegments() ?? new object[0])
            {
                if (seg.ConstructionGeometry) continue;
                var t = (swSketchSegments_e)seg.GetType();
                var sk = new Sk { Seg = seg, Id = SegId(seg) };
                if (t == swSketchSegments_e.swSketchLINE)
                {
                    var l = (ISketchLine)seg;
                    sk.P0 = (ISketchPoint)l.GetStartPoint2();
                    sk.P1 = (ISketchPoint)l.GetEndPoint2();
                    sk.A = Model(sk.P0);
                    sk.B = Model(sk.P1);
                }
                else if (t == swSketchSegments_e.swSketchARC)
                {
                    var a = (ISketchArc)seg;
                    sk.C = (ISketchPoint)a.GetCenterPoint2();
                    sk.Center = Model(sk.C);
                    sk.Radius = a.GetRadius() * 1000;
                    if (a.IsCircle() == 1) sk.IsCircle = true;
                    else
                    {
                        sk.P0 = (ISketchPoint)a.GetStartPoint2();
                        sk.P1 = (ISketchPoint)a.GetEndPoint2();
                        var a0 = Math.Atan2(sk.P0.Y - sk.C.Y, sk.P0.X - sk.C.X);
                        var a1 = Math.Atan2(sk.P1.Y - sk.C.Y, sk.P1.X - sk.C.X);
                        var sweep = a1 - a0;
                        if (a.GetRotationDir() > 0) { while (sweep <= 0) sweep += 2 * Math.PI; }
                        else { while (sweep >= 0) sweep -= 2 * Math.PI; }
                        sk.A = Model(sk.P0);
                        sk.B = Model(sk.P1);
                        sk.Sweep = sweep * 180 / Math.PI * sense;
                    }
                }
                else continue;
                all[sk.Id] = sk;
            }
            return all;
        }

        static List<CurLoop> Chain(IEnumerable<Sk> segs)
        {
            var loops = new List<CurLoop>();
            var left = new List<Sk>();
            foreach (var s in segs)
                if (s.IsCircle) loops.Add(new CurLoop { Circle = s });
                else left.Add(s);
            while (left.Count > 0)
            {
                var cur = new CurLoop();
                cur.Segs.Add(new Oriented { S = left[0] });
                left.RemoveAt(0);
                for (;;)
                {
                    var end = cur.Segs[cur.Segs.Count - 1].End;
                    if (Pt.Near(end, cur.Segs[0].Start, Tol) && (cur.Segs.Count > 1 || cur.Segs[0].S.Sweep != 0)) break;
                    var i = left.FindIndex(s => Pt.Near(s.A, end, Tol) || Pt.Near(s.B, end, Tol));
                    if (i < 0) break; // open: kept as a chain, matched like a loop
                    var n = left[i];
                    left.RemoveAt(i);
                    cur.Segs.Add(new Oriented { S = n, Rev = !Pt.Near(n.A, end, Tol) });
                }
                loops.Add(cur);
            }
            return loops;
        }

        // ---- Matching

        static double D(Pt a, Pt b) => Math.Sqrt((a.X - b.X) * (a.X - b.X) + (a.Y - b.Y) * (a.Y - b.Y));
        static bool SameKind(double sweepA, double sweepB) => (sweepA == 0) == (sweepB == 0) && Math.Sign(sweepA) == Math.Sign(sweepB);

        /// <summary>The alignment of @cur onto @target that moves its points least: (cost, offset, reversed). Infinite cost: no alignment.</summary>
        static (double cost, int k, bool rev) Align(CurLoop cur, Loop target)
        {
            if (cur.IsCircle || target.IsCircle)
                return cur.IsCircle && target.IsCircle ? (D(cur.Circle.Center, target.Center) + Math.Abs(cur.Circle.Radius - target.Radius), 0, false) : (double.PositiveInfinity, 0, false);
            var n = cur.Segs.Count;
            if (n != target.Segs.Count) return (double.PositiveInfinity, 0, false);
            var best = (cost: double.PositiveInfinity, k: 0, rev: false);
            foreach (var rev in new[] { false, true })
            {
                var c = rev ? Reverse(cur.Segs) : cur.Segs;
                for (var k = 0; k < n; k++)
                {
                    double cost = 0;
                    for (var i = 0; i < n && cost < best.cost; i++)
                    {
                        var t = target.Segs[(i + k) % n];
                        if (!SameKind(c[i].Sweep, t.Sweep)) { cost = double.PositiveInfinity; break; }
                        cost += D(c[i].Start, t.A) + D(c[i].End, t.B);
                    }
                    if (cost < best.cost) best = (cost, k, rev);
                }
            }
            return best;
        }

        static List<Oriented> Reverse(List<Oriented> segs) =>
            Enumerable.Range(0, segs.Count).Select(i => new Oriented { S = segs[segs.Count - 1 - i].S, Rev = !segs[segs.Count - 1 - i].Rev }).ToList();

        // ---- Editing

        /// <summary>The whole sketch is one group (an outline): update it in place.</summary>
        public Group Apply(IFeature sketchFeature, string name, List<Loop> target, bool join)
        {
            var g = new Group { Name = name, Target = target };
            Apply(sketchFeature, new[] { g }, join, true);
            return g;
        }

        /// <summary>Update the groups of a sketch in place. @join: new corners are merged (an outline a person drags).
        /// @whole: one group that is the whole sketch.</summary>
        public void Apply(IFeature sketchFeature, IList<Group> groups, bool join, bool whole)
        {
            var sketch = Begin(sketchFeature);
            var all = ReadAll(sketch);
            var segsOf = new Dictionary<Group, List<Sk>>();
            if (whole) segsOf[groups[0]] = all.Values.ToList();
            else
            {
                var claimed = new HashSet<string>();
                foreach (var g in groups)
                {
                    var mine = (g.Ids ?? new List<string>()).Where(all.ContainsKey).Select(i => all[i]).ToList();
                    // Stale or missing ids (a sidecar from before this was kept, or entities changed by hand): found by where they were
                    if (g.Old != null && !Chain(mine).Select(Shape).ToList().SameAs(g.Old)) mine = null;
                    if (mine != null) { segsOf[g] = mine; foreach (var s in mine) claimed.Add(s.Id); }
                }
                var pool = Chain(all.Values.Where(s => !claimed.Contains(s.Id))).ToList();
                foreach (var g in groups.Where(g => !segsOf.ContainsKey(g)))
                {
                    var mine = new List<Sk>();
                    foreach (var old in g.Old ?? new List<Loop>())
                    {
                        var i = pool.FindIndex(l => Align(l, old).cost < Tol * 4 * Math.Max(1, l.Segs.Count));
                        if (i < 0) continue;
                        mine.AddRange(Segs(pool[i]));
                        pool.RemoveAt(i);
                    }
                    segsOf[g] = mine;
                }
            }

            var moves = new List<(ISketchPoint p, Pt to)>();
            var radii = new List<(ISketchArc a, double r)>();
            var arcs = new List<(ISketchArc a, ISketchPoint c, Pt centre, double r)>();
            var deletes = new List<Sk>();
            var draws = new List<(Group g, Loop l, bool partial)>();
            foreach (var g in groups)
            {
                var cur = Chain(segsOf[g]);
                if (g.Target == null)
                {
                    deletes.AddRange(segsOf[g]);
                    continue;
                }
                var targets = g.Target.ToList();
                var pairs = new List<(double cost, CurLoop c, Loop t, int k, bool rev)>();
                foreach (var c in cur)
                    foreach (var t in targets)
                    {
                        var a = Align(c, t);
                        if (!double.IsPositiveInfinity(a.cost)) pairs.Add((a.cost, c, t, a.k, a.rev));
                    }
                var usedC = new HashSet<CurLoop>();
                var usedT = new HashSet<Loop>();
                foreach (var p in pairs.OrderBy(p => p.cost))
                {
                    if (usedC.Contains(p.c) || usedT.Contains(p.t)) continue;
                    usedC.Add(p.c);
                    usedT.Add(p.t);
                    if (p.c.IsCircle)
                    {
                        if (!Pt.Near(p.c.Circle.Center, p.t.Center, 1e-9)) moves.Add((p.c.Circle.C, p.t.Center));
                        if (Math.Abs(p.c.Circle.Radius - p.t.Radius) > 1e-9) radii.Add(((ISketchArc)p.c.Circle.Seg, p.t.Radius));
                        g.Kept++;
                        g.Result.Add(p.c.Circle.Id);
                        continue;
                    }
                    var cs = p.rev ? Reverse(p.c.Segs) : p.c.Segs;
                    // A loop that changes has every point set (pinned): the solver drags a point's neighbours along
                    var changed = p.cost > 1e-9 || Enumerable.Range(0, cs.Count).Any(i => Math.Abs(cs[i].Sweep - p.t.Segs[(i + p.k) % cs.Count].Sweep) > 1e-9);
                    for (var i = 0; i < cs.Count; i++)
                    {
                        var t = p.t.Segs[(i + p.k) % cs.Count];
                        if (changed) moves.Add((cs[i].StartPoint, t.A));
                        if (changed) moves.Add((cs[i].EndPoint, t.B));
                        if (changed && t.Sweep != 0)
                            arcs.Add(((ISketchArc)cs[i].S.Seg, cs[i].S.C, Geo.ArcCentre(t), D(Geo.ArcCentre(t), t.A)));
                        g.Kept++;
                        g.Result.Add(cs[i].S.Id);
                    }
                }
                // Loops that changed shape: keep the segments that are still where they were, replace the rest
                var wanted = targets.Where(t => !usedT.Contains(t)).SelectMany(t => t.IsCircle ? new (Loop t, Seg s)[0] : t.Segs.Select(s => (t, s))).ToList();
                var covered = new HashSet<Seg>();
                foreach (var c in cur.Where(c => !usedC.Contains(c)))
                    foreach (var o in Segs(c).Select(s => new Oriented { S = s }))
                    {
                        var hit = o.S.IsCircle ? -1 : wanted.FindIndex(w => !covered.Contains(w.s) && SameKind(Math.Abs(o.Sweep), Math.Abs(w.s.Sweep))
                            && ((Pt.Near(o.Start, w.s.A, 1e-6) && Pt.Near(o.End, w.s.B, 1e-6) && Math.Abs(o.Sweep - w.s.Sweep) < 1e-6)
                                || (Pt.Near(o.Start, w.s.B, 1e-6) && Pt.Near(o.End, w.s.A, 1e-6) && Math.Abs(o.Sweep + w.s.Sweep) < 1e-6)));
                        if (hit < 0) { deletes.Add(o.S); continue; }
                        covered.Add(wanted[hit].s);
                        g.Kept++;
                        g.Result.Add(o.S.Id);
                    }
                foreach (var t in targets.Where(t => !usedT.Contains(t)))
                {
                    if (t.IsCircle) { draws.Add((g, t, false)); continue; }
                    var rest = t.Segs.Where(s => !covered.Contains(s)).ToList();
                    if (rest.Count == t.Segs.Count) draws.Add((g, t, false));
                    else if (rest.Count > 0) draws.Add((g, Loop.Of(rest), true));
                }
            }

            var drew = false;
            if (deletes.Count > 0)
            {
                _doc.ClearSelection2(true);
                foreach (var s in deletes) s.Seg.Select4(true, null);
                _doc.EditDelete();
                _doc.ClearSelection2(true);
            }
            if (moves.Count > 0 || radii.Count > 0 || arcs.Count > 0)
            {
                // Arcs' centres and radii, then the points; again until every point is where it was sent (the solver
                // may pull an arc's centre back while its ends are still where they were)
                for (var pass = 1; ; pass++)
                {
                    void Centres()
                    {
                        foreach (var (a, r) in radii) a.SetRadius(r / 1000);
                        foreach (var (a, c, centre, r) in arcs)
                        {
                            var (x, y) = ToSketch(centre);
                            c.SetCoords(x, y, 0);
                            a.SetRadius(r / 1000);
                        }
                    }
                    void Points()
                    {
                        foreach (var (p, to) in moves)
                        {
                            var (x, y) = ToSketch(to);
                            p.SetCoords(x, y, 0);
                        }
                    }
                    // Centres first, then ends (the other way round settles worse: a 180° cap of a track never did)
                    Centres();
                    Points();
                    var off = moves.Count(m => !Pt.Near(Model(m.p), m.to, 1e-5)) + arcs.Count(a => !Pt.Near(Model(a.c), a.centre, 1e-5));
                    SwBoard.Trace($"in-place pass {pass}: {moves.Count} point(s), {arcs.Count} arc(s), {off} not there yet");
                    if (off == 0 || pass == 4) break;
                }
            }
            foreach (var (g, l, partial) in draws)
            {
                var made = partial ? l.Segs.Select(s => _geo.DrawSeg(s)).ToList() : _geo.DrawLoop(l, join && !partial);
                g.Result.AddRange(made.Select(SegId));
                drew = true;
            }
            if (drew && join) sketch.MergePoints(1e-8);
            End();

            // Check: each group where it was asked to be, else redrawn whole
            sketch = (ISketch)sketchFeature.GetSpecificFeature2();
            all = ReadAll(sketch);
            var redo = new List<Group>();
            foreach (var g in groups.Where(g => g.Target != null))
            {
                var now = whole ? all.Values.ToList() : g.Result.Where(all.ContainsKey).Select(i => all[i]).ToList();
                if ((!whole && now.Count != g.Result.Count) || !Chain(now).Select(Shape).ToList().SameAs(g.Target))
                {
                    redo.Add(g);
                    SwBoard.Trace($"{g.Name}: in place gave {Describe(Chain(now).Select(Shape))}; wanted {Describe(g.Target)}");
                }
            }
            if (redo.Count == 0) return;
            sketch = Begin(sketchFeature);
            all = ReadAll(sketch);
            _doc.ClearSelection2(true);
            var any = false;
            foreach (var g in redo)
                foreach (var id in whole ? all.Keys.ToList() : g.Result)
                    if (all.TryGetValue(id, out var s)) { s.Seg.Select4(true, null); any = true; }
            if (any) _doc.EditDelete();
            _doc.ClearSelection2(true);
            foreach (var g in redo)
            {
                Log.Add($"{g.Name}: SolidWorks didn't take the change in place, so it was redrawn: mates on its edges may need repair");
                g.Redrawn = true;
                g.Kept = 0;
                g.Result.Clear();
                foreach (var l in g.Target) g.Result.AddRange(_geo.DrawLoop(l, join).Select(SegId));
            }
            End();
        }

        static string Describe(IEnumerable<Loop> loops) => string.Join(" / ", loops.Select(l => l.IsCircle ? $"circle {l.Center} r {Geo.Fmt(l.Radius)}" : string.Join(" ", l.Segs.Select(x => $"{x.A}{(x.Sweep != 0 ? $"~{Geo.Fmt(x.Sweep, 3)}" : "")}"))));

        static IEnumerable<Sk> Segs(CurLoop l) => l.IsCircle ? new[] { l.Circle } : l.Segs.Select(o => o.S);

        static Loop Shape(CurLoop l) => l.IsCircle ? Loop.Circle(l.Circle.Center, l.Circle.Radius) : Loop.Of(l.Segs.Select(o => new Seg(o.Start, o.End, o.Sweep)));

        ISketch Begin(IFeature sketchFeature)
        {
            _doc.ClearSelection2(true);
            sketchFeature.Select2(false, 0);
            _doc.EditSketch();
            _doc.ClearSelection2(true);
            var sketch = (ISketch)sketchFeature.GetSpecificFeature2();
            _geo.UseSketchPlane(sketch);
            return sketch;
        }

        /// <summary>Out of the sketch without rebuilding: on a board with a feature per copper item, a rebuild after
        /// each sketch rebuilds everything after it (5 s a pad on 700 pads). The caller rebuilds once at the end.</summary>
        void End()
        {
            _doc.ClearSelection2(true);
            _doc.SketchManager.InsertSketch(false);
            _geo.UseModelPlane();
        }
    }

    internal static class LoopListExt
    {
        public static bool SameAs(this List<Loop> a, List<Loop> b) => b != null && Geo.SameLoops(a, b);
    }
}
