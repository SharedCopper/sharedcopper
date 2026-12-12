// SPDX-License-Identifier: AGPL-3.0-or-later
//
// SOLIDWORKS modelling the backend needs: new documents, sketches of IDX loops on the Top Plane, extrusions, and
// reading a body's top face back as regions. Coordinates follow SwFrame: a Top Plane sketch's (x, y) is IDX's
// (x, y), in metres.

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using SharedCopper.Mcad;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;
using Loop = SharedCopper.Mcad.Loop;

namespace SharedCopper.SolidWorks;

public sealed class SwException(string message) : Exception(message);

public static class SwModel
{
    /// <summary>A new document from the user's default template of its kind, made the active one (sketching works on
    /// the active document only). The add-in's SOLIDWORKS is the user's; the check's runs on a hidden desktop.</summary>
    public static IModelDoc2 New(ISldWorks sw, swDocumentTypes_e type)
    {
        var pref = type == swDocumentTypes_e.swDocPART ? swUserPreferenceStringValue_e.swDefaultTemplatePart : swUserPreferenceStringValue_e.swDefaultTemplateAssembly;
        string template = sw.GetUserPreferenceStringValue((int)pref);
        if (string.IsNullOrEmpty(template) || !File.Exists(template))
            throw new SwException($"no default {(type == swDocumentTypes_e.swDocPART ? "part" : "assembly")} template (Tools > Options > Default Templates): '{template}'");
        return sw.NewDocument(template, 0, 0, 0) as IModelDoc2 ?? throw new SwException($"SOLIDWORKS refused a new document from {template}");
    }

    /// <summary>Make @p doc the active document (sketch and feature calls act on it).</summary>
    public static IModelDoc2 Activate(ISldWorks sw, IModelDoc2 doc)
    {
        int err = 0;
        if (sw.ActiveDoc is IModelDoc2 active && ReferenceEquals(active, doc)) return doc;
        _ = sw.ActivateDoc3(doc.GetTitle(), false, (int)swRebuildOnActivation_e.swDontRebuildActiveDoc, ref err);
        // swDocNeedsRebuildWarning is only a warning: the caller rebuilds
        if (err != 0 && err != (int)swActivateDocError_e.swDocNeedsRebuildWarning) throw new SwException($"can't activate {doc.GetTitle()} (error {err})");
        return doc;
    }

    public static void SaveAs(IModelDoc2 doc, string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        int err = 0, warn = 0;
        if (!doc.Extension.SaveAs3(path, (int)swSaveAsVersion_e.swSaveAsCurrentVersion, (int)swSaveAsOptions_e.swSaveAsOptions_Silent, null, null, ref err, ref warn))
            throw new SwException($"saving {path} failed (error {err}, warning {warn})");
    }

    public static void Save(IModelDoc2 doc)
    {
        int err = 0, warn = 0;
        if (!doc.Save3((int)swSaveAsOptions_e.swSaveAsOptions_Silent, ref err, ref warn))
            throw new SwException($"saving {doc.GetPathName()} failed (error {err}, warning {warn})");
    }

    /// <summary>An open document by path, opening it (silently) if it isn't.</summary>
    public static IModelDoc2 Open(ISldWorks sw, string path)
    {
        if (sw.GetOpenDocumentByName(path) is IModelDoc2 open) return open;
        var type = Path.GetExtension(path).Equals(".sldasm", StringComparison.OrdinalIgnoreCase) ? swDocumentTypes_e.swDocASSEMBLY : swDocumentTypes_e.swDocPART;
        int err = 0, warn = 0;
        return sw.OpenDoc6(path, (int)type, (int)swOpenDocOptions_e.swOpenDocOptions_Silent, "", ref err, ref warn) as IModelDoc2
            ?? throw new SwException($"opening {path} failed (error {err}, warning {warn})");
    }

    public static IEnumerable<IFeature> Features(IModelDoc2 doc)
    {
        for (var f = doc.FirstFeature() as IFeature; f != null; f = f.GetNextFeature() as IFeature) yield return f;
    }

    /// <summary>The Top Plane: the second of the template's three reference planes, whatever the language calls it.</summary>
    public static IFeature TopPlane(IModelDoc2 doc) =>
        Features(doc).Where(f => f.GetTypeName2() == "RefPlane").Skip(1).FirstOrDefault() ?? throw new SwException("the part has no Top Plane");

    /// <summary>A new sketch on the Top Plane holding @p loops, named @p name.</summary>
    public static IFeature Sketch(IModelDoc2 doc, string name, IEnumerable<Loop> loops)
    {
        doc.ClearSelection2(true);
        if (!TopPlane(doc).Select2(false, 0)) throw new SwException("can't select the Top Plane");
        var sm = doc.SketchManager;
        sm.InsertSketch(true);
        var sketch = sm.ActiveSketch ?? throw new SwException("no sketch opened");
        Draw(sm, loops);
        var feature = (IFeature)sketch;
        sm.InsertSketch(true);
        feature.Name = name;
        return feature;
    }

