using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using SharedCopper.SolidWorks.Idx;
using SharedCopper.SolidWorks.Sync;

namespace SharedCopper.SolidWorks.Harness
{
    /// <summary>
    /// The bottom-side check (plans/mcad-sync.md: required): SharedCopper's baseline of test/bottom-side's board,
    /// imported into SolidWorks with the chiral L part as each footprint's 3D model.
    ///
    ///   SwHarness bottom &lt;bottom-side.idx&gt; &lt;work dir&gt;
    ///
    /// Makes SC_CHIRAL_L.SLDPRT in the work dir (the add-in uses a part named like the IDX 3D model), imports the
    /// board, and writes where SolidWorks put each part's tab centre (sw-placements.json, compared with KiCad's
    /// STEP by step_placements.py --check-sw), the assembly as STEP, and pictures: top, bottom (from below) and
    /// bottom-iso.
    /// </summary>
    internal static class BottomSide
    {
        // The chiral part's tab centre (Fixtures: tab 1..2 x -1.5..-0.5, 2 mm tall), model space, mm
        static readonly double[] Tab = { 1.5, -1.0, 1.5 };

        public static int Run(string[] args)
        {
            var idx = Path.GetFullPath(args[0]);
            var work = Path.GetFullPath(args[1]);
            Directory.CreateDirectory(work);
            var msg = IdxReader.ReadFile(idx);
            using (var sw = new HiddenSolidWorks())
            {
                Fixtures.ChiralPart(sw.Sw, Path.Combine(work, "SC_CHIRAL_L.sw.step"), Path.Combine(work, "SC_CHIRAL_L.SLDPRT"));
                var b = SwBoard.Create(sw.Sw, Path.Combine(work, "board"), "bottom-side", msg, new[] { work });
                b.Save();
                var ok = Program.CheckClean(b, "import");
                var json = new StringBuilder("[\n");
                Console.WriteLine("| Ref | Side | θ (IDX) | Tab in SolidWorks (x, y, z) | Local Z | Model part |");
                Console.WriteLine("| --- | --- | --- | --- | --- | --- |");
                var rows = b.State.Entries.Where(e => e.Component != null)
                    .Select(e => (e, c: (ComponentObj)e.Agreed))
                    .OrderBy(r => !r.c.Bottom).ThenBy(r => r.c.Placement.AngleDeg).ToList();
                foreach (var (e, c) in rows)
                {
                    var m = b.ComponentMatrix(e);
                    double At(int i) => m[i * 4] * Tab[0] + m[i * 4 + 1] * Tab[1] + m[i * 4 + 2] * Tab[2] + m[i * 4 + 3];
                    var tab = new[] { At(0), At(1), At(2) }.Select(v => Math.Round(v, 4)).ToArray();
                    var z = new[] { m[2], m[6], m[10] }.Select(v => Math.Round(v, 6)).ToArray();
                    string F(double v) => v.ToString("0.####", CultureInfo.InvariantCulture);
                    Console.WriteLine($"| {c.Ref} | {(c.Bottom ? "bottom" : "top")} | {F(c.Placement.AngleDeg)}° | ({F(tab[0])}, {F(tab[1])}, {F(tab[2])}) | {(z[2] < 0 ? "down" : "up")} | {(e.ModelPart != null ? Path.GetFileName(e.ModelPart) : "none")} |");
                    json.Append($"  {{\"ref\": \"{c.Ref}\", \"side\": \"{(c.Bottom ? "bottom" : "top")}\", \"theta\": {F(c.Placement.AngleDeg)}, " +
                                $"\"tab\": [{string.Join(", ", tab.Select(F))}], \"z\": [{string.Join(", ", z.Select(F))}], \"model\": {(e.ModelPart != null ? "true" : "false")}}}" +
                                (e == rows.Last().e ? "\n" : ",\n"));
                    ok &= e.ModelPart != null;
                }
                File.WriteAllText(Path.Combine(work, "sw-placements.json"), json.Append("]\n").ToString());
                Renderer.SaveAs(b.AssemblyDoc, Path.Combine(work, "bottom-side.sw.step"));
                foreach (var view in new[] { "top", "bottom", "bottom-iso" })
                    Renderer.Png(sw.Sw, b.AssemblyDoc, Path.Combine(work, $"bottom-side-{view}.png"), view);
                b.Close();
                Console.WriteLine($"wrote {work}");
                return ok ? 0 : 1;
            }
        }
    }
}
