using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using SharedCopper.SolidWorks.Idx;
using SharedCopper.SolidWorks.Sync;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swconst;
using Environment = System.Environment;

namespace SharedCopper.SolidWorks.Ui
{
    /// <summary>
    /// The add-in's task pane: a WebView2 page (pane.html) and the commands it sends. WebView2 gets an explicit user
    /// data folder (%LOCALAPPDATA%\SharedCopper\SolidWorks\WebView2): its default is beside the host exe, under Program
    /// Files, where it can't write. Commands run on SolidWorks' thread, on the active document.
    /// </summary>
    /// <remarks>
    /// SolidWorks finds an add-in's class by loading the DLL on its own and listing its types, before any of the
    /// add-in's code runs, so no type here may need WebView2 to load (a WebView2 field, or an async method's state
    /// machine over WebView2 types, would make that listing fail and SolidWorks skip the add-in). WebView2 appears
    /// only inside method bodies; the control is held as a Control.
    /// </remarks>
    internal sealed class TaskPane : UserControl
    {
        readonly ISldWorks _sw;
        readonly JavaScriptSerializer _json = new JavaScriptSerializer();
        Control _web;

        public static string UserDataFolder => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SharedCopper", "SolidWorks", "WebView2");

        public TaskPane(object sw)
        {
            _sw = (ISldWorks)sw;
            try { StartWeb(); }
            catch (Exception ex) { Failed(ex); }
        }

        void Failed(Exception ex)
        {
            Log.Info("task pane: WebView2 didn't start: " + ex);
            Controls.Clear();
            Controls.Add(new Label { Dock = DockStyle.Fill, Text = "SharedCopper's pane needs the Microsoft Edge WebView2 Runtime: " + ex.Message });
        }

        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        void StartWeb()
        {
            var web = new WebView2 { Dock = DockStyle.Fill };
            _web = web;
            Controls.Add(web);
            Directory.CreateDirectory(UserDataFolder);
            var ui = System.Threading.Tasks.TaskScheduler.FromCurrentSynchronizationContext();
            CoreWebView2Environment.CreateAsync(null, UserDataFolder).ContinueWith(t =>
            {
                if (t.Exception != null) { Failed(t.Exception.GetBaseException()); return; }
                EnsureCore(t.Result, ui);
            }, ui);
        }

        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        void EnsureCore(object env, System.Threading.Tasks.TaskScheduler ui)
        {
            ((WebView2)_web).EnsureCoreWebView2Async((CoreWebView2Environment)env).ContinueWith(t =>
            {
                if (t.Exception != null) Failed(t.Exception.GetBaseException());
                else Ready();
            }, ui);
        }

        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        void Ready()
        {
            var core = ((WebView2)_web).CoreWebView2;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.WebMessageReceived += OnWebMessage;
            // Nothing leaves the page: links open nowhere
            core.NewWindowRequested += OnNewWindow;
            using (var r = new StreamReader(typeof(TaskPane).Assembly.GetManifestResourceStream("SharedCopper.SolidWorks.Ui.pane.html")))
                core.NavigateToString(r.ReadToEnd());
        }

        void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e) => OnMessage(e.TryGetWebMessageAsString());
        void OnNewWindow(object sender, CoreWebView2NewWindowRequestedEventArgs e) => e.Handled = true;

        [System.Runtime.CompilerServices.MethodImpl(System.Runtime.CompilerServices.MethodImplOptions.NoInlining)]
        void Post(object o) => ((WebView2)_web)?.CoreWebView2?.PostWebMessageAsJson(_json.Serialize(o));

        void OnMessage(string text)
        {
            Dictionary<string, object> m;
            try { m = _json.DeserializeObject(text) as Dictionary<string, object>; } catch (Exception) { return; }
            if (m == null) return;
            string Arg(string k) => m.TryGetValue(k, out var v) ? v as string : null;
            var cmd = Arg("cmd");
            try
            {
                var say = Run(cmd, Arg);
                Post(new { say, status = Status() });
            }
            catch (Exception ex)
            {
                Log.Info($"task pane: {cmd} failed: {ex}");
                Post(new { say = ex.Message, error = true, status = Status() });
            }
        }

        string By => Environment.UserName;

        IModelDoc2 Active => _sw.ActiveDoc as IModelDoc2;

        /// <summary>The active document's board: the assembly, or the assembly this board part belongs to.</summary>
        SwBoard Board()
        {
            var doc = Active;
            var path = doc?.GetPathName();
            if (string.IsNullOrEmpty(path)) return null;
            if (doc.GetType() == (int)swDocumentTypes_e.swDocASSEMBLY && File.Exists(SyncState.PathFor(path))) return SwBoard.Open(_sw, path);
            var asm = Directory.GetFiles(Path.GetDirectoryName(path), "*.sharedcopper.xml")
                .Select(f => f.Substring(0, f.Length - ".sharedcopper.xml".Length) + ".SLDASM")
                .FirstOrDefault(a => File.Exists(a) && SyncState.Load(a)?.Entries.Any(e => e.Part != null && string.Equals(e.Part, Path.GetFileName(path), StringComparison.OrdinalIgnoreCase)) == true);
            return asm == null ? null : SwBoard.Open(_sw, asm);
        }