    /// <summary>Draw @p loops into the active sketch without snapping to what's there.</summary>
    public static void Draw(ISketchManager sm, IEnumerable<Loop> loops)
    {
        bool db = sm.AddToDB, show = sm.DisplayWhenAdded;
        sm.AddToDB = true;
        sm.DisplayWhenAdded = false;
        try
        {
            foreach (var loop in loops)
            {
                if (loop.IsCircle)
                {
                    var c = loop.CircleCentre!.Value;
                    _ = sm.CreateCircleByRadius(c.X * SwFrame.M, c.Y * SwFrame.M, 0, loop.CircleRadius * SwFrame.M) ?? throw new SwException($"can't draw {loop}");
                    continue;
                }
                foreach (var s in loop.Segs)
                {
                    object? made = s.Sweep == 0
                        ? sm.CreateLine(s.A.X * SwFrame.M, s.A.Y * SwFrame.M, 0, s.B.X * SwFrame.M, s.B.Y * SwFrame.M, 0)
                        : sm.CreateArc(s.Centre.X * SwFrame.M, s.Centre.Y * SwFrame.M, 0, s.A.X * SwFrame.M, s.A.Y * SwFrame.M, 0, s.B.X * SwFrame.M, s.B.Y * SwFrame.M, 0, (short)(s.Sweep > 0 ? 1 : -1));
                    if (made == null) throw new SwException($"can't draw {s} of {loop}");
                }
            }
        }
        finally
        {
            sm.AddToDB = db;
            sm.DisplayWhenAdded = show;
        }
    }

    /// <summary>Replace what @p sketch holds with @p loops (its feature keeps its place in the tree).</summary>
    public static void Redraw(IModelDoc2 doc, IFeature sketch, IEnumerable<Loop> loops)
    {
        doc.ClearSelection2(true);
        if (!sketch.Select2(false, 0)) throw new SwException($"can't select {sketch.Name}");
        doc.EditSketch();
        var sk = doc.SketchManager.ActiveSketch ?? throw new SwException($"can't edit {sketch.Name}");
        doc.ClearSelection2(true);
        if (sk.GetSketchSegments() is object[] segs && segs.Length > 0)
        {
            foreach (ISketchSegment s in segs) s.Select4(true, null);
            doc.EditDelete();
        }
        Draw(doc.SketchManager, loops);
        doc.SketchManager.InsertSketch(true);
    }

    /// <summary>Extrude the sketch @p sketch up (+z) by @p depth mm as a new body or merged into the one there.</summary>
    public static IFeature Extrude(IModelDoc2 doc, IFeature sketch, double depth, string name)
    {
        doc.ClearSelection2(true);
        if (!sketch.Select2(false, 0)) throw new SwException($"can't select {sketch.Name}");
        var f = doc.FeatureManager.FeatureExtrusion3(true, false, false, (int)swEndConditions_e.swEndCondBlind, 0, depth * SwFrame.M, 0, false, false, false, false, 0, 0, false, false, false, false, true, true, true, (int)swStartConditions_e.swStartSketchPlane, 0, false)
            ?? throw new SwException($"extruding {sketch.Name} failed");
        f.Name = name;
        doc.ClearSelection2(true);
        return f;
    }

    public static double Depth(IFeature extrusion) => ((IExtrudeFeatureData2)extrusion.GetDefinition()).GetDepth(true) / SwFrame.M;

    public static void SetDepth(IModelDoc2 doc, IFeature extrusion, double depth)
    {
        var def = (IExtrudeFeatureData2)extrusion.GetDefinition();
        def.SetDepth(true, depth * SwFrame.M);
        if (!extrusion.ModifyDefinition(def, doc, null)) throw new SwException($"can't set {extrusion.Name}'s depth");
    }

    public static IEnumerable<IBody2> Solids(IPartDoc part) =>
        (part.GetBodies2((int)swBodyType_e.swSolidBody, true) as object[] ?? Array.Empty<object>()).Cast<IBody2>();

