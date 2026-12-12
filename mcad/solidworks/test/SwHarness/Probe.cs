using System;
using System.IO;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;

namespace SharedCopper.SolidWorks.Harness
{
    /// <summary>Which ways of adding a component work with every document hidden (DocumentVisible false all session).</summary>
    internal static class Probe
    {
        public static int Run(string dir)
        {
            dir = Path.GetFullPath(dir);
            Directory.CreateDirectory(dir);
            using (var h = new HiddenSolidWorks())
            {
                var sw = h.Sw;
                foreach (var t in new[] { 1, 2 }) sw.DocumentVisible(false, t);
                var part = (IModelDoc2)sw.NewDocument(sw.GetUserPreferenceStringValue((int)swUserPreferenceStringValue_e.swDefaultTemplatePart), 0, 0, 0);
                Console.WriteLine($"part made: {part != null}, visible {part?.Visible}");
                int e = 0, w = 0;
                var partPath = Path.Combine(dir, "probe-part.SLDPRT");
                Console.WriteLine($"part saved: {part.Extension.SaveAs3(partPath, 0, 1, null, null, ref e, ref w)}");
                var asmDoc = (IModelDoc2)sw.NewDocument(sw.GetUserPreferenceStringValue((int)swUserPreferenceStringValue_e.swDefaultTemplateAssembly), 0, 0, 0);
                var asm = (IAssemblyDoc)asmDoc;
                Console.WriteLine($"assembly made: {asmDoc != null}, active is assembly: {((IModelDoc2)sw.ActiveDoc)?.GetTitle() == asmDoc.GetTitle()}");
                Console.WriteLine($"assembly saved: {asmDoc.Extension.SaveAs3(Path.Combine(dir, "probe.SLDASM"), 0, 1, null, null, ref e, ref w)}");
                var c1 = asm.AddComponent5(partPath, 0, "", false, "", 0, 0, 0);
                Console.WriteLine($"AddComponent5 without activating: {c1 != null}");
                var math = (IMathUtility)sw.GetMathUtility();
                var xf = math.CreateTransform(new double[] { 1, 0, 0, 0, 1, 0, 0, 0, 1, 0.01, 0, 0, 1, 0, 0, 0 });
                var r = asm.AddComponents3(new[] { partPath }, new[] { xf }, new[] { "" });
                Console.WriteLine($"AddComponents3 without activating: {r != null && ((object[])r).Length > 0 && ((object[])r)[0] != null}");
                sw.ActivateDoc3(asmDoc.GetTitle(), false, 0, ref e);
                Console.WriteLine($"ActivateDoc3: error {e}, active is assembly: {((IModelDoc2)sw.ActiveDoc)?.GetTitle() == asmDoc.GetTitle()}");
                var c2 = asm.AddComponent5(partPath, 0, "", false, "", 0.02, 0, 0);
                Console.WriteLine($"AddComponent5 after activating: {c2 != null}");
                foreach (var t in new[] { 1, 2 }) sw.DocumentVisible(true, t);
                sw.CloseAllDocuments(true);
            }
            return 0;
        }
    }
}
