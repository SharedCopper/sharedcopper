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
    /// Sketches and bodies in a part, in IDX's frame. The board's frame is the part's model frame: X right, Y up,
    /// z = 0 at the board's bottom face (mm in IDX, metres in SolidWorks). Sketches go on the reference plane whose
    /// normal is model +Z, found by its transform, not its name: templates differ (one of this machine's has Top,
    /// not Front, as the XY plane).
    /// </summary>
    internal sealed class SwGeometry
    {
        readonly IModelDoc2 _doc;
        IFeature _plane;
        double[] _ex, _ey;

        public SwGeometry(IModelDoc2 doc) { _doc = doc; }

        public IModelDoc2 Doc => _doc;

        void FindPlane()
        {
            if (_plane != null) return;
            var seen = "";
            for (var f = (IFeature)_doc.FirstFeature(); f != null; f = (IFeature)f.GetNextFeature())
            {
                if (f.GetTypeName2() != "RefPlane") continue;
                var t = (double[])((MathTransform)((IRefPlane)f.GetSpecificFeature2()).Transform).ArrayData;
                // Rows of the rotation are the plane's x, y and normal axes in model space; the plane through the origin
                if (Math.Abs(t[8] - 1) < 1e-9 && Math.Abs(t[11]) < 1e-12)
                {
                    _plane = f;
                    _ex = new[] { t[0], t[1], t[2] };
                    _ey = new[] { t[3], t[4], t[5] };
                    return;
                }
                seen += $" {f.Name}";
            }
            throw new InvalidOperationException("the part has no reference plane with normal +Z through the origin:" + seen);
        }

        double Sx(Pt p) => (p.X * _ex[0] + p.Y * _ex[1]) / 1000;
        double Sy(Pt p) => (p.X * _ey[0] + p.Y * _ey[1]) / 1000;
        /// <summary>Whether the sketch's axes are mirrored against model X, Y (then an arc's sense flips).</summary>
        int Sense => _ex[0] * _ey[1] - _ex[1] * _ey[0] < 0 ? -1 : 1;

        /// <summary>A new sketch on the XY plane holding closed loops. Returns its feature; @ids gets each loop's sketch
        /// entities (SketchEdit.SegId), in order.</summary>
        public IFeature Sketch(string name, IEnumerable<Loop> loops, bool joinCorners, List<List<string>> ids = null)
        {
            FindPlane();
            _doc.ClearSelection2(true);
            _plane.Select2(false, 0);
            var skm = _doc.SketchManager;
            skm.InsertSketch(true);
            var sketch = (IFeature)skm.ActiveSketch;
            foreach (var l in loops)
            {
                var made = DrawLoop(l, joinCorners);
                ids?.Add(made.Select(SketchEdit.SegId).ToList());
            }
            skm.InsertSketch(true);
            if (name != null) sketch.Name = UniqueName(name);
            return sketch;
        }

        /// <summary>Replace a sketch's geometry with these loops (the sketch and the features on it keep their ids, but
        /// every edge is new: mates on them break). Kept for the tests' "a person redraws it"; updates go through SketchEdit.</summary>
        public void Redraw(IFeature sketchFeature, IEnumerable<Loop> loops, bool joinCorners)
        {
            _doc.ClearSelection2(true);
            sketchFeature.Select2(false, 0);
            _doc.EditSketch();
            var sketch = (ISketch)sketchFeature.GetSpecificFeature2();
            var segs = (object[])sketch.GetSketchSegments() ?? new object[0];
            _doc.ClearSelection2(true);
            foreach (ISketchSegment s in segs) s.Select4(true, null);
            if (segs.Length > 0) _doc.EditDelete();
            UseSketchPlane(sketch);
            try { Draw(_doc.SketchManager, loops, joinCorners); }
            finally { UseModelPlane(); }
            _doc.SketchManager.InsertSketch(true);
        }

        double[] _modelEx, _modelEy;

        /// <summary>Draw in a sketch's own axes (a sketch being edited may sit on another plane) until UseModelPlane.</summary>
        public void UseSketchPlane(ISketch sketch)
        {
            FindPlane();
            if (_modelEx == null) (_modelEx, _modelEy) = (_ex, _ey);
            var m = (double[])((MathTransform)((MathTransform)sketch.ModelToSketchTransform).Inverse()).ArrayData;
            if (Math.Abs(Math.Abs(m[8]) - 1) > 1e-9) throw new InvalidOperationException("the sketch isn't parallel to the board");
            _ex = new[] { m[0], m[1], m[2] };
            _ey = new[] { m[3], m[4], m[5] };
        }

        public void UseModelPlane()
        {
            if (_modelEx != null) (_ex, _ey) = (_modelEx, _modelEy);
        }

        void Draw(SketchManager skm, IEnumerable<Loop> loops, bool joinCorners)
        {
            foreach (var l in loops) DrawLoop(l, joinCorners);
        }

        /// <summary>One closed loop in the sketch being edited; returns its segments.</summary>
        public List<ISketchSegment> DrawLoop(Loop l, bool joinCorners)
        {
            var made = new List<ISketchSegment>();
            if (l.IsCircle)
            {
                made.Add(Adding(skm => skm.CreateCircleByRadius(Sx(l.Center), Sy(l.Center), 0, l.Radius / 1000)));
                return made;
            }
            foreach (var s in l.Segs) made.Add(DrawSeg(s));
            if (joinCorners) Join(made, l);
            return made;
        }

        /// <summary>One line or arc in the sketch being edited.</summary>
        public ISketchSegment DrawSeg(Seg s)
        {
            var seg = Adding(skm =>
            {
                if (s.Sweep == 0) return skm.CreateLine(Sx(s.A), Sy(s.A), 0, Sx(s.B), Sy(s.B), 0);
                var c = Geo.ArcCentre(s);
                return skm.CreateArc(Sx(c), Sy(c), 0, Sx(s.A), Sy(s.A), 0, Sx(s.B), Sy(s.B), 0, (short)(Math.Sign(s.Sweep) * Sense));
            });
            return seg ?? throw new InvalidOperationException($"SolidWorks refused a sketch edge {s.A} -> {s.B}");
        }

        ISketchSegment Adding(Func<SketchManager, SketchSegment> make)
        {
            var skm = _doc.SketchManager;
            var add = skm.AddToDB;
            var show = skm.DisplayWhenAdded;
            skm.AddToDB = true; // no snapping, no inferred relations
            skm.DisplayWhenAdded = false;
            try { return make(skm); }
            finally
            {
                skm.AddToDB = add;
                skm.DisplayWhenAdded = show;
            }
        }

        /// <summary>Merge each corner's two end points (a coincident relation), so that dragging a corner keeps the outline closed.</summary>
        void Join(List<ISketchSegment> segs, Loop l)
        {
            for (var i = 0; i < segs.Count; i++)
            {
                var j = (i + 1) % segs.Count;
                var v = l.Segs[i].B;
                var a = Nearest(segs[i], v);
                var b = Nearest(segs[j], v);
                if (a == null || b == null) continue;
                _doc.ClearSelection2(true);
                a.Select4(false, null);
                b.Select4(true, null);
                _doc.SketchAddConstraints("sgCOINCIDENT");
            }
            _doc.ClearSelection2(true);
        }

        ISketchPoint Nearest(ISketchSegment seg, Pt v)
        {
            ISketchPoint p1, p2;
            if (seg is ISketchLine line) { p1 = (ISketchPoint)line.GetStartPoint2(); p2 = (ISketchPoint)line.GetEndPoint2(); }
            else if (seg is ISketchArc arc) { p1 = (ISketchPoint)arc.GetStartPoint2(); p2 = (ISketchPoint)arc.GetEndPoint2(); }
            else return null;
            double D(ISketchPoint p) => Math.Pow(p.X - Sx(v), 2) + Math.Pow(p.Y - Sy(v), 2);
            return D(p1) <= D(p2) ? p1 : p2;
        }

        /// <summary>A sketch's closed loops in model coordinates (mm). Construction geometry, points and text are skipped.</summary>
        public static List<Loop> Loops(ISketch sketch, List<string> warnings = null)
        {
            var m = (double[])((MathTransform)((MathTransform)sketch.ModelToSketchTransform).Inverse()).ArrayData;
            var s = m.Length > 12 && m[12] != 0 ? m[12] : 1;
            Pt Model(ISketchPoint p) => new Pt(
                (p.X * m[0] + p.Y * m[3] + p.Z * m[6]) * s * 1000 + m[9] * 1000,
                (p.X * m[1] + p.Y * m[4] + p.Z * m[7]) * s * 1000 + m[10] * 1000);
            var sense = m[0] * m[4] - m[1] * m[3] < 0 ? -1 : 1;
            var segs = new List<Seg>();
            var circles = new List<Loop>();
            foreach (ISketchSegment seg in (object[])sketch.GetSketchSegments() ?? new object[0])
            {
                if (seg.ConstructionGeometry) continue;
                switch ((swSketchSegments_e)seg.GetType())
                {
                    case swSketchSegments_e.swSketchLINE:
                    {
                        var l = (ISketchLine)seg;
                        segs.Add(new Seg(Model((ISketchPoint)l.GetStartPoint2()), Model((ISketchPoint)l.GetEndPoint2())));
                        break;
                    }
                    case swSketchSegments_e.swSketchARC:
                    {
                        var a = (ISketchArc)seg;
                        var c = (ISketchPoint)a.GetCenterPoint2();
                        if (a.IsCircle() == 1)
                        {
                            circles.Add(Loop.Circle(Model(c), a.GetRadius() * 1000));
                            break;
                        }
                        var p0 = (ISketchPoint)a.GetStartPoint2();
                        var p1 = (ISketchPoint)a.GetEndPoint2();
                        var dir = a.GetRotationDir();
                        var a0 = Math.Atan2(p0.Y - c.Y, p0.X - c.X);
                        var a1 = Math.Atan2(p1.Y - c.Y, p1.X - c.X);
                        var sweep = a1 - a0;
                        if (dir > 0) { while (sweep <= 0) sweep += 2 * Math.PI; }
                        else { while (sweep >= 0) sweep -= 2 * Math.PI; }
                        segs.Add(new Seg(Model(p0), Model(p1), sweep * 180 / Math.PI * sense));
                        break;
                    }
                    default:
                        warnings?.Add($"skipped a {(swSketchSegments_e)seg.GetType()} in {((IFeature)sketch).Name}: only lines and arcs sync");
                        break;
                }
            }
            return circles.Concat(Geo.Chain(segs)).ToList();
        }

        /// <summary>
        /// A solid from a sketch, from z = lower to z = upper (mm), not merged with the part's other bodies.
        /// </summary>
        public IFeature Extrude(IFeature sketch, double lower, double upper, string name)
        {
            _doc.ClearSelection2(true);
            sketch.Select2(false, 0);
            var depth = Math.Max(upper - lower, 1e-3);
            var start = Math.Abs(lower) < 1e-9 ? (int)swStartConditions_e.swStartSketchPlane : (int)swStartConditions_e.swStartOffset;
            var f = _doc.FeatureManager.FeatureExtrusion3(true, false, false,
                (int)swEndConditions_e.swEndCondBlind, 0, depth / 1000, 0,
                false, false, false, false, 0, 0, false, false, false, false,
                false, true, true, start, Math.Abs(lower) / 1000, lower < 0);
            if (f == null) throw new InvalidOperationException($"SolidWorks couldn't extrude {name}");
            f.Name = UniqueName(name);
            _doc.ClearSelection2(true);
            return f;
        }

        /// <summary>A cut through everything, both ways, from a sketch (drilled holes).</summary>
        public IFeature CutThrough(IFeature sketch, string name, string after = null)
        {
            _doc.ClearSelection2(true);
            sketch.Select2(false, 0);
            var f = _doc.FeatureManager.FeatureCut4(false, false, false,
                (int)swEndConditions_e.swEndCondThroughAll, (int)swEndConditions_e.swEndCondThroughAll, 0, 0,
                false, false, false, false, 0, 0, false, false, false, false,
                false, true, true, false, false, false,
                (int)swStartConditions_e.swStartSketchPlane, 0, false, false);
            if (f == null) throw new InvalidOperationException($"SolidWorks couldn't cut {name}");
            f.Name = UniqueName(name);
            _doc.ClearSelection2(true);
            // Right after the body it cuts, so that it never cuts bodies made before it (copper, keepouts)
            if (after != null) _doc.Extension.ReorderFeature(f.Name, after, (int)swMoveLocation_e.swMoveAfter);
            return f;
        }

        public static void Color(IFeature f, double r, double g, double b, double transparency = 0)
        {
            f.SetMaterialPropertyValues2(new[] { r, g, b, 1, 1, 0.5, 0.3, transparency, 0 }, (int)swInConfigurationOpts_e.swAllConfiguration, null);
        }

        public string UniqueName(string name)
        {
            name = name.Replace("@", "_").Replace("/", "_").Replace("\\", "_").Replace(":", "_").Replace("\"", "_");
            if (_names == null)
            {
                // (Read once: walking the tree for each new feature is most of an import)
                _names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                for (var f = (IFeature)_doc.FirstFeature(); f != null; f = (IFeature)f.GetNextFeature())
                {
                    _names.Add(f.Name);
                    for (var sub = (IFeature)f.GetFirstSubFeature(); sub != null; sub = (IFeature)sub.GetNextSubFeature()) _names.Add(sub.Name);
                }
            }
            var n = name;
            for (var i = 2; !_names.Add(n); i++) n = $"{name} ({i})";
            return n;
        }

        HashSet<string> _names;

        /// <summary>Every feature by its id (IFeature.GetID).</summary>
        public Dictionary<int, IFeature> Features()
        {
            var d = new Dictionary<int, IFeature>();
            for (var f = (IFeature)_doc.FirstFeature(); f != null; f = (IFeature)f.GetNextFeature()) d[f.GetID()] = f;
            return d;
        }

        /// <summary>
        /// The feature with @id, found by @name first (a board has a feature per copper item: walking them all for
        /// each one is slow), else by walking the tree (renamed by hand). Null if it's gone.
        /// </summary>
        public IFeature Feature(int id, string name)
        {
            if (id == 0) return null;
            if (!string.IsNullOrEmpty(name) && _doc is IPartDoc part && part.FeatureByName(name) is IFeature f && f.GetID() == id) return f;
            return Features().TryGetValue(id, out var g) ? g : null;
        }

        public static ISketch SketchOf(IFeature f)
        {
            if (f.GetTypeName2() == "ProfileFeature") return (ISketch)f.GetSpecificFeature2();
            for (var sub = (IFeature)f.GetFirstSubFeature(); sub != null; sub = (IFeature)sub.GetNextSubFeature())
                if (sub.GetTypeName2() == "ProfileFeature") return (ISketch)sub.GetSpecificFeature2();
            return null;
        }

        public static IFeature SketchFeatureOf(IFeature f)
        {
            for (var sub = (IFeature)f.GetFirstSubFeature(); sub != null; sub = (IFeature)sub.GetNextSubFeature())
                if (sub.GetTypeName2() == "ProfileFeature") return sub;
            return null;
        }

        /// <summary>Delete a feature and the sketch it absorbed.</summary>
        public void Delete(IFeature f)
        {
            _doc.ClearSelection2(true);
            f.Select2(false, 0);
            _doc.Extension.DeleteSelection2((int)swDeleteSelectionOptions_e.swDelete_Absorbed);
            _doc.ClearSelection2(true);
        }
    }
}
