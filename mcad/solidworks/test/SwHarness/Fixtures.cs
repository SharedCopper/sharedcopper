using System;
using System.IO;
using System.Linq;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;

namespace SharedCopper.SolidWorks.Harness
{
    /// <summary>Test geometry built in SolidWorks.</summary>
    internal static class Fixtures
    {
        /// <summary>
        /// The bottom-side check's part: an L, 4 x 3 mm and 1 mm tall, centred on
        /// the origin, with a 2 mm tab at the tip of its foot (+X, -Y). It is
        /// chiral, so a wrong mirror or rotation shows. Model axes as KiCad wants
        /// them: X right, Y up, Z out of the board.
        /// </summary>
        public static readonly double[][] LOutline =
        {
            new[] { -2.0, -1.5 }, new[] { 2.0, -1.5 }, new[] { 2.0, -0.5 },
            new[] { -1.0, -0.5 }, new[] { -1.0, 1.5 }, new[] { -2.0, 1.5 },
        };
        public static readonly double[][] TabOutline =
        {
            new[] { 1.0, -1.5 }, new[] { 2.0, -1.5 }, new[] { 2.0, -0.5 }, new[] { 1.0, -0.5 },
        };

        public static void ChiralPart(ISldWorks sw, string stepPath, string partPath = null)
        {
            var template = sw.GetUserPreferenceStringValue((int)swUserPreferenceStringValue_e.swDefaultTemplatePart);
            var doc = (IModelDoc2)sw.NewDocument(template, 0, 0, 0)
                ?? throw new InvalidOperationException("could not create a part from " + template);
            try
            {
                // Documents are hidden (HiddenSolidWorks): a new one isn't active, and an untitled one can't be
                // activated by name, so save it first
                int e0 = 0, w0 = 0, a0 = 0;
                var first = partPath ?? Path.ChangeExtension(stepPath, ".SLDPRT");
                if (!doc.Extension.SaveAs3(Path.GetFullPath(first), (int)swSaveAsVersion_e.swSaveAsCurrentVersion, (int)swSaveAsOptions_e.swSaveAsOptions_Silent, null, null, ref e0, ref w0))
                    throw new InvalidOperationException($"part save failed: error {e0}");
                sw.ActivateDoc3(doc.GetTitle(), false, (int)swRebuildOnActivation_e.swDontRebuildActiveDoc, ref a0);
                Extrude(doc, LOutline, 1.0);
                Extrude(doc, TabOutline, 2.0);
                int err = 0, warn = 0;
                if (!doc.Extension.SaveAs3(Path.GetFullPath(stepPath), (int)swSaveAsVersion_e.swSaveAsCurrentVersion,
                        (int)swSaveAsOptions_e.swSaveAsOptions_Silent, null, null, ref err, ref warn))
                    throw new InvalidOperationException($"STEP export failed: error {err}, warning {warn}");
                doc.Save3((int)swSaveAsOptions_e.swSaveAsOptions_Silent, ref err, ref warn);
            }
            finally
            {
                sw.CloseDoc(doc.GetTitle());
            }
        }

        /// <summary>Extrude a closed polygon (model X, Y in mm) by depth (mm) along model +Z.</summary>
        private static void Extrude(IModelDoc2 doc, double[][] mm, double depth)
        {
            var (plane, ex, ey) = XyPlane(doc);
            plane.Select2(false, 0);
            var sketches = doc.SketchManager;
            sketches.InsertSketch(true);
            sketches.AddToDB = true; // no snapping or inferred relations
            // Sketch coordinates are the model point projected on the plane's axes.
            double Sx(double[] p) => (p[0] * ex[0] + p[1] * ex[1]) / 1000;
            double Sy(double[] p) => (p[0] * ey[0] + p[1] * ey[1]) / 1000;
            for (var i = 0; i < mm.Length; i++)
            {
                var a = mm[i];
                var b = mm[(i + 1) % mm.Length];
                sketches.CreateLine(Sx(a), Sy(a), 0, Sx(b), Sy(b), 0);
            }
            sketches.AddToDB = false;
            sketches.InsertSketch(true);
            var feature = doc.FeatureManager.FeatureExtrusion3(true, false, false,
                (int)swEndConditions_e.swEndCondBlind, 0, depth / 1000, 0,
                false, false, false, false, 0, 0, false, false, false, false,
                true, true, true, (int)swStartConditions_e.swStartSketchPlane, 0, false);
            if (feature == null) throw new InvalidOperationException("extrusion failed");
            doc.ClearSelection2(true);
        }

        /// <summary>
        /// The template plane whose normal is model +Z, with its sketch x and y axes
        /// in model space. Found by transform, not name: templates differ (this
        /// machine's default part template has Top, not Front, as the XY plane).
        /// </summary>
        private static (IFeature plane, double[] ex, double[] ey) XyPlane(IModelDoc2 doc)
        {
            var seen = "";
            for (var f = (IFeature)doc.FirstFeature(); f != null; f = (IFeature)f.GetNextFeature())
            {
                if (f.GetTypeName2() != "RefPlane") continue;
                var t = (double[])((MathTransform)((IRefPlane)f.GetSpecificFeature2()).Transform).ArrayData;
                // Rows of the rotation are the plane's x, y and normal axes in model space.
                if (Math.Abs(t[8] - 1) < 1e-9) return (f, new[] { t[0], t[1], t[2] }, new[] { t[3], t[4], t[5] });
                seen += $" {f.Name}=[{string.Join(",", t.Take(9).Select(v => Math.Round(v, 3)))}]";
            }
            throw new InvalidOperationException("no reference plane with normal +Z:" + seen);
        }
    }
}
