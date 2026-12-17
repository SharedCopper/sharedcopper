using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Threading;
using System.Web.Script.Serialization;
using SharedCopper.SolidWorks.Sync;
using SharedCopper.SolidWorks.Ui;
using SolidWorks.Interop.sldworks;

namespace SharedCopper.SolidWorks.Harness
{
    /// <summary>
    /// Problem reports (Diagnostics, Report, ReportForm), with the add-in's folder in @work:
    ///   SwHarness report &lt;work&gt; &lt;link&gt; &lt;code&gt; [baseline.idx]
    /// Without a baseline, no SolidWorks: what is taken out of a report, the log, a crash found at the next start, and the
    /// form against the server (report-test.ts's). With one, a board in a hidden SolidWorks too: what SolidWorks says of
    /// itself, and a failure in the middle of a change, recorded with its steps.
    /// Prints "ok"/"FAIL" lines; exit code 1 if any check failed.
    /// </summary>
    internal static class ReportHarness
    {
        static int _failed;

        static void Check(string name, bool ok, string detail = "")
        {
            if (!ok) _failed++;
            Console.WriteLine($"{(ok ? "ok  " : "FAIL")} {name}{(!ok && detail.Length > 0 ? ": " + detail : "")}");
        }

        public static int Run(string work, string link, string code, string baseline)
        {
            Directory.CreateDirectory(work);
            Log.Folder = Path.Combine(work, "addin-data");
            SwBoard.Trace = Diagnostics.Step;
            Redaction();
            Crashes();
            LogTurns();
            Form(null, null, work, link, code);
            if (baseline != null)
                using (var sw = new HiddenSolidWorks()) InSolidWorks(sw.Sw, work, link, code, baseline);
            return _failed == 0 ? 0 : 1;
        }

        static void Redaction()
        {
            var r = new Report.Redactor("cam", "cameron", "BENCH");
            void Is(string from, string to) => Check($"redact {from}", r.Text(from) == to, r.Text(from));
            Is(@"couldn't open C:\Users\cameron\My Boards\x\carrier.SLDASM: error 2", @"couldn't open <folder>\carrier.SLDASM: error 2");
            Is(@"\\nas\Clients\Acme Corp\b.SLDPRT", @"<folder>\b.SLDPRT");
            Is(@"at X.Y() in D:\a\src\Sync\SwBoard.cs:line 12", @"at X.Y() in <folder>\SwBoard.cs:line 12");
            Is("from C:/work/b.idx", @"from <folder>\b.idx");
            Is("C:\\\\Users\\\\cameron\\\\b.idx", @"<folder>\b.idx");
            Is("https://app.sharedcopper.com/api/boards/b1/mcad/p1", "https://app.sharedcopper.com/api/boards/b1/mcad/p1");
            Is("by Cam on bench, camera", "by <user> on <computer>, camera");
        }

        static void Crashes()
        {
            var folder = Path.Combine(Log.Folder, "running");
            Directory.CreateDirectory(folder);
            // A process that has come and gone
            int gone;
            using (var p = Process.Start(new ProcessStartInfo("cmd.exe", "/c exit") { UseShellExecute = false, CreateNoWindow = true }))
            {
                gone = p.Id;
                p.WaitForExit();
            }
            File.WriteAllLines(Path.Combine(folder, gone + ".txt"), new[] { "1", DateTimeOffset.Now.AddHours(-1).ToString("o", CultureInfo.InvariantCulture), "importing a board" });
            File.WriteAllLines(Path.Combine(Log.Folder, "addin.log"), new[] { $"2026-12-17 09:00:00.000-08:00 {gone} step ensure copper Z1", $"2026-12-17 09:00:01.000-08:00 {gone + 1} step another SolidWorks" });
            using (Diagnostics.Running("sending your changes"))
            {
                Diagnostics.FindCrash();
                Check("a SolidWorks gone in the middle of its work is a crash, this one isn't", Diagnostics.Crash?.What == "importing a board", Diagnostics.Crash?.What ?? "none");
                Check("the crash has the last steps of that SolidWorks only", Diagnostics.Crash?.Steps.Count == 1 && Diagnostics.Crash.Steps[0].EndsWith("ensure copper Z1"), string.Join(" | ", Diagnostics.Crash?.Steps ?? new List<string>()));
            }
            Check("finished work leaves nothing", !File.Exists(Path.Combine(folder, Process.GetCurrentProcess().Id + ".txt")));
            Diagnostics.FindCrash();
            Check("the crash is still there until reported or dismissed", Diagnostics.Crash != null);
        }

