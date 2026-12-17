using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using SharedCopper.SolidWorks.Idx;
using SolidWorks.Interop.sldworks;
using Loop = SharedCopper.SolidWorks.Idx.Loop;

namespace SharedCopper.SolidWorks.Sync
{
    /// <summary>
    /// Bodies without sketches, made by SolidWorks' modeler and put in a part as one feature each: what SolidWorks shows
    /// but nobody edits there (read-only copper, package outlines). A pad takes about 2 ms this way; a sketch and an
    /// extrude take 50 to 100 times that, and more with each feature the part already has.
    /// </summary>
    internal sealed class SwBodies
    {
        readonly IModeler _modeler;
        readonly IMathUtility _math;

        public SwBodies(ISldWorks sw)
        {
            _modeler = (IModeler)sw.GetModeler();
            _math = (IMathUtility)sw.GetMathUtility();
        }

        /// <summary>A flat sheet: the region at height @z (mm). Null when SolidWorks can't make it (an outline that crosses itself).</summary>
        public IBody2 Sheet(Region r, double z)
        {
            z /= 1000;
            var plane = (ISurface)_modeler.CreatePlanarSurface2(new[] { 0, 0, z }, new[] { 0.0, 0, 1 }, new[] { 1.0, 0, 0 });
            var curves = new List<object>();
            foreach (var l in new[] { r.Outer }.Concat(r.Holes))
            {
                // A null between loops
                if (curves.Count > 0) curves.Add(null);
                foreach (var s in Edges(l)) curves.Add(Curve(s, z));
            }
            // (Wrapped: a null in a plain object[] fails with RPC_E_SERVERFAULT)
            return plane.CreateTrimmedSheet4(curves.Select(c => new DispatchWrapper(c)).ToArray(), true) as IBody2;
        }

        /// <summary>A solid: the region from z = 0 up to @height (mm).</summary>
        public IBody2 Solid(Region r, double height)
        {
            var sheet = Sheet(r, 0);
            return sheet == null ? null : _modeler.CreateExtrudedBody((Body2)sheet, (MathVector)_math.CreateVector(new[] { 0.0, 0, 1 }), height / 1000) as IBody2;
        }

        static IEnumerable<Seg> Edges(Loop l)
        {
            if (!l.IsCircle) return l.Segs.Where(s => s.Sweep != 0 || !Pt.Near(s.A, s.B, 1e-6));
            Pt a = new Pt(l.Center.X - l.Radius, l.Center.Y), b = new Pt(l.Center.X + l.Radius, l.Center.Y);
            return new[] { new Seg(a, b, 180), new Seg(b, a, 180) };
        }

        ICurve Curve(Seg s, double z)
        {
            double ax = s.A.X / 1000, ay = s.A.Y / 1000, bx = s.B.X / 1000, by = s.B.Y / 1000;
            ICurve c;
            if (s.Sweep == 0)
            {
                double dx = bx - ax, dy = by - ay, len = Math.Sqrt(dx * dx + dy * dy);
                c = (ICurve)_modeler.CreateLine(new[] { ax, ay, z }, new[] { dx / len, dy / len, 0 });
            }
            else
            {
                var o = Geo.ArcCentre(s);
                var radius = Math.Sqrt(Math.Pow(s.A.X - o.X, 2) + Math.Pow(s.A.Y - o.Y, 2)) / 1000;
                c = (ICurve)_modeler.CreateArc(new[] { o.X / 1000, o.Y / 1000, z }, new[] { 0.0, 0, Math.Sign(s.Sweep) }, radius, new[] { ax, ay, z }, new[] { bx, by, z });
            }
            return (ICurve)c.CreateTrimmedCurve2(ax, ay, z, bx, by, z);
        }

        /// <summary>The body as a feature of @doc (which needn't be the active document).</summary>
        public static IFeature Insert(IModelDoc2 doc, IBody2 body) => ((IPartDoc)doc).CreateFeatureFromBody3(body, false, 0) as IFeature;

        /// <summary>Features deleted together, by id.</summary>
        public static void Delete(IModelDoc2 doc, IEnumerable<int> ids)
        {
            doc.ClearSelection2(true);
            var any = false;
            foreach (var id in ids.Where(i => i != 0))
                if (((IPartDoc)doc).FeatureById(id) is IFeature f) any |= f.Select2(true, 0);
            if (any) doc.Extension.DeleteSelection2((int)global::SolidWorks.Interop.swconst.swDeleteSelectionOptions_e.swDelete_Absorbed);
            doc.ClearSelection2(true);
        }
    }
}
