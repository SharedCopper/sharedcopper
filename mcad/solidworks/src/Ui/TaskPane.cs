using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using SharedCopper.SolidWorks.Idx;
using SharedCopper.SolidWorks.Ecad;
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
    /// A linked board syncs live (LiveSync) once the pane has shown it, unless its switch is off on this computer; it
    /// stops when its assembly closes.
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
        readonly SynchronizationContext _ui;
        readonly Dictionary<string, LiveSync> _live = new Dictionary<string, LiveSync>(StringComparer.OrdinalIgnoreCase);
        readonly ReportForm _report;
        Control _web;
        string _lastActive;
        bool _refreshing;

        public static string UserDataFolder => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SharedCopper", "SolidWorks", "WebView2");

        public TaskPane(object sw)
        {
            _sw = (ISldWorks)sw;
            // Control's constructor put WinForms' context on SolidWorks' thread
            _ui = SynchronizationContext.Current ?? throw new InvalidOperationException("the task pane needs SolidWorks' UI thread");
            _report = new ReportForm(_sw, _ui, Post, BoardPath, name => PickFile("Problem report|*.zip", true, name));
            ((DSldWorksEvents_Event)_sw).ActiveDocChangeNotify += OnActiveDoc;
            try { StartWeb(); }
            catch (Exception ex) { Failed(ex); }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                ((DSldWorksEvents_Event)_sw).ActiveDocChangeNotify -= OnActiveDoc;
                foreach (var l in _live.Values) l.Dispose();
                _live.Clear();
            }
            base.Dispose(disposing);
        }

        /// <summary>
        /// A person switched documents: the pane shows the new one's board. Later, and once per document: the pane's
        /// own opening and restoring of documents fires this too.
        /// </summary>
        int OnActiveDoc()
        {
            if (SwBoard.Keeping || _refreshing) return 0;
            _refreshing = true;
            _ui.Post(_ =>
            {
                _refreshing = false;
                var now = Active?.GetPathName();
                if (string.Equals(now, _lastActive, StringComparison.OrdinalIgnoreCase)) return;
                _lastActive = now;
                ShowStatus();
            }, null);
            return 0;
        }

        /// <summary>The active board's status, as the pane shows it. One that fails says so: the pane must never be left
        /// waiting, least of all on a SolidWorks we haven't tried.</summary>
        object SafeStatus()
        {
            try { return Status(); }
            catch (Exception ex)
            {
                Diagnostics.Fail("reading the active board", ex);
                return new { text = "Couldn't read this board: " + ex.Message, linked = false, board = false, failed = true };
            }
        }

        void ShowStatus()
        {
            try { Post(new { status = SafeStatus() }); }
            catch (Exception ex) { Log.Error("task pane: showing the status failed", ex); }
        }

        void Failed(Exception ex)
        {
            Diagnostics.Fail("opening the task pane", ex);
            Controls.Clear();
            var save = new Button { Dock = DockStyle.Bottom, AutoSize = true, Text = "Save a problem report…" };
            save.Click += (s, e) =>
            {
                try { _report.SaveNow(); }
                catch (Exception x) { Log.Error("saving a problem report failed", x); save.Text = "Couldn't save it: " + x.Message; }
            };
            Controls.Add(new Label { Dock = DockStyle.Fill, Text = "SharedCopper's pane needs the Microsoft Edge WebView2 Runtime: " + ex.Message });
            Controls.Add(save);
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
            if (_report.Handle(cmd, Arg)) return;
            var doing = Doing(cmd);
            try
            {
                string say;
                using (Diagnostics.Running(doing)) say = SwBoard.KeepActive(_sw, () => Run(cmd, Arg));
                Post(new { say, status = SafeStatus(), help = _report.Help() });
            }
            catch (Exception ex)
            {
                Diagnostics.Fail(doing, ex);
                Post(new { say = ex.Message, error = true, status = SafeStatus(), help = _report.Help() });
            }
        }

        /// <summary>What a command does, to follow "SharedCopper was" in a report.</summary>
        static string Doing(string cmd)
        {
            switch (cmd)
            {
                case "status": return "starting";
                case "link": case "importFile": return "importing a board";
                case "pull": case "apply": case "applyFile": return "getting changes from the board";
                case "send": case "writeProposal": return "sending your changes";
                case "answers": return "getting the board's answers";
                case "copper": return "making a copper area";
                case "copperDetail": return "changing the copper shown";
                case "live": return "switching live sync";
                default: return "running " + cmd;
            }
        }

        string By => Environment.UserName;

        IModelDoc2 Active => _sw.ActiveDoc as IModelDoc2;

        /// <summary>The active document's board's assembly: the assembly, or the assembly this board part belongs to.</summary>
        string BoardPath()
        {
            var doc = Active;
            var path = doc?.GetPathName();
            if (string.IsNullOrEmpty(path)) return null;
            if (doc.GetType() == (int)swDocumentTypes_e.swDocASSEMBLY && File.Exists(SyncState.PathFor(path))) return path;
            return Directory.GetFiles(Path.GetDirectoryName(path), "*.sharedcopper.xml")
                .Select(f => f.Substring(0, f.Length - ".sharedcopper.xml".Length) + ".SLDASM")
                .FirstOrDefault(a => File.Exists(a) && SyncState.Load(a) is SyncState s &&
                    s.Entries.Select(e => e.Part).Concat(s.Parts.Select(p => p.File)).Any(f => string.Equals(f, Path.GetFileName(path), StringComparison.OrdinalIgnoreCase)));
        }

        SwBoard Board() => BoardPath() is string asm ? SwBoard.Open(_sw, asm) : null;

        object Status() => SwBoard.KeepActive(_sw, () =>
        {
            var b = Board();
            if (b == null) return (object)new { text = "Open a board's assembly, or link or import one below.", linked = false, board = false };
            var changes = b.Changes().Count;
            var waiting = b.State.Pending.Count;
            return new
            {
                text = $"{b.State.Board}{(b.State.Link != null ? $"\nLinked: {b.State.Link}" : "\nNot linked (files only)")}" +
                       $"\n{(changes == 0 ? "No changes in SolidWorks since the last sync." : $"{changes} change(s) in SolidWorks not sent yet.")}" +
                       (waiting > 0 ? $"\n{waiting} proposal(s) waiting for the board's answer." : ""),
                linked = b.State.Link != null,
                board = true,
                copper = b.Copper.ToString().ToLowerInvariant(),
                live = b.State.Link != null ? LiveStatus(b) : null,
            };
        });

        /// <summary>Live sync for board @b: started if it's wanted and not running; what the pane shows of it.</summary>
        object LiveStatus(SwBoard b)
        {
            bool on;
            using (var link = EcadLinks.TryOpen(b.State.Link)) on = link?.Live != false;
            _live.TryGetValue(b.AssemblyPath, out var l);
            if (on && l == null)
            {
                try { l = StartLive(b.AssemblyPath); }
                catch (Exception ex)
                {
                    Diagnostics.Fail("starting live sync", ex);
                    return new { on, state = "Live sync didn't start: " + ex.Message, note = (string)null, held = false };
                }
            }
            if (!on) return new { on, state = "Live is off.", note = (string)null, held = false };
            string state;
            switch (l.Connection)
            {
                case "connected": state = "Live: connected."; break;
                case "connecting": state = "Live: connecting…"; break;
                case "reconnecting": state = $"Live: reconnecting ({l.ConnectionNote})."; break;
                case "unlinked": state = "Live: unlinked."; break;
                default: state = $"Live: stopped ({l.ConnectionNote})."; break;
            }
            return new { on, state, note = l.Note, held = l.BoardChanged };
        }

        LiveSync StartLive(string asm)
        {
            var l = new LiveSync(_sw, asm, By, _ui);
            l.Changed = () =>
            {
                if (!string.Equals(BoardPath(), l.AssemblyPath, StringComparison.OrdinalIgnoreCase)) return;
                ShowStatus();
            };
            l.Closed = () => StopLive(asm);
            _live[asm] = l;
            try { l.Start(); }
            catch (Exception)
            {
                StopLive(asm);
                throw;
            }
            return l;
        }

        void StopLive(string asm)
        {
            if (!_live.TryGetValue(asm, out var l)) return;
            _live.Remove(asm);
            l.Dispose();
        }

        string Run(string cmd, Func<string, string> arg)
        {
            switch (cmd)
            {
                case "status": return "";
                // By hand: what SolidWorks refused before is offered again (a part freed from its mates since)
                case "pull": return Session.Pull(Need(), By, again: true);
                case "send": return Session.Send(Need(), By, arg("comment"));
                case "answers": return Session.TakeAnswers(Need());
                case "live":
                {
                    var b = Need();
                    var on = arg("on") == "true";
                    using (var link = Session.LinkOf(b)) link.Live = on;
                    if (!on) StopLive(b.AssemblyPath);
                    return on ? "Live is on." : "Live is off. Use the buttons to sync.";
                }
                case "apply":
                {
                    var b = Need();
                    if (!_live.TryGetValue(b.AssemblyPath, out var l) || !l.BoardChanged) return "Nothing to apply.";
                    l.ApplyNow();
                    return l.Note;
                }
                case "link":
                {
                    var folder = PickFolder("Where should the board's SolidWorks files go?");
                    if (folder == null) return "";
                    var name = Path.GetFileName(folder.TrimEnd('\\'));
                    var link = _report.Tried = EcadLinks.New(arg("link"), arg("code"));
                    var b = Session.LinkAndImport(_sw, link, folder, name, By, Detail(arg("copper")));
                    return $"Imported {b.State.Board}.\n{b.Summary()}";
                }
                case "importFile":
                {
                    var file = PickFile("IDX baseline|*.idx;*.idz", false);
                    if (file == null) return "";
                    var name = Path.GetFileNameWithoutExtension(file);
                    var b = SwBoard.Create(_sw, Path.Combine(Path.GetDirectoryName(file), name), name, IdxReader.ReadFile(file), new[] { Path.GetDirectoryName(file) }, Detail(arg("copper")));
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
                case "copperDetail":
                {
                    var b = Need();
                    b.Copper = Detail(arg("copper"));
                    b.Save();
                    return string.Join("\n", new[]
                    {
                        b.Copper == CopperDetail.All ? "Showing all copper." : b.Copper == CopperDetail.Pads ? "Showing pads only." : "Pads, tracks, and fills are hidden. Copper areas and keepouts still show.",
                    }.Concat(b.Log));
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

        static CopperDetail Detail(string s) => s == "none" ? CopperDetail.None : s == "pads" ? CopperDetail.Pads : CopperDetail.All;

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