        static void LogTurns()
        {
            var log = Path.Combine(Log.Folder, "addin.log");
            using (var s = new FileStream(log, FileMode.Append)) s.SetLength((5 << 20) + 1);
            Log.Info("after the turn");
            Check("a full log starts over and keeps the last one", new FileInfo(log).Length < 1000 && File.Exists(Path.Combine(Log.Folder, "addin.1.log")));
            File.Delete(Path.Combine(Log.Folder, "addin.1.log"));
        }

        /// <summary>The pane's form, pressed: what it shows, sends, and saves.</summary>
        static void Form(ISldWorks sw, string asm, string work, string link, string code)
        {
            var where = sw == null ? "" : " (in SolidWorks)";
            var posts = new List<Dictionary<string, object>>();
            var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            Dictionary<string, object> Wait(string key)
            {
                for (var i = 0; i < 300; i++)
                {
                    lock (posts)
                    {
                        var hit = posts.FirstOrDefault(p => p.ContainsKey(key));
                        if (hit != null) return hit;
                    }
                    Thread.Sleep(100);
                }
                return new Dictionary<string, object>();
            }
            var saved = Path.Combine(work, sw == null ? "saved.zip" : "saved-sw.zip");
            var form = new ReportForm(sw, new SynchronizationContext(), o =>
            {
                var m = (Dictionary<string, object>)json.DeserializeObject(json.Serialize(o));
                if (m.TryGetValue("report", out var r) && r is Dictionary<string, object> d) lock (posts) posts.Add(d);
            }, () => asm, _ => saved);

            Diagnostics.Fail("importing a board", new InvalidOperationException($@"SolidWorks couldn't extrude Zone GND in {work}\a.SLDPRT, with code {code.Length} long"));
            form.Handle("reportOpen", _ => null);
            Check("not linked: the form offers no server" + where, Wait("linked")["linked"] is false);
            lock (posts) posts.Clear();

            form.Tried = Ecad.EcadLinks.New(link, code);
            form.Handle("reportOpen", _ => null);
            var open = Wait("open");
            Check("the form names the server it would send to" + where, open["host"] as string == new Uri(link).Authority, open["host"] as string);
            for (var i = 0; i < 100 && !posts.Any(p => p.TryGetValue("linked", out var l) && l is true); i++) Thread.Sleep(100);
            Check("the server takes reports, and copies" + where, posts.Any(p => p.TryGetValue("linked", out var l) && l is true && p["upstream"] is true));

            form.Handle("reportSave", k => "false");
            using (var zip = ZipFile.OpenRead(saved))
            {
                Check("the saved report holds the details and the log, not the design" + where, zip.Entries.Select(e => e.FullName).SequenceEqual(new[] { "report.json", "addin.log" }), string.Join(", ", zip.Entries.Select(e => e.FullName)));
                var all = string.Concat(zip.Entries.Select(e => { using (var r = new StreamReader(e.Open())) return r.ReadToEnd(); }));
                Check("no link code, folder, or user name in it" + where, !all.Contains(code) && all.IndexOf(work, StringComparison.OrdinalIgnoreCase) < 0
                    && all.IndexOf(work.Replace(@"\", @"\\"), StringComparison.OrdinalIgnoreCase) < 0
                    && !new System.Text.RegularExpressions.Regex($@"\b{System.Text.RegularExpressions.Regex.Escape(System.Environment.UserName)}\b", System.Text.RegularExpressions.RegexOptions.IgnoreCase).IsMatch(all));
            }
            form.Handle("reportSend", k => k == "text" ? "It stopped" : k == "design" ? (sw != null ? "true" : "false") : "true");
            var sent = Wait("sent");
            Check("sent, with the server's reference" + where, sent.TryGetValue("sent", out var id) && (id as string)?.Length == 36, posts.LastOrDefault(p => p.ContainsKey("error"))?["error"] as string ?? "");
            Console.WriteLine("sent " + (sent.TryGetValue("sent", out var n) ? n : "nothing"));
            Check("sending it settles the crash" + where, Diagnostics.Crash == null);
        }

        static void InSolidWorks(ISldWorks sw, string work, string link, string code, string baseline)
        {
            Diagnostics.Sw = sw;
            var b = SwBoard.Create(sw, Path.Combine(work, "board"), "carrier", Idx.IdxReader.ReadFile(baseline));
            b.Save();
            var env = new Report(sw, b.AssemblyPath).Environment;
            foreach (var kv in env) Console.WriteLine($"  {kv.Key}: {new JavaScriptSerializer().Serialize(kv.Value)}");
            Check("every fact about SolidWorks and Windows could be read", !env.Values.Any(v => (v as string)?.StartsWith("failed") == true));
            Check("its release is read from its revision", (int)env["release"] >= 2025, env["release"].ToString());
            // Updates SolidWorks can't draw, a copper area whose outline crosses itself: in place, then as a new feature
            var bad = Idx.IdxReader.ReadFile(baseline);
            var zone = bad.Objects.OfType<Idx.CopperObj>().First(c => c.Editable);
            var entry = b.State.Find(zone.Id) ?? b.State.FindKey(zone.Key);
            Idx.Pt p0 = new Idx.Pt(0, 0), p1 = new Idx.Pt(10, 10), p2 = new Idx.Pt(10, 0), p3 = new Idx.Pt(0, 10);
            zone.Regions = new List<Idx.Region> { new Idx.Region { Outer = Idx.Loop.Of(new[] { new Idx.Seg(p0, p1), new Idx.Seg(p1, p2), new Idx.Seg(p2, p3), new Idx.Seg(p3, p0) }) } };
            Check("a board that rebuilds says nothing is wrong", !File.ReadAllText(Path.Combine(Log.Folder, "addin.log")).Contains("What's Wrong"));
            try { b.Apply(bad); }
            catch (Exception ex) { Console.WriteLine("  in place: " + ex.Message); }
            var wrong = File.ReadAllLines(Path.Combine(Log.Folder, "addin.log")).Where(l => l.Contains("board part after rebuild")).ToList();
            foreach (var l in wrong) Console.WriteLine("  " + l);
            Check("a feature broken in place is named in the log", wrong.Any(l => l.Contains(entry.FeatureName)), entry.FeatureName);
            (entry.FeatureId, entry.FeatureName) = (999999, "gone");
            try { b.Apply(bad); Check("an update SolidWorks can't draw fails", false, "nothing thrown"); }
            catch (Exception ex) { Diagnostics.Fail("updating the board", ex); }
            var f = Diagnostics.Failures.Last();
            Check("the failure has its call and the steps before it", f.Error.Contains("SwBoard") && f.Steps.Any(s => s.Contains("ensure")), f.Error);
            Console.WriteLine("  " + f.Error.Split('\n')[0].Trim());
            foreach (var l in f.SolidWorks) Console.WriteLine("  SolidWorks says: " + l);
            Check("SolidWorks could be asked what is wrong", !f.SolidWorks.Any(s => s.StartsWith("(")), string.Join(" | ", f.SolidWorks));
            Form(sw, b.AssemblyPath, work, link, code);
            b.Close();
        }
    }
}