    /// <summary>A part's solid bodies seen from above (IDX frame, mm): each body's top face as a region, and the
    /// part's thickness (top face to bottom face). Throws on a body with no flat top facing up.</summary>
    public static (List<Region> Regions, double Lower, double Upper) TopFaces(IPartDoc part)
    {
        var regions = new List<Region>();
        double lower = double.PositiveInfinity, upper = double.NegativeInfinity;
        foreach (var body in Solids(part))
        {
            IFace2? top = null;
            double topZ = double.NegativeInfinity;
            foreach (IFace2 f in body.GetFaces() as object[] ?? Array.Empty<object>())
            {
                var surf = (ISurface)f.GetSurface();
                if (!surf.IsPlane()) continue;
                var n = (double[])f.Normal;
                var p = (double[])surf.PlaneParams;
                double z = SwFrame.FromSw(new[] { p[3], p[4], p[5] }).Z;
                if (Math.Abs(n[1] + 1) < 1e-9) lower = Math.Min(lower, z);
                if (Math.Abs(n[1] - 1) > 1e-9) continue;
                upper = Math.Max(upper, z);
                if (z > topZ)
                {
                    topZ = z;
                    top = f;
                }
            }
            if (top == null) throw new SwException("a board body has no flat top face");
            Loop? outer = null;
            var holes = new List<Loop>();
            foreach (ILoop2 l in top.GetLoops() as object[] ?? Array.Empty<object>())
            {
                var loop = LoopOf(l);
                if (l.IsOuter()) outer = loop;
                else holes.Add(loop);
            }
            if (outer == null) throw new SwException("a board body's top face has no outer edge");
            regions.Add(new Region(outer.Oriented(true), holes.Select(h => h.Oriented(false)).ToList()));
        }
        return (regions, lower, upper);
    }

    /// <summary>A face loop as an IDX loop (lines and arcs; a lone circular edge is a circle).</summary>
    public static Loop LoopOf(ILoop2 loop)
    {
        var segs = new List<Seg>();
        var edges = (loop.GetEdges() as object[] ?? Array.Empty<object>()).Cast<IEdge>().ToList();
        foreach (var e in edges)
        {
            var curve = (ICurve)e.GetCurve();
            var cp = e.GetCurveParams3();
            var a = Pt2((double[])cp.StartPoint);
            var b = Pt2((double[])cp.EndPoint);
            if (curve.IsCircle())
            {
                var c = (double[])curve.CircleParams;
                if (edges.Count == 1 && a.Near(b, 1e-6)) return Loop.Circle(Pt2(new[] { c[0], c[1], c[2] }), c[6] / SwFrame.M);
                segs.Add(new Seg(a, b, Geo.SweepThrough(a, Pt2(MidPoint(e, c, (double[])cp.StartPoint, (double[])cp.EndPoint)), b)));
            }
            else if (curve.IsLine()) segs.Add(new Seg(a, b, 0));
            else throw new SwException("an edge of the board outline is neither a line nor an arc (splines can't go to IDX yet)");
        }
        var loops = Geo.Chain(segs);
        if (loops.Count != 1) throw new SwException($"a face loop of {edges.Count} edges doesn't close");
        return loops[0];
    }

    /// <summary>A point inside an arc edge: of the two points of its circle halfway (by angle) between its ends,
    /// the one on the edge. (A curve's parameters aren't the edge's, so the middle of the edge's range isn't one.)</summary>
    private static double[] MidPoint(IEdge e, double[] circle, double[] a, double[] b)
    {
        double[] c = { circle[0], circle[1], circle[2] }, axis = { circle[3], circle[4], circle[5] };
        double r = circle[6];
        double[] Sub(double[] p, double[] q) => new[] { p[0] - q[0], p[1] - q[1], p[2] - q[2] };
        double Len(double[] v) => Math.Sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
        double[] ca = Sub(a, c), cb = Sub(b, c);
        double[] dir = { ca[0] + cb[0], ca[1] + cb[1], ca[2] + cb[2] };
        // Ends opposite each other: halfway is either way round, square to them in the circle's plane
        if (Len(dir) < 1e-9 * r) dir = new[] { axis[1] * ca[2] - axis[2] * ca[1], axis[2] * ca[0] - axis[0] * ca[2], axis[0] * ca[1] - axis[1] * ca[0] };
        double k = r / Len(dir);
        double[] best = Array.Empty<double>();
        double bestGap = double.PositiveInfinity;
        foreach (var sign in new[] { 1.0, -1.0 })
        {
            var p = new[] { c[0] + sign * k * dir[0], c[1] + sign * k * dir[1], c[2] + sign * k * dir[2] };
            var q = (double[])e.GetClosestPointOn(p[0], p[1], p[2]);
            double gap = Len(Sub(p, q));
            if (gap < bestGap)
            {
                bestGap = gap;
                best = p;
            }
        }
        // SOLIDWORKS's own tolerance is about 1e-8 m: a point a micrometre off isn't on the edge
        if (bestGap > 1e-6) throw new SwException($"can't find a point on an arc edge (nearest {bestGap * 1e3:G3} mm off)");
        return best;
    }

    private static Pt Pt2(double[] p)
    {
        var (x, y, _) = SwFrame.FromSw(p);
        return new Pt(x, y);
    }
}