        object Status()
        {
            var b = Board();
            if (b == null) return new { text = "Open a board's assembly, or link or import one below.", linked = false, board = false };
            var changes = b.Changes().Count;
            var waiting = b.State.Pending.Count;
            return new
            {
                text = $"{b.State.Board}{(b.State.Link != null ? $"\nLinked: {b.State.Link}" : "\nNot linked (files only)")}" +
                       $"\n{(changes == 0 ? "No changes in SolidWorks since the last sync." : $"{changes} change(s) in SolidWorks not sent yet.")}" +
                       (waiting > 0 ? $"\n{waiting} proposal(s) waiting for the board's answer." : ""),
                linked = b.State.Link != null,
                board = true,
            };
        }

        string Run(string cmd, Func<string, string> arg)
        {
            switch (cmd)
            {
                case "status": return "";
                case "pull": return Session.Pull(Need(), By);
                case "send": return Session.Send(Need(), By, arg("comment"));
                case "answers": return Session.TakeAnswers(Need());
                case "link":
                {
                    var folder = PickFolder("Where should the board's SolidWorks files go?");
                    if (folder == null) return "";
                    var name = Path.GetFileName(folder.TrimEnd('\\'));
                    var b = Session.LinkAndImport(_sw, arg("link"), arg("code"), folder, name, By);
                    return $"Imported {b.State.Board}.\n{b.Summary()}";
                }
                case "importFile":
                {
                    var file = PickFile("IDX baseline|*.idx;*.idz", false);
                    if (file == null) return "";
                    var name = Path.GetFileNameWithoutExtension(file);
                    var b = SwBoard.Create(_sw, Path.Combine(Path.GetDirectoryName(file), name), name, IdxReader.ReadFile(file), new[] { Path.GetDirectoryName(file) });
                    b.Save();
                    return $"Imported {name}.\n{b.Summary()}";
                }
                case "writeProposal":
                {
                    var b = Need();
                    var text = b.Propose(By, arg("comment"), out var id);
                    if (text == null) return "Nothing to send: SolidWorks matches the board.";
                    var file = PickFile("IDX change|*.idx", true, $"{b.State.Board}_change_{id.Replace(":", "").Replace("-", "").Replace(".", "")}.idx");
                    if (file == null) { b.State.Pending.RemoveAll(p => p.Id == id); return ""; }
                    File.WriteAllText(file, text);
                    b.Save();
                    return $"Wrote {file}: upload it on the board page.";
                }
                case "applyFile":
                {
                    var b = Need();
                    var file = PickFile("IDX change or answer|*.idx;*.idz", false);
                    if (file == null) return "";
                    var msg = IdxReader.ReadFile(file);
                    if (msg.Accepts.Count > 0 && b.State.Pending.Count > 0)
                    {
                        var (yes, no) = b.TakeAnswer(msg);
                        b.Save();
                        return $"The board's answer: {yes} accepted, {no} refused{(no > 0 ? " (put back in SolidWorks)" : "")}.";
                    }
                    var answer = b.Apply(msg, By);
                    b.Save();
                    if (answer == null) return "Took the baseline.";
                    var out_ = PickFile("IDX answer|*.idx", true, Path.GetFileNameWithoutExtension(file).Replace("_change_", "_response_") + ".idx");
                    if (out_ != null) File.WriteAllText(out_, answer);
                    return $"Applied the board's changes{(out_ != null ? $"; the answer is {out_}: upload it on the board page" : "")}.";
                }
                case "copper":
                {
                    var b = Need();
                    var sel = (ISelectionMgr)Active.SelectionManager;
                    var f = sel.GetSelectedObjectCount2(-1) > 0 ? sel.GetSelectedObject6(1, -1) as IFeature : null;
                    var sketch = f == null ? null : SwGeometry.SketchOf(f);
                    if (sketch == null) return "Select a sketch with one closed outline first (holes inside it are fine).";
                    var regions = Geo.RegionsByNesting(SwGeometry.Loops(sketch));
                    if (regions.Count != 1) return $"The sketch has {regions.Count} separate outlines: a copper area is one.";
                    var layer = (arg("layer") ?? "").Trim();
                    if (IdxReader.KicadLayer(layer) == null) return "Name a copper layer: F.Cu, B.Cu or In1.Cu ...";
                    var e = b.AddCopperArea(IdxReader.KicadLayer(layer), (arg("net") ?? "").Trim(), regions[0]);
                    b.Save();
                    return $"Made {e.FeatureName}. Send your changes to propose it to the board.";
                }
            }
            return $"unknown command {cmd}";
        }

        SwBoard Need() => Board() ?? throw new InvalidOperationException("Open the board's assembly first.");

        static string PickFolder(string what)
        {
            using (var d = new FolderBrowserDialog { Description = what, ShowNewFolderButton = true })
                return d.ShowDialog() == DialogResult.OK ? d.SelectedPath : null;
        }

        static string PickFile(string filter, bool save, string name = null)
        {
            using (FileDialog d = save ? (FileDialog)new SaveFileDialog { FileName = name ?? "" } : new OpenFileDialog())
            {
                d.Filter = filter;
                return d.ShowDialog() == DialogResult.OK ? d.FileName : null;
            }
        }
    }
}
