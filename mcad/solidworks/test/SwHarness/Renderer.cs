using System;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;

namespace SharedCopper.SolidWorks.Harness
{
    /// <summary>Pictures and exports from a hidden SolidWorks (no window is shown).</summary>
    internal static class Renderer
    {
        public static void SaveAs(IModelDoc2 doc, string path)
        {
            int err = 0, warn = 0;
            if (!doc.Extension.SaveAs3(System.IO.Path.GetFullPath(path), (int)swSaveAsVersion_e.swSaveAsCurrentVersion,
                    (int)swSaveAsOptions_e.swSaveAsOptions_Silent | (int)swSaveAsOptions_e.swSaveAsOptions_Copy, null, null, ref err, ref warn))
                throw new InvalidOperationException($"couldn't save {path}: error {err}, warning {warn}");
        }

        /// <summary>
        /// A PNG of the document. The board's frame is the model's (X right, Y up, Z out of the top face), so the
        /// board's top is the model's front view and its bottom the back view (mirrored left to right, as seen from
        /// below); "iso" looks down on the top from the front right.
        /// </summary>
        public static void Png(ISldWorks sw, IModelDoc2 doc, string path, string view)
        {
            int err = 0;
            sw.ActivateDoc3(doc.GetTitle(), false, (int)swRebuildOnActivation_e.swDontRebuildActiveDoc, ref err);
            var math = (IMathUtility)sw.GetMathUtility();
            var mv = (IModelView)doc.ActiveView;
            double[] r;
            switch (view)
            {
                case "top": r = new double[] { 1, 0, 0, 0, 1, 0, 0, 0, 1 }; break;
                // From below, about Y: X mirrored, Y kept
                case "bottom": r = new double[] { -1, 0, 0, 0, 1, 0, 0, 0, -1 }; break;
                case "bottom-iso": r = Rot(new double[] { -1, 0, 0, 0, 1, 0, 0, 0, -1 }, Rz(30), Rx(-55)); break;
                default: r = Rot(Rz(-30), Rx(-55)); break;
            }
            if (mv != null)
            {
                mv.Orientation3 = (MathTransform)math.CreateTransform(new[] { r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], 0, 0, 0, 1, 0, 0, 0 });
                doc.ViewZoomtofit2();
                doc.GraphicsRedraw2();
            }
            SaveAs(doc, path);
        }

        // View rotations as SolidWorks wants them: rows are where the model's axes go on screen (row vectors)
        static double[] Rz(double deg)
        {
            var t = deg * Math.PI / 180;
            return new[] { Math.Cos(t), Math.Sin(t), 0, -Math.Sin(t), Math.Cos(t), 0, 0, 0, 1 };
        }

        static double[] Rx(double deg)
        {
            var t = deg * Math.PI / 180;
            return new[] { 1, 0, 0, 0, Math.Cos(t), Math.Sin(t), 0, -Math.Sin(t), Math.Cos(t) };
        }

        /// <summary>Row-vector composition, applied left to right: p · Ra · Rb ...</summary>
        static double[] Rot(params double[][] ms)
        {
            var r = new double[] { 1, 0, 0, 0, 1, 0, 0, 0, 1 };
            for (var k = ms.Length - 1; k >= 0; k--)
            {
                var m = ms[k];
                var n = new double[9];
                for (var i = 0; i < 3; i++)
                    for (var j = 0; j < 3; j++)
                        for (var q = 0; q < 3; q++) n[i * 3 + j] += m[i * 3 + q] * r[q * 3 + j];
                r = n;
            }
            return r;
        }
    }
}
